'use strict';

const { db, resetDb, createUser, balances, totalMoney, assertLedgerConsistent, recorder } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const { RoomEngine, refundRound } = require('../server/game/RoomEngine');
const { GameManager } = require('../server/game/GameManager');
const { createApp } = require('../server/app');
const { guessLimiter } = require('../server/api/admin');
const { signInitData } = require('../server/telegramAuth');

const EASY_ROOM = 1;
const silent = { log() {}, warn() {}, error() {} };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function manualEngine(roomId, rec) {
  const engine = new RoomEngine(roomId, { emitter: rec.emitter, log: silent });
  engine.schedule = () => {};
  return engine;
}

async function roundStatus(id) {
  return (await db.query('SELECT status, cancel_reason FROM rounds WHERE id = $1', [id])).rows[0];
}

async function waitFor(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(50);
  }
  return false;
}

test.beforeEach(resetDb);
test.after(() => db.close());

test('a round refunded elsewhere is never paid as well (deploy overlap)', async () => {
  const a = await createUser(1, { main: 5000 });
  const b = await createUser(2, { main: 5000 });
  const before = await totalMoney();
  const rec = recorder();
  const engine = manualEngine(EASY_ROOM, rec);
  await engine.start();
  await engine.selectCard(a, 1);
  await engine.selectCard(b, 2);
  await engine.run(() => engine.closeSelection());
  for (let i = 0; i < 3; i++) await engine.run(() => engine.callNext());

  // A second instance starts and refunds the round this one is still playing ...
  await refundRound(engine.round.id, 'server_restart');
  // ... then this instance reaches a winner. It must not pay.
  for (let i = 0; i < 80 && engine.round.status === 'playing'; i++) await engine.run(() => engine.callNext());

  assert.equal(engine.round.status, 'cancelled');
  assert.equal(rec.of('round_result').length, 0, 'no winner announced');
  assert.equal(rec.of('round_cancelled').length, 1, 'players told the round was stopped');
  assert.deepEqual(await balances(a.id), { main: 5000, bonus: 0 });
  assert.deepEqual(await balances(b.id), { main: 5000, bonus: 0 });
  assert.equal(await totalMoney(), before);
  assert.equal((await roundStatus(engine.round.id)).status, 'cancelled');
  // Refunding again (another restart) changes nothing.
  assert.deepEqual(await refundRound(engine.round.id, 'server_restart'), []);
  await assertLedgerConsistent(assert);
});

test('a round can not start or take cartelas once it was closed elsewhere', async () => {
  const a = await createUser(1, { main: 5000 });
  const b = await createUser(2, { main: 5000 });
  const c = await createUser(3, { main: 5000 });
  const engine = manualEngine(EASY_ROOM, recorder());
  await engine.start();
  await engine.selectCard(a, 1);
  await engine.selectCard(c, 3);
  await refundRound(engine.round.id, 'server_restart');
  await assert.rejects(engine.selectCard(b, 2), { code: 'SELECTION_CLOSED' });
  await assert.rejects(engine.run(() => engine.closeSelection()), { code: 'ROUND_GONE' });
  assert.deepEqual(await balances(a.id), { main: 5000, bonus: 0 });
  assert.deepEqual(await balances(b.id), { main: 5000, bonus: 0 });
  assert.deepEqual(await balances(c.id), { main: 5000, bonus: 0 });
  await assertLedgerConsistent(assert);
});

test('only one instance runs the game; the next one takes over when it stops', async () => {
  const one = new GameManager({ emitter: recorder().emitter, log: silent, lockRetryMs: 50 });
  const two = new GameManager({ emitter: recorder().emitter, log: silent, lockRetryMs: 50 });
  try {
    assert.equal(await one.start({ autoStart: false }), true);
    await Promise.all([...one.engines.values()].map(e => { e.schedule = () => {}; return e.start(); }));
    const a = await createUser(1, { main: 5000 });
    await one.get(EASY_ROOM).selectCard(a, 1);
    const roundId = one.get(EASY_ROOM).round.id;

    // The new instance starts while the old one holds the lock: it waits and touches nothing.
    assert.equal(await two.start({ autoStart: false }), false);
    await sleep(200);
    assert.equal(two.running, false);
    assert.equal((await roundStatus(roundId)).status, 'selecting');

    // The old instance shuts down: it refunds its open rounds and releases the lock.
    await one.shutdown();
    assert.equal((await roundStatus(roundId)).cancel_reason, 'server_restart');
    assert.deepEqual(await balances(a.id), { main: 5000, bonus: 0 });
    assert.ok(await waitFor(() => two.running), 'the new instance took over');
  } finally {
    one.stop();
    two.stop();
  }
  await assertLedgerConsistent(assert);
});

