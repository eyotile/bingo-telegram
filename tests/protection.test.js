'use strict';

const { db, resetDb, createUser, balances, assertLedgerConsistent, quietLog } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { io: connect } = require('socket.io-client');
const { createApp } = require('../server/app');
const session = require('../server/session');
const deposits = require('../server/services/deposits');
const notify = require('../server/notify');
const { updateSettings, clearCache } = require('../server/settings');

const sent = [];
notify.install({
  user: async (telegramId, text) => sent.push({ to: telegramId, text }),
  admins: async text => sent.push({ to: 'admins', text }),
  owners: async text => sent.push({ to: 'owners', text })
});

const sms = (amount, txn, payer = 'Abebe Kebede(2519****1234)') =>
  `You have received ETB ${amount} from ${payer} on 19/12/2026 18:20:11. Your transaction number is ${txn}.`;

let ctx;
let base;

async function api(method, url, { token, body, raw } = {}) {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const emit = (socket, event, payload) => new Promise(resolve => socket.emit(event, payload, resolve));

test.before(async () => {
  ctx = createApp({ log: quietLog });
  await new Promise(resolve => ctx.server.listen(0, resolve));
  base = `http://127.0.0.1:${ctx.server.address().port}`;
});

test.beforeEach(async () => {
  sent.length = 0;
  await resetDb();
  clearCache();
});

test.after(async () => {
  ctx.manager.stop();
  ctx.io.close();
  await new Promise(resolve => ctx.server.close(resolve));
  await db.close();
});

test('a transaction ID paid from someone else\'s phone is not approved automatically', async () => {
  await updateSettings({ smsRequirePayerMatch: true }); // the owner can turn the payer check on in Settings
  clearCache();
  const thief = await createUser(1, { phone: '0911119999' });   // learned the ID, didn't pay
  const payer = await createUser(2);                            // phone ends 1234, like the SMS

  await deposits.receiveSms({ sender: '127', body: sms('500.00', 'CLJ7STEAL1') });
  const d = await deposits.submitDeposit(thief, { amountCents: 50000, text: 'CLJ7STEAL1' });
  assert.equal(d.status, 'pending');
  assert.equal((await balances(thief.id)).main, 0);
  const alert = sent.find(m => m.to === 'admins' && m.text.includes('needs a check'));
  assert.ok(alert, 'cashiers are asked to check it');
  assert.match(alert.text, /ending 1234.*ends 9999/);

  // The real payer then submits the same ID: refused as a duplicate, and the cashiers are warned.
  await assert.rejects(deposits.submitDeposit(payer, { amountCents: 50000, text: 'CLJ7STEAL1' }), { code: 'DUPLICATE' });
  assert.ok(sent.some(m => m.to === 'admins' && m.text.includes('submitted twice')));
  await assertLedgerConsistent(assert);
});

test('an SMS paid from the player\'s own phone approves; one without a payer number waits', async () => {
  await updateSettings({ smsRequirePayerMatch: true }); // the owner can turn the payer check on in Settings
  clearCache();
  const u = await createUser(1);
  await deposits.receiveSms({ sender: '127', body: sms('100.00', 'CLJ7OWN001') });
  const ok = await deposits.submitDeposit(u, { amountCents: 10000, text: 'CLJ7OWN001' });
  assert.equal(ok.status, 'approved');

  await deposits.receiveSms({ sender: '127', body: 'You have received ETB 100.00 on 19/12/2026. Your transaction number is CLJ7NOPAY1.' });
  const held = await deposits.submitDeposit(u, { amountCents: 10000, text: 'CLJ7NOPAY1' });
  assert.equal(held.status, 'pending');
  assert.equal((await balances(u.id)).main, 10000);

  // With the check switched off in Settings, the old behaviour returns.
  await updateSettings({ smsRequirePayerMatch: false });
  clearCache();
  await deposits.receiveSms({ sender: '127', body: sms('100.00', 'CLJ7OFF001', 'X(2519****0000)') });
  assert.equal((await deposits.submitDeposit(u, { amountCents: 10000, text: 'CLJ7OFF001' })).status, 'approved');
  await assertLedgerConsistent(assert);
});

test('by default a payment from another number is approved at once, and the owner is told the number', async () => {
  const u = await createUser(1, { phone: '0911115678' });
  await deposits.receiveSms({ sender: '127', body: sms('50.00', 'CLJ7OTHER1', 'Abebe(2519****4321)') });
  const d = await deposits.submitDeposit(u, { amountCents: 5000, text: 'CLJ7OTHER1' });
  assert.equal(d.status, 'approved');
  assert.equal((await balances(u.id)).main, 5000);
  const alert = sent.find(m => m.to === 'admins' && m.text.includes(`Deposit #${d.id} auto-approved`));
  assert.match(alert.text, /number ending 4321/);
  // The same transaction ID still works only once.
  const again = await deposits.submitDeposit(await createUser(2), { amountCents: 5000, text: 'CLJ7OTHER1' }).catch(e => e);
  assert.ok(again instanceof Error || again.status !== 'approved');
  assert.equal((await balances(u.id)).main, 5000);
  await assertLedgerConsistent(assert);
});

test('a player can have only a few deposits waiting', async () => {
  const u = await createUser(1);
  for (let i = 0; i < 3; i++) await deposits.submitDeposit(u, { amountCents: 10000, text: `CLJ7WAIT0${i}` });
  await assert.rejects(deposits.submitDeposit(u, { amountCents: 10000, text: 'CLJ7WAIT09' }), { code: 'TOO_MANY_PENDING' });
});

test('rate limits: deposit requests per player and socket spam', async () => {
  const u = await createUser(1, { main: 100000 });
  const token = session.sign({ uid: u.id });
  const statuses = [];
  for (let i = 0; i < 7; i++) {
    statuses.push((await api('POST', '/api/deposits', { token, body: { amount: 100, text: `CLJ7RATE0${i}` } })).status);
  }
  assert.equal(statuses[6], 429);
  const limited = await api('POST', '/api/deposits', { token, body: { amount: 100, text: 'CLJ7RATE99' } });
  assert.equal(limited.body.code, 'RATE_LIMIT');
  assert.ok(limited.body.params.seconds > 0);

  await ctx.manager.start({ autoStart: false });
  try {
    const engine = ctx.manager.get(1);
    engine.schedule = () => {};
    await engine.start();
    const socket = connect(base, { auth: { token }, transports: ['websocket'] });
    await new Promise(resolve => socket.on('connect', resolve));
    await emit(socket, 'join_room', { roomId: 1 });
    const replies = await Promise.all(Array.from({ length: 40 }, (_, i) =>
      emit(socket, i % 2 ? 'deselect_card' : 'select_card', { roomId: 1, cardId: 50 })));
    socket.close();
    const limitedCount = replies.filter(r => r.code === 'RATE_LIMIT').length;
    assert.ok(limitedCount >= 20, `most of a 40-event burst is refused (${limitedCount})`);
    const { rows: [{ n }] } = await db.query(`SELECT COUNT(*)::int AS n FROM ledger WHERE user_id = $1`, [u.id]);
    assert.ok(n <= 20, `spam wrote only ${n} ledger rows`);
  } finally {
    ctx.manager.stop();
  }
  await assertLedgerConsistent(assert);
});

test('balance changes are pushed to the player\'s open app', async () => {
  const u = await createUser(1);
  const socket = connect(base, { auth: { token: session.sign({ uid: u.id }) }, transports: ['websocket'] });
  await new Promise(resolve => socket.on('connect', resolve));
  // (Ids restart with each test, so an update queued for the previous test's user #1 may arrive first.)
  const pushed = new Promise(resolve => socket.on('balance', b => { if (b.mainCents === 25000) resolve(b); }));
  await deposits.manualDeposit(u.id, { amountCents: 25000, reviewer: 'password' });
  const balance = await Promise.race([pushed, new Promise(r => setTimeout(() => r(null), 2000))]);
  socket.close();
  assert.deepEqual(balance, { mainCents: 25000, bonusCents: 0 });
});

test('a broken request body is a 400, not a server error', async () => {
  const res = await api('POST', '/api/auth/telegram', { raw: '{not json' });
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'BAD_REQUEST');
});

