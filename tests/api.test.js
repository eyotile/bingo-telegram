'use strict';

const { db, resetDb, quietLog } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const { io: connect } = require('socket.io-client');
const { createApp } = require('../server/app');
const { signInitData } = require('../server/telegramAuth');
const { config } = require('../server/config');

let ctx;
let base;

async function api(method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

function initDataFor(user, extra = {}) {
  return signInitData({ user, auth_date: Math.floor(Date.now() / 1000), query_id: 'Q', ...extra }, process.env.BOT_TOKEN);
}

function emit(socket, event, payload) {
  return new Promise(resolve => socket.emit(event, payload, resolve));
}

test.before(async () => {
  await resetDb();
  ctx = createApp({ log: quietLog });
  await new Promise(resolve => ctx.server.listen(0, resolve));
  base = `http://127.0.0.1:${ctx.server.address().port}`;
  await ctx.manager.start({ autoStart: false });
  for (const engine of ctx.manager.engines.values()) engine.schedule = () => {};
  await Promise.all([...ctx.manager.engines.values()].map(e => e.start()));
});

test.after(async () => {
  ctx.manager.stop();
  ctx.io.close();
  await new Promise(resolve => ctx.server.close(resolve));
  await db.close();
});

test('Telegram login creates the player once and links the inviter', async () => {
  const inviter = await api('POST', '/api/auth/telegram', { body: { initData: initDataFor({ id: 500, first_name: 'Inviter' }) } });
  assert.equal(inviter.status, 200);
  const code = inviter.body.user.refCode;

  const friend = await api('POST', '/api/auth/telegram', {
    body: { initData: initDataFor({ id: 501, first_name: 'Friend', language_code: 'en' }, { start_param: code }) }
  });
  assert.equal(friend.status, 200);
  assert.equal(friend.body.user.language, 'en');
  const again = await api('POST', '/api/auth/telegram', { body: { initData: initDataFor({ id: 501, first_name: 'Friend2' }) } });
  assert.equal(again.body.user.id, friend.body.user.id);
  assert.equal(again.body.user.firstName, 'Friend2');

  const me = await api('GET', '/api/me', { token: inviter.body.token });
  assert.equal(me.body.referrals.invited, 1);
});

test('mini app onboarding: language first, welcome bonus shown, invite links open the mini app', async () => {
  const cfg = await api('GET', '/api/config');
  assert.equal(cfg.body.welcomeBonusCents, 1000);

  const login = await api('POST', '/api/auth/telegram', { body: { initData: initDataFor({ id: 510, first_name: 'New' }) } });
  assert.equal(login.body.user.languageChosen, false);
  const changed = await api('PATCH', '/api/me', { token: login.body.token, body: { language: 'om' } });
  assert.equal(changed.body.user.language, 'om');
  assert.equal(changed.body.user.languageChosen, true);

  const saved = { botUsername: config.botUsername, mainWebApp: config.mainWebApp };
  try {
    config.botUsername = 'test_bingo_bot';
    config.mainWebApp = false;
    let me = await api('GET', '/api/me', { token: login.body.token });
    assert.equal(me.body.inviteLink, `https://t.me/test_bingo_bot?start=${login.body.user.refCode}`);
    config.mainWebApp = true;
    me = await api('GET', '/api/me', { token: login.body.token });
    assert.equal(me.body.inviteLink, `https://t.me/test_bingo_bot?startapp=${login.body.user.refCode}`);
  } finally {
    Object.assign(config, saved);
  }
});

test('forged or missing login data is refused', async () => {
  const forged = initDataFor({ id: 600, first_name: 'A' }).replace('%22A%22', '%22B%22');
  assert.equal((await api('POST', '/api/auth/telegram', { body: { initData: forged } })).status, 401);
  assert.equal((await api('POST', '/api/auth/telegram', { body: {} })).status, 401);
  assert.equal((await api('GET', '/api/me')).status, 401);
  assert.equal((await api('GET', '/api/me', { token: 'abc.def' })).status, 401);
});

test('SMS webhook needs the secret and accepts common forwarder field names', async () => {
  const text = 'You have received ETB 100.00 from X(2519****1234) on 19/12/2026. Your transaction number is CLJ7API001.';
  assert.equal((await api('POST', '/api/sms/incoming', { body: { from: '127', text } })).status, 401);
  const ok = await api('POST', '/api/sms/incoming', { body: { sender: '127', message: text }, headers: { 'x-sms-secret': 'sms-secret' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.stored, true);
});

test('SMS phone heartbeat needs its own key and shows on the dashboard', async () => {
  const smsPhone = require('../server/services/smsPhone');
  assert.equal((await api('GET', '/api/sms/heartbeat')).status, 401);
  assert.equal((await api('GET', '/api/sms/heartbeat?key=sms-secret')).status, 401);
  const key = smsPhone.heartbeatKey();
  assert.equal(key.length, 32);
  assert.notEqual(key, 'sms-secret');
  assert.equal((await api('GET', `/api/sms/heartbeat?key=${key}`)).status, 200);
  assert.equal((await api('POST', `/api/sms/heartbeat?key=${key}`)).status, 200);

  const { body: { token } } = await api('POST', '/api/admin/login', { body: { password: 'admin-pass' } });
  const stats = await api('GET', '/api/admin/stats', { token });
  assert.ok(stats.body.smsPhone.lastHeartbeatAt > Date.now() - 60000);
  assert.equal(stats.body.smsPhone.silentAfterMs, smsPhone.SILENT_AFTER_MS);
});

test('admin API: login, manual deposit, room edit validation', async () => {
  assert.equal((await api('POST', '/api/admin/login', { body: { password: 'wrong' } })).status, 401);
  assert.equal((await api('GET', '/api/admin/stats')).status, 401);
  const player = await api('POST', '/api/auth/dev', { body: { telegramId: 700, phone: '0911000700' } });
  // A player token is not an admin token.
  assert.equal((await api('GET', '/api/admin/stats', { token: player.body.token })).status, 401);

  const { body: { token } } = await api('POST', '/api/admin/login', { body: { password: 'admin-pass' } });
  const tgAdmin = await api('POST', '/api/admin/login', { body: { initData: initDataFor({ id: 999, first_name: 'Boss' }) } });
  assert.ok(tgAdmin.body.token);
  const refused = await api('POST', '/api/admin/login', { body: { initData: initDataFor({ id: 1, first_name: 'X' }) } });
  assert.equal(refused.status, 403);
  assert.match(refused.body.error, /ID 1\b.*not an owner/);

  const dep = await api('POST', `/api/admin/users/${player.body.user.id}/deposit`, { token, body: { amount: 150, note: 'cash' } });
  assert.equal(dep.status, 200);
  const me = await api('GET', '/api/me', { token: player.body.token });
  assert.equal(me.body.user.mainCents, 15000);

  const bad = await api('PATCH', '/api/admin/rooms/1', { token, body: { call_interval_ms: 10 } });
  assert.equal(bad.status, 400);
  const good = await api('PATCH', '/api/admin/rooms/1', { token, body: { stake: 7, mode: 'strict', patterns: { rows: true, corners: true } } });
  assert.equal(good.status, 200);
  assert.equal(good.body.room.stake_cents, 700);
  const easy = await api('PATCH', '/api/admin/rooms/1', { token, body: { mode: 'easy' } });
  assert.equal(easy.status, 400, 'automatic rooms are gone');
  await api('PATCH', '/api/admin/rooms/1', { token, body: { stake: 5 } });

  const users = await api('GET', '/api/admin/users?q=0911000700', { token });
  assert.equal(users.body.users.length, 1);
  const stats = await api('GET', '/api/admin/stats', { token });
  assert.equal(stats.body.stats.users >= 1, true);
});

test('live play over Socket.IO: join, select, deselect, balance push, bad token refused', async () => {
  const a = await api('POST', '/api/auth/dev', { body: { telegramId: 800, phone: '0911000800' } });
  const { body: { token: admin } } = await api('POST', '/api/admin/login', { body: { password: 'admin-pass' } });
  await api('POST', `/api/admin/users/${a.body.user.id}/deposit`, { token: admin, body: { amount: 100 } });

  const bad = connect(base, { auth: { token: 'nope' }, transports: ['websocket'], reconnection: false });
  const refused = await new Promise(resolve => bad.on('connect_error', e => resolve(e.message)));
  assert.equal(refused, 'unauthorized');
  bad.close();

  const socket = connect(base, { auth: { token: a.body.token }, transports: ['websocket'], reconnection: false });
  await new Promise(resolve => socket.on('connect', resolve));
  const balances = [];
  socket.on('balance', b => balances.push(b));

  const joined = await emit(socket, 'join_room', { roomId: 2 });
  assert.equal(joined.ok, true);
  assert.equal(joined.state.round.status, 'selecting');
  assert.equal(joined.state.totalCards, 150);

  const picked = await emit(socket, 'select_card', { roomId: 2, cardId: 42 });
  assert.equal(picked.ok, true);
  assert.deepEqual(picked.mine.cards.map(c => c.cardId), [42]);
  assert.equal(picked.mine.cards[0].card[2][2], 0);

  const dup = await emit(socket, 'select_card', { roomId: 2, cardId: 42 });
  assert.equal(dup.ok, false);
  assert.equal(dup.code, 'ALREADY_YOURS');
  assert.equal((await emit(socket, 'select_card', { roomId: 99, cardId: 1 })).code, 'NO_ROOM');

  await emit(socket, 'deselect_card', { roomId: 2, cardId: 42 });
  await new Promise(r => setTimeout(r, 200));
  assert.ok(balances.length >= 1, "balance pushed (quick changes are combined into one update)");
  assert.equal(balances.at(-1).mainCents, 10000);

  const rooms = await api('GET', '/api/rooms');
  assert.equal(rooms.body.rooms.length, 5);
  socket.close();
});

test('round verification endpoint', async () => {
  const engine = ctx.manager.get(1);
  const a = await api('POST', '/api/auth/dev', { body: { telegramId: 900 } });
  const b = await api('POST', '/api/auth/dev', { body: { telegramId: 901 } });
  const { body: { token: admin } } = await api('POST', '/api/admin/login', { body: { password: 'admin-pass' } });
  for (const p of [a, b]) await api('POST', `/api/admin/users/${p.body.user.id}/deposit`, { token: admin, body: { amount: 50 } });
  const ua = { id: a.body.user.id, banned: false };
  const ub = { id: b.body.user.id, banned: false };
  await engine.selectCard(ua, 1);
  await engine.selectCard(ub, 2);
  const roundId = engine.round.id;
  const pending = await api('GET', `/api/rounds/${roundId}/verify`);
  assert.equal(pending.body.seed, null, 'seed stays secret while the round runs');
  await engine.run(() => engine.closeSelection());
  while (engine.round.status === 'playing') await engine.run(() => engine.callNext());
  const done = await api('GET', `/api/rounds/${roundId}/verify`);
  assert.equal(done.body.hashMatches, true);
  assert.equal(done.body.callsMatch, true);
});

test('/api/me tells the owner and staff they can open the dashboard, and nobody else', async () => {
  const owner = await api('POST', '/api/auth/telegram', { body: { initData: initDataFor({ id: 999, first_name: 'Owner' }) } });
  assert.equal((await api('GET', '/api/me', { token: owner.body.token })).body.staffRole, 'owner');
  const player = await api('POST', '/api/auth/telegram', { body: { initData: initDataFor({ id: 520, first_name: 'P' }) } });
  assert.equal((await api('GET', '/api/me', { token: player.body.token })).body.staffRole, null);
});
