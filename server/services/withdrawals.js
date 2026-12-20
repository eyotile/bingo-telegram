'use strict';

const db = require('../db');
const wallet = require('../wallet');
const { getSettings } = require('../settings');
const notify = require('../notify');
const { displayName } = require('./deposits');

class WithdrawalError extends Error {
  constructor(code, message, params) { super(message); this.code = code; this.params = params; }
}

const birr = cents => (cents / 100).toFixed(2);

/**
 * The amount is taken from the main wallet when the request is made, so it can't be bet while
 * waiting. Rejecting returns it.
 */
async function requestWithdrawal(user, { amountCents, method, account, accountName }) {
  const settings = await getSettings();
  if (!settings.withdrawMethods.includes(method)) throw new WithdrawalError('METHOD', 'Choose a payment method.');
  if (!Number.isSafeInteger(amountCents) || amountCents < settings.minWithdrawCents) {
    throw new WithdrawalError('AMOUNT_MIN', `Minimum withdrawal is ${birr(settings.minWithdrawCents)} Birr.`, { min: birr(settings.minWithdrawCents) });
  }
  if (amountCents > settings.maxWithdrawCents) {
    throw new WithdrawalError('AMOUNT_MAX', `Maximum withdrawal is ${birr(settings.maxWithdrawCents)} Birr.`, { max: birr(settings.maxWithdrawCents) });
  }
  const cleanAccount = String(account || '').trim();
  if (!/^[0-9+ ]{6,20}$/.test(cleanAccount)) throw new WithdrawalError('ACCOUNT', 'Enter a valid phone or account number.');
  if (!user.phone) throw new WithdrawalError('PHONE', 'Share your phone number in the bot first.');

  const withdrawal = await db.tx(async client => {
    await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [user.id]);
    const { rows: [check] } = await client.query(
      `SELECT
         (SELECT COUNT(DISTINCT round_id) FROM bets
            WHERE user_id = $1 AND status IN ('won','lost','disqualified') AND from_bonus_cents < amount_cents) AS games,
         (SELECT COUNT(*) FROM deposits WHERE user_id = $1 AND status = 'approved') AS deposits,
         (SELECT COUNT(*) FROM withdrawals WHERE user_id = $1 AND status = 'pending') AS pending`,
      [user.id]
    );
    if (Number(check.pending) > 0) throw new WithdrawalError('PENDING', 'You already have a withdrawal waiting.');
    if (settings.requireDepositBeforeWithdraw && Number(check.deposits) === 0) {
      throw new WithdrawalError('NO_DEPOSIT', 'Make a deposit before your first withdrawal.');
    }
    if (Number(check.games) < settings.minGamesBeforeWithdraw) {
      throw new WithdrawalError('GAMES', `Play at least ${settings.minGamesBeforeWithdraw} games before withdrawing (you have ${check.games}).`, { min: settings.minGamesBeforeWithdraw, games: Number(check.games) });
    }
    const { rows } = await client.query(
      `INSERT INTO withdrawals (user_id, amount_cents, method, account, account_name)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [user.id, amountCents, method, cleanAccount, String(accountName || '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim().slice(0, 80) || null]
    );
    try {
      await wallet.move(client, {
        userId: user.id, wallet: 'main', amountCents: -amountCents,
        kind: 'withdrawal', refType: 'withdrawal', refId: rows[0].id
      });
    } catch (error) {
      if (error.code === 'INSUFFICIENT_FUNDS') {
        throw new WithdrawalError('FUNDS', 'Not enough withdrawable balance (bonus balance can only be played).');
      }
      throw error;
    }
    return rows[0];
  });

  notify.toAdmins(
    `🔴 Withdrawal #${withdrawal.id}\n${displayName(user)}\n${birr(amountCents)} Birr → ${method.toUpperCase()} ${withdrawal.account}` +
      `${withdrawal.account_name ? ` (${withdrawal.account_name})` : ''}\nSend the money, then press Paid.`,
    [[{ text: '✅ Paid', data: `wd:ok:${withdrawal.id}` }, { text: '❌ Reject & refund', data: `wd:no:${withdrawal.id}` }]]
  );
  return withdrawal;
}

async function markPaid(withdrawalId, { reviewer, note }) {
  const { rows } = await db.query(
    `UPDATE withdrawals SET status = 'paid', reviewed_by = $2, note = $3, decided_at = now()
      WHERE id = $1 AND status = 'pending' RETURNING *`,
    [withdrawalId, reviewer, note || null]
  );
  if (!rows.length) throw new WithdrawalError('NOT_PENDING', 'This withdrawal is no longer pending.');
  const user = (await db.query('SELECT telegram_id, language FROM users WHERE id = $1', [rows[0].user_id])).rows[0];
  notify.toUser(user.telegram_id, notify.playerTexts(user.language).withdrawalSent(birr(rows[0].amount_cents), rows[0].method.toUpperCase(), rows[0].account));
  return rows[0];
}

async function rejectWithdrawal(withdrawalId, { reviewer, note }) {
  const withdrawal = await db.tx(async client => {
    const { rows } = await client.query(
      `UPDATE withdrawals SET status = 'rejected', reviewed_by = $2, note = $3, decided_at = now()
        WHERE id = $1 AND status = 'pending' RETURNING *`,
      [withdrawalId, reviewer, note || null]
    );
    if (!rows.length) throw new WithdrawalError('NOT_PENDING', 'This withdrawal is no longer pending.');
    await wallet.move(client, {
      userId: rows[0].user_id, wallet: 'main', amountCents: rows[0].amount_cents,
      kind: 'withdrawal_refund', refType: 'withdrawal', refId: rows[0].id
    });
    return rows[0];
  });
  const user = (await db.query('SELECT telegram_id, language FROM users WHERE id = $1', [withdrawal.user_id])).rows[0];
  notify.toUser(user.telegram_id, notify.playerTexts(user.language).withdrawalDeclined(birr(withdrawal.amount_cents)) + (note ? `\n${note}` : ''));
  return withdrawal;
}

module.exports = { WithdrawalError, requestWithdrawal, markPaid, rejectWithdrawal };