test('losing the database connection pauses the rooms; they resume and refund when it is back', async () => {
  const rec = recorder();
  const manager = new GameManager({ emitter: rec.emitter, log: silent, lockRetryMs: 50 });
  try {
    await manager.start({ autoStart: false });
    const engine = manager.get(EASY_ROOM);
    engine.schedule = () => {};
    await engine.start();
    const a = await createUser(1, { main: 5000 });
    const b = await createUser(2, { main: 5000 });
    await engine.selectCard(a, 1);
    await engine.selectCard(b, 2);
    await engine.run(() => engine.closeSelection());
    const roundId = engine.round.id;

    // The database drops the lock connection (as in a restart).
    const { rows: [lock] } = await db.query(
      `SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND granted AND objid = 72440031`);
    await db.query('SELECT pg_terminate_backend($1)', [lock.pid]);
    assert.ok(await waitFor(() => !manager.running || engine.stopped), 'rooms paused');

    // It reconnects, refunds the interrupted round and tells the players.
    assert.ok(await waitFor(async () => manager.running && (await roundStatus(roundId)).status === 'cancelled'));
    assert.deepEqual(await balances(a.id), { main: 5000, bonus: 0 });
    assert.ok(rec.of('round_cancelled').some(e => e.data.roundId === roundId));
  } finally {
    manager.stop();
  }
  await assertLedgerConsistent(assert);
});

test('if the refund fails, the round is kept and refunded once the database works again', async () => {
  const a = await createUser(1, { main: 5000 });
  const b = await createUser(2, { main: 5000 });
  const engine = new RoomEngine(EASY_ROOM, { emitter: recorder().emitter, log: silent });
  engine.failRetryMs = 50;
  await engine.start();
  clearTimeout(engine.timer);
  await engine.selectCard(a, 1);
  await engine.selectCard(b, 2);
  const roundId = engine.round.id;

  const realTx = db.tx;
  let failures = 3;
  db.tx = (...args) => (failures-- > 0 ? Promise.reject(new Error('database down')) : realTx(...args));
  try {
    await engine.fail(new Error('database down'));
    assert.ok(await waitFor(async () => (await roundStatus(roundId)).status === 'cancelled'), 'refunded after retries');
  } finally {
    db.tx = realTx;
    engine.stop();
  }
  assert.deepEqual(await balances(a.id), { main: 5000, bonus: 0 });
  assert.deepEqual(await balances(b.id), { main: 5000, bonus: 0 });
  await assertLedgerConsistent(assert);
});

test('admin password guessing is locked out; Telegram sign-in still works; health check reports the database', async () => {
  const ctx = createApp({ log: silent });
  await new Promise(resolve => ctx.server.listen(0, resolve));
  const base = `http://127.0.0.1:${ctx.server.address().port}`;
  const login = async body => {
    const res = await fetch(`${base}/api/admin/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
    });
    return { status: res.status, body: await res.json() };
  };
  guessLimiter.reset();
  try {
    const health = await (await fetch(`${base}/healthz`)).json();
    assert.equal(health.ok, true);

    assert.equal((await login({ password: 'admin-pass' })).status, 200);
    const guesses = await Promise.all(Array.from({ length: 5 }, (_, i) => login({ password: `guess-${i}` })));
    assert.ok(guesses.every(g => g.status === 401));
    // Even the right password is refused while locked.
    const locked = await login({ password: 'admin-pass' });
    assert.equal(locked.status, 429);
    assert.equal(locked.body.code, 'LOCKED');
    // The owner can still get in from Telegram (ADMIN_TELEGRAM_IDS=999 in tests).
    const initData = signInitData({ user: { id: 999, first_name: 'Owner' }, auth_date: Math.floor(Date.now() / 1000), query_id: 'Q' }, process.env.BOT_TOKEN);
    assert.equal((await login({ initData })).status, 200);

    const { rows } = await db.query(`SELECT action FROM audit_log WHERE action LIKE 'login.%'`);
    assert.equal(rows.filter(r => r.action === 'login.failed').length, 5);
    assert.equal(rows.filter(r => r.action === 'login.password').length, 1);
  } finally {
    guessLimiter.reset();
    ctx.manager.stop();
    ctx.io.close();
    await new Promise(resolve => ctx.server.close(resolve));
  }
});