test('every error code the server sends has a translation in English, Amharic and Afaan Oromo', async () => {
  const { DICTS } = await import('../web/src/i18n.js');
  const codes = new Set();
  const walk = dir => {
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name);
      if (fs.statSync(file).isDirectory()) walk(file);
      else if (file.endsWith('.js')) {
        for (const m of fs.readFileSync(file, 'utf8').matchAll(/(?:Error\(|code: )'([A-Z][A-Z_]+)'/g)) codes.add(m[1]);
        for (const m of fs.readFileSync(file, 'utf8').matchAll(/\? '([A-Z][A-Z_]+)' : '([A-Z][A-Z_]+)'/g)) { codes.add(m[1]); codes.add(m[2]); }
      }
    }
  };
  walk(path.join(__dirname, '..', 'server'));
  // Admin-only or internal codes never reach a player.
  for (const internal of ['FORBIDDEN', 'LOCKED', 'NOT_PENDING', 'NOT_FOUND', 'ROUND_GONE', 'SELF_APPROVE', 'OVER_PROVEN', 'NO_PROOF']) codes.delete(internal);
  const missing = [];
  for (const lang of ['en', 'am', 'om']) {
    for (const code of codes) if (!DICTS[lang][`error.${code}`]) missing.push(`${lang}: error.${code}`);
    for (const key of Object.keys(DICTS.en)) if (!DICTS[lang][key]) missing.push(`${lang}: ${key}`);
  }
  assert.deepEqual(missing, []);
});

