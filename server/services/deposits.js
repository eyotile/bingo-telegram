'use strict';

/**
 * Deposits.
 *
 * Players send money to the house Telebirr number, then submit the amount and the Telebirr
 * transaction ID (or paste the whole SMS they got). An SMS-forwarder app on the house phone posts
 * every incoming Telebirr SMS to /api/sms/incoming. When a player's transaction ID matches an SMS
 * the house phone actually received, and the SMS says it was paid from a number ending like the player's
 * own phone, the deposit is approved automatically for the SMS amount. Anything else stays pending for an
 * admin, so someone who learns another player's transaction ID can't claim that money.
 */

const db = require('../db');
const wallet = require('../wallet');
const { getSettings } = require('../settings');
const { parseTelebirrSms, extractTxnId } = require('../sms');
const notify = require('../notify');

class DepositError extends Error {
  constructor(code, message, params) { super(message); this.code = code; this.params = params; }
}

const digitsOf = value => String(value || '').replace(/\D/g, '');

const birr = cents => (cents / 100).toFixed(2);

async function submitDeposit(user, { amountCents, text, method = 'telebirr' }) {
  const settings = await getSettings();
  if (!Number.isSafeInteger(amountCents) || amountCents < settings.minDepositCents) {
    throw new DepositError('AMOUNT_MIN', `Minimum deposit is ${birr(settings.minDepositCents)} Birr.`, { min: birr(settings.minDepositCents) });
  }
  // Patterns are admin-editable regexes: keep the text they run on short.
  text = String(text ?? '').slice(0, 2000);
  if (/^\+?[0-9][0-9\s-]{6,}$/.test(text.trim())) {
    throw new DepositError('TXN_PHONE', 'This looks like a phone number. Enter the transaction ID from your Telebirr SMS.');
  }
  const txnId = extractTxnId(text, settings);
  if (!txnId) throw new DepositError('NO_TXN', 'Paste the Telebirr SMS or the transaction ID.');
  const { rows: [{ pending }] } = await db.query(
    `SELECT COUNT(*)::int AS pending FROM deposits WHERE user_id = $1 AND status = 'pending'`, [user.id]);
  if (pending >= settings.maxPendingDeposits) {
    throw new DepositError('TOO_MANY_PENDING', `You already have ${pending} deposits waiting. Wait until they are checked.`, { max: settings.maxPendingDeposits });
  }

  let deposit;
  try {
    const { rows } = await db.query(
      `INSERT INTO deposits (user_id, method, claimed_cents, txn_id, user_text)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [user.id, method, amountCents, txnId, String(text).slice(0, 1000)]
    );
    deposit = rows[0];
  } catch (error) {
    if (error.code === '23505') {
      await alertDuplicate(user, txnId, amountCents);
      throw new DepositError('DUPLICATE', 'This transaction ID was already submitted.');
    }
    throw error;
  }

  const outcome = await tryMatchDeposit(deposit.id);
  if (outcome && outcome.deposit) return outcome.deposit;
  if (outcome && outcome.held) return deposit;   // admins were told why it needs a check
  notify.toAdmins(
    `🟡 Deposit #${deposit.id} waiting\n${displayName(user)} · ${birr(amountCents)} Birr · ${txnId}\n` +
      'No matching SMS yet. It will approve itself when the SMS arrives, or approve it here.',
    [[{ text: `✅ Approve ${birr(amountCents)}`, data: `dep:ok:${deposit.id}:${amountCents}` }, { text: '❌ Reject', data: `dep:no:${deposit.id}` }]]
  );
  return deposit;
}

/** Someone submitted a transaction ID that another deposit already uses: one of them may not have paid. */
async function alertDuplicate(user, txnId, amountCents) {
  const { rows: [other] } = await db.query(
    `SELECT d.id, d.status, d.user_id, u.first_name, u.username, u.phone
       FROM deposits d JOIN users u ON u.id = d.user_id WHERE d.txn_id = $1`, [txnId]);
  if (!other || other.user_id === user.id) return;
  notify.toAdmins(
    `⚠️ Transaction ID ${txnId} submitted twice\n` +
      `Now: ${displayName(user)} · ${birr(amountCents)} Birr\n` +
      `First: deposit #${other.id} (${other.status}) by ${displayName(other)}\n` +
      'Check who really paid (the SMS shows the payer number). If it is the second player, reject the first ' +
      'deposit and give the second player a manual deposit.'
  );
}

/** Why an SMS match must not be approved automatically, or null if it can be. */
function holdReason(row) {
  const payer = row.payer_digits;
  if (!payer) return 'The SMS shows no payer phone number, so the payer cannot be checked. Check the SMS payer pattern in Settings.';
  const phone = digitsOf(row.phone);
  if (!phone || !phone.endsWith(payer)) {
    return `Paid from a number ending ${payer}, but the player's phone ends ${phone ? phone.slice(-4) : '(no phone)'}.`;
  }
  return null;
}

/** Why an SMS deposit is too large to approve without an admin, or null. */
async function limitReason(client, row, settings) {
  const max = settings.smsAutoApproveMaxCents;
  if (max > 0 && row.sms_amount > max) return `Over the ${birr(max)} Birr automatic limit.`;
  const daily = settings.smsAutoApproveDailyCents;
  if (daily > 0) {
    const { rows: [{ total }] } = await client.query(
      `SELECT COALESCE(SUM(amount_cents), 0)::bigint AS total FROM deposits
        WHERE user_id = $1 AND status = 'approved' AND source = 'sms' AND decided_at > now() - interval '24 hours'`,
      [row.user_id]);
    if (Number(total) + row.sms_amount > daily) return `Over the ${birr(daily)} Birr automatic limit for 24 hours.`;
  }
  return null;
}

/**
 * Approves a pending deposit if an unclaimed SMS with the same transaction ID exists and was paid from
 * the player's own number. Returns { deposit } when approved, { held: reason } when it needs an admin,
 * or null when there is no SMS yet.
 */
async function tryMatchDeposit(depositId) {
  const settings = await getSettings();
  const outcome = await db.tx(async client => {
    const { rows } = await client.query(
      `SELECT d.*, s.id AS sms_id, s.amount_cents AS sms_amount, s.payer_digits, u.phone
         FROM deposits d
         JOIN users u ON u.id = d.user_id
         JOIN incoming_sms s ON s.txn_id = d.txn_id AND s.matched_deposit_id IS NULL
        WHERE d.id = $1 AND d.status = 'pending'
        FOR UPDATE OF d, s`,
      [depositId]
    );
    if (!rows.length || !rows[0].sms_amount) return null;
    const row = rows[0];
    const amountNote = row.sms_amount !== row.claimed_cents
      ? `Player entered ${birr(row.claimed_cents)}, SMS says ${birr(row.sms_amount)}` : null;
    // With the payer check off, a payment from another number is approved too; the owner is told the number.
    const payerNote = settings.smsRequirePayerMatch ? null : holdReason(row);
    const hold = (settings.smsRequirePayerMatch ? holdReason(row) : null) || await limitReason(client, row, settings);
    if (hold) {
      const note = [hold, amountNote].filter(Boolean).join(' ');
      await client.query('UPDATE deposits SET note = $2 WHERE id = $1', [row.id, note]);
      return { held: note, row };
    }
    await client.query('UPDATE incoming_sms SET matched_deposit_id = $2 WHERE id = $1', [row.sms_id, row.id]);
    const note = [payerNote, amountNote].filter(Boolean).join(' ') || null;
    return { approved: await approveInTx(client, row.id, row.sms_amount, 'sms', 'sms', note), payerNote };
  });
  if (!outcome) return null;
  if (outcome.approved) {
    await afterApproval({ ...outcome.approved, payerNote: outcome.payerNote });
    return { deposit: outcome.approved.deposit };
  }
  const { row, held } = outcome;
  const { rows: [user] } = await db.query('SELECT * FROM users WHERE id = $1', [row.user_id]);
  notify.toAdmins(
    `🟠 Deposit #${row.id} needs a check\n${displayName(user)} · ${birr(row.sms_amount)} Birr (SMS) · ${row.txn_id}\n${held}`,
    [[{ text: `✅ Approve ${birr(row.sms_amount)}`, data: `dep:ok:${row.id}:${row.sms_amount}` }, { text: '❌ Reject', data: `dep:no:${row.id}` }]]
  );
  return { held };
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
    `SELECT u.referred_by, r.telegram_id AS referrer_telegram_id, r.language AS referrer_language, r.is_agent,
            (SELECT COUNT(*) FROM deposits WHERE user_id = u.id AND status = 'approved') AS approved
       FROM users u LEFT JOIN users r ON r.id = u.referred_by
      WHERE u.id = $1`,
    [deposit.user_id]
  );
  const row = rows[0];
  if (!row || !row.referred_by || row.is_agent || Number(row.approved) !== 1) return null;
  const { referralBonusCents } = await getSettings(client);
  if (referralBonusCents <= 0) return null;
  await wallet.move(client, {
    userId: row.referred_by, wallet: 'bonus', amountCents: referralBonusCents,
    kind: 'referral_bonus', refType: 'deposit', refId: deposit.id
  });
  return { userId: row.referred_by, telegramId: row.referrer_telegram_id, language: row.referrer_language, amountCents: referralBonusCents };
}

