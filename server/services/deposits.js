'use strict';

/**
 * Deposits.
 *
 * Players send money to the house Telebirr number, then submit the amount and the Telebirr
 * transaction ID (or paste the whole SMS they got). An SMS-forwarder app on the house phone posts
 * every incoming Telebirr SMS to /api/sms/incoming. When a player's transaction ID matches an SMS
 * the house phone actually received, the deposit is approved automatically for the SMS amount.
 * Anything that doesn't match stays pending for an admin.
 */

const db = require('../db');
const wallet = require('../wallet');
const { getSettings } = require('../settings');
const { parseTelebirrSms, extractTxnId } = require('../sms');
const notify = require('../notify');

class DepositError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const birr = cents => (cents / 100).toFixed(2);

async function submitDeposit(user, { amountCents, text, method = 'telebirr' }) {
  const settings = await getSettings();
  if (!Number.isSafeInteger(amountCents) || amountCents < settings.minDepositCents) {
    throw new DepositError('AMOUNT', `Minimum deposit is ${birr(settings.minDepositCents)} Birr.`);
  }
  const txnId = extractTxnId(text, settings);
  if (!txnId) throw new DepositError('NO_TXN', 'Paste the Telebirr SMS or the transaction ID.');

  let deposit;
  try {
    const { rows } = await db.query(
      `INSERT INTO deposits (user_id, method, claimed_cents, txn_id, user_text)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [user.id, method, amountCents, txnId, String(text).slice(0, 1000)]
    );
    deposit = rows[0];
  } catch (error) {
    if (error.code === '23505') throw new DepositError('DUPLICATE', 'This transaction ID was already submitted.');
    throw error;
  }

  const matched = await tryMatchDeposit(deposit.id);
  if (matched) return matched;
  notify.toAdmins(
    `🟡 Deposit #${deposit.id} waiting\n${displayName(user)} · ${birr(amountCents)} Birr · ${txnId}\n` +
      'No matching SMS yet. It will approve itself when the SMS arrives, or approve it here.',
    [[{ text: `✅ Approve ${birr(amountCents)}`, data: `dep:ok:${deposit.id}` }, { text: '❌ Reject', data: `dep:no:${deposit.id}` }]]
  );
  return deposit;
}

/** Approves a pending deposit if an unclaimed SMS with the same transaction ID exists. */
async function tryMatchDeposit(depositId) {
  const result = await db.tx(async client => {
    const { rows } = await client.query(
      `SELECT d.*, s.id AS sms_id, s.amount_cents AS sms_amount
         FROM deposits d
         JOIN incoming_sms s ON s.txn_id = d.txn_id AND s.matched_deposit_id IS NULL
        WHERE d.id = $1 AND d.status = 'pending'
        FOR UPDATE OF d, s`,
      [depositId]
    );
    if (!rows.length || !rows[0].sms_amount) return null;
    const row = rows[0];
    const note = row.sms_amount !== row.claimed_cents
      ? `Player entered ${birr(row.claimed_cents)}, SMS says ${birr(row.sms_amount)}` : null;
    await client.query('UPDATE incoming_sms SET matched_deposit_id = $2 WHERE id = $1', [row.sms_id, row.id]);
    return approveInTx(client, row.id, row.sms_amount, 'sms', 'sms', note);
  });
  if (result) await afterApproval(result);
  return result ? result.deposit : null;
}

async function approveInTx(client, depositId, amountCents, source, reviewer, note = null) {
  const { rows } = await client.query(
    `UPDATE deposits SET status = 'approved', amount_cents = $2, source = $3, reviewed_by = $4,
            note = COALESCE($5, note), decided_at = now()
      WHERE id = $1 AND status = 'pending' RETURNING *`,
    [depositId, amountCents, source, reviewer, note]
  );
  if (!rows.length) throw new DepositError('NOT_PENDING', 'This deposit is no longer pending.');
  const deposit = rows[0];
  await wallet.move(client, {
    userId: deposit.user_id, wallet: 'main', amountCents, kind: 'deposit', refType: 'deposit', refId: deposit.id
  });
  const referral = await payReferralBonus(client, deposit);
  const { rows: users } = await client.query('SELECT * FROM users WHERE id = $1', [deposit.user_id]);
  return { deposit, user: users[0], referral };
}

/** On a player's first approved deposit, their inviter (if not an agent) gets the referral bonus. */
async function payReferralBonus(client, deposit) {
  const { rows } = await client.query(
    `SELECT u.referred_by, r.telegram_id AS referrer_telegram_id, r.is_agent,
            (SELECT COUNT(*) FROM deposits WHERE user_id = u.id AND status = 'approved') AS approved
       FROM users u LEFT JOIN users r ON r.id = u.referred_by
      WHERE u.id = $1`,
    [deposit.user_id]
  );
  const row = rows[0];
  if (!row || !row.referred_by || row.is_agent || Number(row.approved) !== 1) return null;
  const { referralBonusCents } = await getSettings();
  if (referralBonusCents <= 0) return null;
  await wallet.move(client, {
    userId: row.referred_by, wallet: 'bonus', amountCents: referralBonusCents,
    kind: 'referral_bonus', refType: 'deposit', refId: deposit.id
  });
  return { userId: row.referred_by, telegramId: row.referrer_telegram_id, amountCents: referralBonusCents };
}

async function afterApproval({ deposit, user, referral }) {
  notify.toUser(user.telegram_id, `✅ Deposit approved: ${birr(deposit.amount_cents)} Birr.\nBalance: ${birr(user.main_cents + user.bonus_cents)} Birr`);
  if (referral) {
    notify.toUser(referral.telegramId, `🎁 Your friend made their first deposit. ${birr(referral.amountCents)} Birr was added to your bonus wallet.`);
  }
  if (deposit.source === 'sms') {
    notify.toAdmins(`🟢 Deposit #${deposit.id} auto-approved from SMS: ${displayName(user)} · ${birr(deposit.amount_cents)} Birr · ${deposit.txn_id}`);
  }
}

async function approveDeposit(depositId, { amountCents, reviewer }) {
  const result = await db.tx(async client => {
    const { rows } = await client.query('SELECT claimed_cents FROM deposits WHERE id = $1 FOR UPDATE', [depositId]);
    if (!rows.length) throw new DepositError('NOT_FOUND', 'Deposit not found.');
    const amount = Number.isSafeInteger(amountCents) && amountCents > 0 ? amountCents : rows[0].claimed_cents;
    // If an SMS with this transaction ID exists, consume it so it can't approve anything else.
    await client.query(
      `UPDATE incoming_sms SET matched_deposit_id = $1
        WHERE txn_id = (SELECT txn_id FROM deposits WHERE id = $1) AND matched_deposit_id IS NULL`,
      [depositId]
    );
    return approveInTx(client, depositId, amount, 'admin', reviewer);
  });
  await afterApproval(result);
  return result.deposit;
}

async function rejectDeposit(depositId, { reviewer, note }) {
  const { rows } = await db.query(
    `UPDATE deposits SET status = 'rejected', reviewed_by = $2, note = $3, decided_at = now()
      WHERE id = $1 AND status = 'pending' RETURNING *`,
    [depositId, reviewer, note || null]
  );
  if (!rows.length) throw new DepositError('NOT_PENDING', 'This deposit is no longer pending.');
  const user = (await db.query('SELECT telegram_id FROM users WHERE id = $1', [rows[0].user_id])).rows[0];
  notify.toUser(user.telegram_id, `❌ Deposit ${rows[0].txn_id} was not approved.${note ? `\n${note}` : ''}\nContact support if you think this is a mistake.`);
  return rows[0];
}

/** Admin credit without a player request (for example cash paid in person). */
async function manualDeposit(userId, { amountCents, note, reviewer }) {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new DepositError('AMOUNT', 'Enter an amount.');
  const result = await db.tx(async client => {
    const { rows } = await client.query(
      `INSERT INTO deposits (user_id, method, claimed_cents, user_text, note)
       VALUES ($1, 'manual', $2, NULL, $3) RETURNING id`,
      [userId, amountCents, note || null]
    );
    return approveInTx(client, rows[0].id, amountCents, 'admin', reviewer, note || null);
  });
  await afterApproval(result);
  return result.deposit;
}

/** Called by the SMS webhook. Returns what was stored and whether it approved a deposit. */
async function receiveSms({ sender, body }) {
  const settings = await getSettings();
  const from = String(sender || '').trim();
  const allowed = settings.smsSenders.map(s => String(s).toLowerCase());
  if (allowed.length && !allowed.includes(from.toLowerCase())) {
    return { stored: false, reason: 'sender_not_allowed' };
  }
  const parsed = parseTelebirrSms(body, settings);
  if (!parsed.received || !parsed.txnId || !parsed.amountCents) {
    await db.query('INSERT INTO incoming_sms (sender, body) VALUES ($1, $2)', [from, String(body).slice(0, 2000)]);
    return { stored: true, matched: false, reason: 'not_a_payment' };
  }
  const { rows } = await db.query(
    `INSERT INTO incoming_sms (sender, body, txn_id, amount_cents) VALUES ($1, $2, $3, $4)
     ON CONFLICT (txn_id) DO NOTHING RETURNING id`,
    [from, String(body).slice(0, 2000), parsed.txnId, parsed.amountCents]
  );
  if (!rows.length) return { stored: false, reason: 'duplicate' };
  const pending = await db.query(`SELECT id FROM deposits WHERE txn_id = $1 AND status = 'pending'`, [parsed.txnId]);
  if (!pending.rows.length) return { stored: true, matched: false, txnId: parsed.txnId };
  const deposit = await tryMatchDeposit(pending.rows[0].id);
  return { stored: true, matched: Boolean(deposit), txnId: parsed.txnId, depositId: deposit ? deposit.id : null };
}

function displayName(user) {
  return [user.first_name, user.username ? `@${user.username}` : null, user.phone].filter(Boolean).join(' ');
}

module.exports = {
  DepositError, submitDeposit, tryMatchDeposit, approveDeposit, rejectDeposit, manualDeposit, receiveSms, displayName
};
