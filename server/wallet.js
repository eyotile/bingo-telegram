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

/**
 * Buys one cartela in a single SQL statement (one database round trip instead of about ten): checks the
 * round is still selecting, locks the player, takes the stake (bonus first, then main), inserts the bet
 * and writes the ledger rows. The statement is atomic: if any part fails, nothing is written.
 * `run` is db.query or a transaction client's query.
 */
async function placeStake(run, { roundId, userId, cardId, amountCents, autoClaim = false }) {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new Error('amountCents must be a positive integer');
  const { rows: [r] } = await run(
    `WITH open AS (
       SELECT id FROM rounds WHERE id = $1 AND status = 'selecting' FOR SHARE
     ), u AS (
       SELECT id, main_cents, bonus_cents, LEAST(bonus_cents, $4::bigint) AS from_bonus
         FROM users WHERE id = $2 AND EXISTS (SELECT 1 FROM open) FOR UPDATE
     ), paid AS (
       UPDATE users SET bonus_cents = users.bonus_cents - u.from_bonus,
                        main_cents = users.main_cents - ($4::bigint - u.from_bonus)
         FROM u WHERE users.id = u.id AND u.main_cents + u.bonus_cents >= $4::bigint
       RETURNING users.id, users.main_cents, users.bonus_cents, u.from_bonus, $4::bigint - u.from_bonus AS from_main
     ), bet AS (
       INSERT INTO bets (round_id, user_id, card_id, amount_cents, auto_claim, from_bonus_cents)
       SELECT $1, id, $3, $4, $5, from_bonus FROM paid
       RETURNING id
     ), led AS (
       INSERT INTO ledger (user_id, wallet, amount_cents, balance_after, kind, ref_type, ref_id)
       SELECT p.id, w.wallet, -w.amount, w.balance, 'bet', 'bet', bet.id
         FROM paid p CROSS JOIN bet
         CROSS JOIN LATERAL (VALUES (1, 'bonus', p.from_bonus, p.bonus_cents),
                                    (2, 'main', p.from_main, p.main_cents)) AS w(n, wallet, amount, balance)
        WHERE w.amount > 0
        ORDER BY w.n
     )
     SELECT EXISTS (SELECT 1 FROM open) AS open, EXISTS (SELECT 1 FROM u) AS found,
            (SELECT id FROM bet) AS bet_id, p.from_bonus, p.from_main, p.main_cents, p.bonus_cents
       FROM (SELECT 1) AS one LEFT JOIN paid p ON true`,
    [roundId, userId, cardId, amountCents, autoClaim]
  );
  if (!r.open) return { closed: true };
  if (!r.found) throw new WalletError('NO_USER', 'User not found.');
  if (r.bet_id == null) throw new WalletError('INSUFFICIENT_FUNDS', 'Not enough balance.');
  return { betId: r.bet_id, fromBonus: r.from_bonus, fromMain: r.from_main, balance: { mainCents: r.main_cents, bonusCents: r.bonus_cents } };
}

/**
 * Undoes placeStake in one statement: marks the bet refunded and returns the stake to its wallets.
 * Returns the new balances, or null if the bet was already refunded.
 */
async function returnStake(run, { betId, userId, fromBonus, fromMain }) {
  const { rows: [r] } = await run(
    `WITH b AS (
       UPDATE bets SET status = 'refunded' WHERE id = $1 AND user_id = $2 AND status <> 'refunded' RETURNING id
     ), paid AS (
       UPDATE users SET bonus_cents = bonus_cents + $3::bigint, main_cents = main_cents + $4::bigint
         FROM b WHERE users.id = $2
       RETURNING users.id, users.main_cents, users.bonus_cents
     ), led AS (
       INSERT INTO ledger (user_id, wallet, amount_cents, balance_after, kind, ref_type, ref_id)
       SELECT p.id, w.wallet, w.amount, w.balance, 'refund', 'bet', $1
         FROM paid p
         CROSS JOIN LATERAL (VALUES (1, 'bonus', $3::bigint, p.bonus_cents),
                                    (2, 'main', $4::bigint, p.main_cents)) AS w(n, wallet, amount, balance)
        WHERE w.amount > 0
        ORDER BY w.n
     )
     SELECT p.main_cents, p.bonus_cents FROM (SELECT 1) AS one LEFT JOIN paid p ON true`,
    [betId, userId, fromBonus, fromMain]
  );
  return r.main_cents == null ? null : { mainCents: r.main_cents, bonusCents: r.bonus_cents };
}

module.exports = { move, debitStake, refundStake, placeStake, returnStake, WalletError };