test('approving a held deposit credits what the SMS proves, not what the player typed', async () => {
  await updateSettings({ smsRequirePayerMatch: true }); // the owner can turn the payer check on in Settings
  clearCache();
  const u = await createUser(1, { phone: '0911119999' });        // SMS payer ends 1234: held
  await deposits.receiveSms({ sender: '127', body: sms('10.00', 'CLJ7HELD01') });
  const d = await deposits.submitDeposit(u, { amountCents: 100000000, text: 'CLJ7HELD01' });
  assert.equal(d.status, 'pending');
  const alert = sent.find(m => m.to === 'admins' && m.text.includes('needs a check'));
  assert.match(alert.text, /10\.00 Birr \(SMS\)/);

  // A cashier (or the alert button, which carries no amount on old messages) credits the SMS amount.
  const approved = await deposits.approveDeposit(d.id, { reviewer: 'tg:999', role: 'cashier' });
  assert.equal(approved.amount_cents, 1000);
  assert.equal((await balances(u.id)).main, 1000);
  await assertLedgerConsistent(assert);
});

test('cashiers cannot credit more than proven, nor approve their own deposit', async () => {
  const cashier = await createUser(500);
  const d = await deposits.submitDeposit(cashier, { amountCents: 5000, text: 'CLJ7MINE01' });
  await assert.rejects(deposits.approveDeposit(d.id, { reviewer: 'tg:500', role: 'cashier' }), { code: 'SELF_APPROVE' });
  // No SMS proves this one, so a cashier can't approve it at all (it would be money from nowhere).
  await assert.rejects(deposits.approveDeposit(d.id, { reviewer: 'tg:501', role: 'cashier' }), { code: 'NO_PROOF' });
  await assert.rejects(deposits.approveDeposit(d.id, { reviewer: 'tg:501', role: 'cashier', amountCents: 900000 }), { code: 'NO_PROOF' });
  // A bot button never credits more than proven, whoever taps it.
  await assert.rejects(deposits.approveDeposit(d.id, { reviewer: 'tg:1', role: 'owner', amountCents: 900000, allowOver: false }), { code: 'OVER_PROVEN' });
  // The owner may correct the amount in the panel.
  const ok = await deposits.approveDeposit(d.id, { reviewer: 'tg:1', role: 'owner', amountCents: 6000 });
  assert.equal(ok.amount_cents, 6000);
  await assertLedgerConsistent(assert);
});

