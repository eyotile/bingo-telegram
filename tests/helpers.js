'use strict';

// Must be required before any server module: config is read at load time.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgresql://bingo:bingo@localhost:5432/bingo_test';
process.env.BOT_TOKEN = '123456:TEST-token-for-unit-tests';
process.env.SESSION_SECRET = 'test-session-secret-0123456789abcdef0123456789';
process.env.DEV_AUTH = 'true';
process.env.SMS_WEBHOOK_SECRET = 'sms-secret';
process.env.ADMIN_PASSWORD = 'admin-pass';
process.env.ADMIN_TELEGRAM_IDS = '999';

const db = require('../server/db');
const settings = require('../server/settings');

async function resetDb() {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await db.migrate();
  settings.clearCache();
}

async function createUser(telegramId, { main = 0, bonus = 0, phone = '0911001234', referredBy = null, isAgent = false, agentRate = 0 } = {}) {
  const { rows } = await db.query(
    `INSERT INTO users (telegram_id, first_name, ref_code, phone, main_cents, bonus_cents, referred_by, is_agent, agent_rate_pct, language_chosen)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true) RETURNING *`,
    [telegramId, `P${telegramId}`, `REF${String(telegramId).padStart(4, '0')}`, phone, main, bonus, referredBy, isAgent, agentRate]
  );
  // Opening balances go through the ledger too, so balance == SUM(ledger) holds for every user.
  if (main) await db.query(`INSERT INTO ledger (user_id, wallet, amount_cents, balance_after, kind) VALUES ($1, 'main', $2, $2, 'opening')`, [rows[0].id, main]);
  if (bonus) await db.query(`INSERT INTO ledger (user_id, wallet, amount_cents, balance_after, kind) VALUES ($1, 'bonus', $2, $2, 'opening')`, [rows[0].id, bonus]);
  return rows[0];
}

async function balances(userId) {
  const { rows } = await db.query('SELECT main_cents, bonus_cents FROM users WHERE id = $1', [userId]);
  return { main: rows[0].main_cents, bonus: rows[0].bonus_cents };
}

async function totalMoney() {
  const { rows } = await db.query('SELECT COALESCE(SUM(main_cents + bonus_cents), 0) AS total FROM users');
  return Number(rows[0].total);
}

/** Every wallet balance must equal the sum of its ledger rows. */
async function assertLedgerConsistent(assert) {
  const { rows } = await db.query(`
    SELECT u.id, u.main_cents, u.bonus_cents,
      COALESCE((SELECT SUM(amount_cents) FROM ledger l WHERE l.user_id = u.id AND l.wallet = 'main'), 0) AS lm,
      COALESCE((SELECT SUM(amount_cents) FROM ledger l WHERE l.user_id = u.id AND l.wallet = 'bonus'), 0) AS lb
    FROM users u`);
  for (const r of rows) {
    assert.equal(Number(r.lm), r.main_cents, `user ${r.id} main balance != ledger`);
    assert.equal(Number(r.lb), r.bonus_cents, `user ${r.id} bonus balance != ledger`);
  }
}

function recorder() {
  const events = [];
  return {
    events,
    emitter: {
      toRoom: (roomId, event, data) => events.push({ to: `room:${roomId}`, event, data }),
      toUser: (userId, event, data) => events.push({ to: `user:${userId}`, event, data })
    },
    of: name => events.filter(e => e.event === name)
  };
}

const quietLog = { log() {}, warn() {}, error: (...a) => console.error(...a) };

/**
 * Plays a round to its end like players who tick every called number and press BINGO on time.
 * With { claim: false } nobody claims, so the round runs out of balls.
 */
async function playToEnd(engine, { claim = true } = {}) {
  const { getCard, claimStatus } = require('../server/game/bingo');
  for (let i = 0; i < 160 && engine.round.status === 'playing'; i++) {
    if (engine.round.claimWindowEndsAt) { await engine.run(() => engine.settle()); continue; }
    await engine.run(() => engine.callNext());
    if (!claim || engine.round.status !== 'playing') continue;
    const called = new Set(engine.round.called);
    const last = engine.round.called.at(-1);
    for (const [cardId, entry] of engine.round.cards) {
      if (entry.disqualified || engine.round.status !== 'playing') continue; // the first BINGO ends the round
      const card = getCard(cardId);
      if (claimStatus(card, called, last, engine.round.patterns).status === 'fresh') {
        await engine.claim({ id: entry.userId }, cardId, card.flat().filter(n => called.has(n)));
      }
    }
  }
}

module.exports = { playToEnd, db, resetDb, createUser, balances, totalMoney, assertLedgerConsistent, recorder, quietLog };