async function afterApproval({ deposit, user, referral, payerNote = null }) {
  notify.toUser(user.telegram_id, notify.playerTexts(user.language).depositApproved(birr(deposit.amount_cents), birr(user.main_cents + user.bonus_cents)));
  if (referral) {
    notify.toUser(referral.telegramId, notify.playerTexts(referral.language).referralPaid(birr(referral.amountCents)));
  }
  if (deposit.source === 'sms') {
    notify.toAdmins(`🟢 Deposit #${deposit.id} auto-approved from SMS: ${displayName(user)} · ${birr(deposit.amount_cents)} Birr · ${deposit.txn_id}` +
      (payerNote ? `\nℹ️ ${payerNote}` : ''));
  }
}

/**
 * Approves a pending deposit by hand. With no amount, it credits what the house phone's SMS says was
 * received (or, when no SMS arrived, what the player entered). Only an owner or manager may approve a deposit
 * no SMS proves, or credit more than the proof: cashiers can't create money. Nobody but an owner may approve
 * their own deposit.
 */
async function approveDeposit(depositId, { amountCents, reviewer, role = null, reviewerTelegramId = null, allowOver }) {
  const result = await db.tx(async client => {
    const { rows } = await client.query(
      `SELECT d.claimed_cents, d.txn_id, u.telegram_id,
              (SELECT s.amount_cents FROM incoming_sms s
                WHERE s.txn_id = d.txn_id AND s.matched_deposit_id IS NULL AND s.amount_cents IS NOT NULL) AS sms_cents
         FROM deposits d JOIN users u ON u.id = d.user_id
        WHERE d.id = $1 FOR UPDATE OF d`,
      [depositId]
    );
    if (!rows.length) throw new DepositError('NOT_FOUND', 'Deposit not found.');
    const row = rows[0];
    const selfId = reviewerTelegramId ?? (/^tg:(\d+)$/.exec(String(reviewer || '')) || [])[1];
    if (role !== 'owner' && selfId != null && Number(selfId) === Number(row.telegram_id)) {
      throw new DepositError('SELF_APPROVE', 'You cannot approve your own deposit. Ask the owner.');
    }
    // With no SMS, nothing proves the money arrived: the amount is only what the player typed. Crediting it
    // is then creating money, which only an owner or a manager may do (after checking the Telebirr app).
    if (row.sms_cents == null && !['owner', 'manager'].includes(role)) {
      throw new DepositError('NO_PROOF', 'No SMS proves this payment yet. The owner or a manager must check Telebirr and approve it.');
    }
    const proven = row.sms_cents != null ? Number(row.sms_cents) : Number(row.claimed_cents);
    const amount = Number.isSafeInteger(amountCents) && amountCents > 0 ? amountCents : proven;
    const mayExceed = allowOver ?? ['owner', 'manager'].includes(role);
    if (amount > proven && !mayExceed) {
      throw new DepositError('OVER_PROVEN',
        `Only the owner or a manager can credit more than ${birr(proven)} Birr${row.sms_cents != null ? ' (the SMS amount)' : ''}.`);
    }
    // If an SMS with this transaction ID exists, consume it so it can't approve anything else.
    await client.query(
      'UPDATE incoming_sms SET matched_deposit_id = $1 WHERE txn_id = $2 AND matched_deposit_id IS NULL',
      [depositId, row.txn_id]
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
  const user = (await db.query('SELECT telegram_id, language FROM users WHERE id = $1', [rows[0].user_id])).rows[0];
  notify.toUser(user.telegram_id, notify.playerTexts(user.language).depositRejected(rows[0].txn_id || `#${rows[0].id}`) + (note ? `\n${note}` : ''));
  return rows[0];
}

/** Admin credit without a player request (for example cash paid in person). */
async function manualDeposit(userId, { amountCents, note, reviewer, role = null }) {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new DepositError('AMOUNT', 'Enter an amount.');
  const result = await db.tx(async client => {
    // Nobody but an owner credits their own player account.
    const selfId = (/^tg:(\d+)$/.exec(String(reviewer || '')) || [])[1];
    if (role !== 'owner' && selfId != null) {
      const { rows: [target] } = await client.query('SELECT telegram_id FROM users WHERE id = $1', [userId]);
      if (target && Number(target.telegram_id) === Number(selfId)) {
        throw new DepositError('SELF_APPROVE', 'You cannot credit your own account. Ask the owner.');
      }
    }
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
  if (!allowed.includes(from.toLowerCase())) {
    // Logged so a forwarder that reports Telebirr under another name (e.g. "+127" or "telebirr") is easy
    // to spot. Only the sender is logged, never the text; a personal phone number is shortened.
    const shown = /\d{7,}/.test(from) ? `…${from.slice(-3)}` : from.slice(0, 20);
    console.log(`[sms] ignored an SMS from sender "${shown}" (allowed: ${settings.smsSenders.join(', ')})`);
    return { stored: false, reason: 'sender_not_allowed' };
  }
  body = String(body ?? '').slice(0, 2000);
  const parsed = parseTelebirrSms(body, settings);
  if (!parsed.received || !parsed.txnId || !parsed.amountCents) {
    await db.query('INSERT INTO incoming_sms (sender, body) VALUES ($1, $2)', [from, String(body).slice(0, 2000)]);
    return { stored: true, matched: false, reason: 'not_a_payment' };
  }
  const { rows } = await db.query(
    `INSERT INTO incoming_sms (sender, body, txn_id, amount_cents, payer_digits) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (txn_id) DO NOTHING RETURNING id`,
    [from, String(body).slice(0, 2000), parsed.txnId, parsed.amountCents, parsed.payerDigits]
  );
  if (!rows.length) return { stored: false, reason: 'duplicate' };
  const pending = await db.query(`SELECT id FROM deposits WHERE txn_id = $1 AND status = 'pending'`, [parsed.txnId]);
  if (!pending.rows.length) return { stored: true, matched: false, txnId: parsed.txnId };
  const outcome = await tryMatchDeposit(pending.rows[0].id);
  const deposit = outcome && outcome.deposit;
  return {
    stored: true, matched: Boolean(deposit), held: Boolean(outcome && outcome.held),
    txnId: parsed.txnId, depositId: deposit ? deposit.id : null
  };
}

function displayName(user) {
  return [user.first_name, user.username ? `@${user.username}` : null, user.phone].filter(Boolean).join(' ');
}

module.exports = {
  DepositError, submitDeposit, tryMatchDeposit, approveDeposit, rejectDeposit, manualDeposit, receiveSms, displayName
};
