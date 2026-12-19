'use strict';

class WalletError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

const COLUMN = { main: 'main_cents', bonus: 'bonus_cents' };

/**
 * Adds amountCents (positive or negative) to a wallet and writes a ledger row, inside `client`'s
 * transaction. Fails with INSUFFICIENT_FUNDS instead of letting a balance go below zero.
 */
async function move(client, { userId, wallet, amountCents, kind, refType = null, refId = null, note = null }) {
  if (!COLUMN[wallet]) throw new Error(`Unknown wallet ${wallet}`);
  if (!Number.isSafeInteger(amountCents) || amountCents === 0) throw new Error('amountCents must be a non-zero integer');
  const column = COLUMN[wallet];
  const { rows } = await client.query(
    `UPDATE users SET ${column} = ${column} + $2
       WHERE id = $1 AND ${column} + $2 >= 0
     RETURNING ${column} AS balance`,
    [userId, amountCents]
  );
  if (!rows.length) throw new WalletError('INSUFFICIENT_FUNDS', 'Not enough balance.');
  if (client.changedUsers) client.changedUsers.add(userId);
  await client.query(
    `INSERT INTO ledger (user_id, wallet, amount_cents, balance_after, kind, ref_type, ref_id, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [userId, wallet, amountCents, rows[0].balance, kind, refType, refId, note]
  );
  return rows[0].balance;
}

/**
 * Takes a stake, spending bonus balance first, then main. Returns how much came from each wallet.
 */
async function debitStake(client, userId, amountCents, ref) {
  const { rows } = await client.query('SELECT main_cents, bonus_cents FROM users WHERE id = $1 FOR UPDATE', [userId]);
  if (!rows.length) throw new WalletError('NO_USER', 'User not found.');
  const { main_cents: main, bonus_cents: bonus } = rows[0];
  if (main + bonus < amountCents) throw new WalletError('INSUFFICIENT_FUNDS', 'Not enough balance.');
  const fromBonus = Math.min(bonus, amountCents);
  const fromMain = amountCents - fromBonus;
  if (fromBonus) await move(client, { userId, wallet: 'bonus', amountCents: -fromBonus, kind: 'bet', ...ref });
  if (fromMain) await move(client, { userId, wallet: 'main', amountCents: -fromMain, kind: 'bet', ...ref });
  return { fromBonus, fromMain };
}

/** Returns a stake to the wallets it came from. */
async function refundStake(client, userId, { fromBonus, fromMain }, ref) {
  if (fromBonus) await move(client, { userId, wallet: 'bonus', amountCents: fromBonus, kind: 'refund', ...ref });
  if (fromMain) await move(client, { userId, wallet: 'main', amountCents: fromMain, kind: 'refund', ...ref });
}

module.exports = { move, debitStake, refundStake, WalletError };