test('a manager may approve an unproven deposit after checking Telebirr, but never credit themselves', async () => {
  const player = await createUser(1);
  const d = await deposits.submitDeposit(player, { amountCents: 5000, text: 'CLJ7NOSMS1' });
  const ok = await deposits.approveDeposit(d.id, { reviewer: 'tg:600', role: 'manager' });
  assert.equal(ok.amount_cents, 5000);

  const manager = await createUser(600);
  await assert.rejects(deposits.manualDeposit(manager.id, { amountCents: 100000, reviewer: 'tg:600', role: 'manager' }), { code: 'SELF_APPROVE' });
  const cash = await deposits.manualDeposit(manager.id, { amountCents: 2000, reviewer: 'tg:999', role: 'owner' });
  assert.equal(cash.amount_cents, 2000);
  assert.equal((await balances(manager.id)).main, 2000);
  await assertLedgerConsistent(assert);
});

test('SMS auto-approval: only sender 127, and large amounts wait for an admin', async () => {
  const u = await createUser(1);
  assert.equal((await deposits.receiveSms({ sender: 'telebirr', body: sms('100.00', 'CLJ7SPOOF1') })).reason, 'sender_not_allowed');
  await deposits.receiveSms({ sender: '127', body: sms('9,000.00', 'CLJ7BIG001') });
  const big = await deposits.submitDeposit(u, { amountCents: 900000, text: 'CLJ7BIG001' });
  assert.equal(big.status, 'pending');
  assert.ok(sent.some(m => m.to === 'admins' && /automatic limit/.test(m.text)));
  await updateSettings({ smsSenders: [] });
  assert.equal((await deposits.receiveSms({ sender: '127', body: sms('100.00', 'CLJ7NONE01') })).reason, 'sender_not_allowed');
});

test('non-numeric ids are a 400, and socket errors never leak database messages', async () => {
  assert.equal((await api('GET', '/api/rounds/abc/verify')).status, 400);
  // Not player #1: the socket-spam test above drains that player's rate limit, which refills over seconds.
  await createUser(90);
  const u = await createUser(1, { main: 0 });
  assert.notEqual(u.id, 1);
  await ctx.manager.start({ autoStart: false });
  const socket = connect(base, { auth: { token: session.sign({ uid: u.id }) }, transports: ['websocket'] });
  const errorLog = console.error;
  try {
    const engine = ctx.manager.get(1);
    engine.schedule = () => {};
    await engine.start();
    if (!socket.connected) await new Promise(resolve => socket.once('connect', resolve));
    const poor = await emit(socket, 'select_card', { roomId: 1, cardId: 5 });
    assert.equal(poor.code, 'INSUFFICIENT_FUNDS');
    engine.selectCard = async () => {
      throw Object.assign(new Error('duplicate key value violates unique constraint "bets_round_card_live_idx"'), { code: '23505' });
    };
    console.error = () => {};
    const broken = await emit(socket, 'select_card', { roomId: 1, cardId: 6 });
    assert.deepEqual(broken, { ok: false, code: 'ERROR', error: 'Something went wrong.' });
  } finally {
    console.error = errorLog;
    socket.close();
    ctx.manager.stop();
  }
});

test('a silent SMS phone alerts the admins once, and again when it is back', async () => {
  const smsPhone = require('../server/services/smsPhone');
  assert.equal(await smsPhone.checkSilence(), false); // never checked in: nothing to report
  await smsPhone.recordHeartbeat();
  assert.equal(await smsPhone.checkSilence(), false); // fresh heartbeat
  await db.query(`UPDATE sms_phone SET last_heartbeat_at = now() - interval '25 minutes'`);
  assert.equal(await smsPhone.checkSilence(), true);
  assert.equal(await smsPhone.checkSilence(), false); // only one alert per silence
  assert.equal(sent.filter(m => m.to === 'admins' && m.text.includes('not checked in for 25 minutes')).length, 1);
  await smsPhone.recordHeartbeat();
  assert.ok(sent.some(m => m.to === 'admins' && m.text.includes('back online')));
  const before = sent.length;
  await smsPhone.recordHeartbeat(); // a normal check-in sends nothing
  assert.equal(sent.length, before);
});
