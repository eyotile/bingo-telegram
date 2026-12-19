'use strict';

const { db, resetDb, createUser, quietLog } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server/app');
const { signInitData } = require('../server/telegramAuth');
const deposits = require('../server/services/deposits');
const withdrawals = require('../server/services/withdrawals');
const { updateSettings, clearCache } = require('../server/settings');
const reports = require('../server/services/reports');
const users = require('../server/services/users');

let ctx;
let base;

async function api(method, path, { token, body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const initDataFor = id => signInitData(
  { user: { id, first_name: `Staff ${id}` }, auth_date: Math.floor(Date.now() / 1000), query_id: 'Q' }, process.env.BOT_TOKEN
);
const ownerToken = async () => (await api('POST', '/api/admin/login', { body: { password: 'admin-pass' } })).body.token;
const today = () => new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10); // Addis Ababa is UTC+3

async function playToEnd(engine) {
  for (let i = 0; i < 80 && engine.round.status === 'playing'; i++) {
    if (engine.round.claimWindowEndsAt) await engine.run(() => engine.settle());
    else await engine.run(() => engine.callNext());
  }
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

test('roles: owner manages staff; cashier and manager only reach what their role allows', async () => {
  const owner = await ownerToken();
  assert.equal((await api('GET', '/api/admin/me', { token: owner })).body.role, 'owner');

  // Someone who is neither owner nor staff can't sign in.
  assert.equal((await api('POST', '/api/admin/login', { body: { initData: initDataFor(700) } })).status, 403);

  assert.equal((await api('POST', '/api/admin/staff', { token: owner, body: { telegramId: 700, name: 'Cashier Abebe', role: 'cashier' } })).status, 200);
  assert.equal((await api('POST', '/api/admin/staff', { token: owner, body: { telegramId: 701, name: 'Manager Sara', role: 'manager' } })).status, 200);
  assert.equal((await api('POST', '/api/admin/staff', { token: owner, body: { telegramId: 702, name: 'X', role: 'owner' } })).status, 400);
  assert.equal((await api('POST', '/api/admin/staff', { token: owner, body: { telegramId: 999, name: 'Owner', role: 'cashier' } })).status, 400);

  const cashier = (await api('POST', '/api/admin/login', { body: { initData: initDataFor(700) } })).body.token;
  const manager = (await api('POST', '/api/admin/login', { body: { initData: initDataFor(701) } })).body.token;
  const me = (await api('GET', '/api/admin/me', { token: cashier })).body;
  assert.equal(me.role, 'cashier');
  assert.equal(me.name, 'Cashier Abebe');

  // Cashier: payments and player lookup only; no house money on the dashboard.
  assert.equal((await api('GET', '/api/admin/deposits', { token: cashier })).status, 200);
  assert.equal((await api('GET', '/api/admin/users', { token: cashier })).status, 200);
  for (const path of ['/api/admin/settings', '/api/admin/reports?from=2026-01-01&to=2026-01-31', '/api/admin/money-check',
    '/api/admin/live', '/api/admin/staff', '/api/admin/audit', '/api/admin/rooms', '/api/admin/agents?from=2026-01-01&to=2026-01-31']) {
    assert.equal((await api('GET', path, { token: cashier })).status, 403, path);
  }
  const stats = (await api('GET', '/api/admin/stats', { token: cashier })).body.stats;
  assert.equal(stats.fees_total, undefined);
  assert.equal(typeof stats.deposits_pending, 'number');

  // Manager: rooms and live view, but no balance changes, agents or settings.
  const player = await createUser(5100);
  assert.equal((await api('GET', '/api/admin/rooms', { token: manager })).status, 200);
  assert.equal((await api('GET', '/api/admin/live', { token: manager })).status, 200);
  assert.equal((await api('POST', `/api/admin/users/${player.id}/adjust`, { token: manager, body: { amount: 100, note: 'gift' } })).status, 403);
  assert.equal((await api('POST', `/api/admin/users/${player.id}/flags`, { token: manager, body: { isAgent: true } })).status, 403);
  assert.equal((await api('POST', `/api/admin/users/${player.id}/flags`, { token: manager, body: { banned: true } })).status, 200);
  assert.equal((await api('PATCH', '/api/admin/settings', { token: manager, body: { minDepositCents: 100 } })).status, 403);

  // Turning a staff member off ends their access immediately, even with a valid token.
  assert.equal((await api('PATCH', '/api/admin/staff/700', { token: owner, body: { active: false } })).status, 200);
  assert.equal((await api('GET', '/api/admin/deposits', { token: cashier })).status, 401);
  // Demoting takes effect at once too.
  assert.equal((await api('PATCH', '/api/admin/staff/701', { token: owner, body: { role: 'cashier' } })).status, 200);
  assert.equal((await api('GET', '/api/admin/rooms', { token: manager })).status, 403);

  // Every staff change is in the action log, with the owner as actor.
  const log = (await api('GET', '/api/admin/audit?action=staff.', { token: owner })).body;
  assert.equal(log.entries.length, 4);
  assert.ok(log.entries.every(e => e.actor === 'password' && e.actor_name === 'Owner (password)'));
});

test('money check balances after deposits, bonuses, withdrawals, adjustments and games; reports add up', async () => {
  const owner = await ownerToken();
  await updateSettings({ minGamesBeforeWithdraw: 0 });
  clearCache();

  const agent = await createUser(6000, { isAgent: true, agentRate: 25 });
  const inviter = await createUser(6001);
  const a = await createUser(6002, { referredBy: agent.id });
  const b = await createUser(6003, { referredBy: inviter.id });
  const c = await createUser(6004);
  for (const [u, birr] of [[a, 300], [b, 200], [c, 500]]) {
    assert.equal((await api('POST', `/api/admin/users/${u.id}/deposit`, { token: owner, body: { amount: birr } })).status, 200);
  }
  // b's first deposit paid the inviter a referral bonus (bonus wallet).
  assert.ok((await users.getById(inviter.id)).bonus_cents > 0);

  // Withdrawals: one paid, one rejected (refunded), one still waiting.
  const w1 = await withdrawals.requestWithdrawal(await users.getById(c.id), { amountCents: 10000, method: 'telebirr', account: '0911000000' });
  await withdrawals.markPaid(w1.id, { reviewer: 'password' });
  const w2 = await withdrawals.requestWithdrawal(await users.getById(c.id), { amountCents: 5000, method: 'telebirr', account: '0911000000' });
  await withdrawals.rejectWithdrawal(w2.id, { reviewer: 'password' });
  await withdrawals.requestWithdrawal(await users.getById(c.id), { amountCents: 6000, method: 'telebirr', account: '0911000000' });

  // Manual adjustments both ways.
  assert.equal((await api('POST', `/api/admin/users/${c.id}/adjust`, { token: owner, body: { amount: 12.5, note: 'promo' } })).status, 200);
  assert.equal((await api('POST', `/api/admin/users/${a.id}/adjust`, { token: owner, body: { amount: -3, note: 'correction' } })).status, 200);

  // A full round in the 10 Birr room (agent commission is paid from the fee) ...
  const engine = ctx.manager.get(2);
  await engine.selectCard(await users.getById(a.id), 10);
  await engine.selectCard(await users.getById(a.id), 11);
  await engine.selectCard(await users.getById(b.id), 12);
  await engine.selectCard(await users.getById(c.id), 13);
  await engine.run(() => engine.closeSelection());
  await playToEnd(engine);
  assert.equal(engine.round.status, 'finished');

  // ... and stakes sitting in a round that hasn't started yet.
  const live = ctx.manager.get(1);
  await live.selectCard(await users.getById(c.id), 77);
  await live.selectCard(await users.getById(b.id), 78);

  const check = (await api('GET', '/api/admin/money-check', { token: owner })).body;
  assert.ok(check.ok, JSON.stringify(check.checks));
  assert.equal(check.byCash, check.byGames);
  assert.equal(check.stakes_in_play, 1000);
  assert.ok(check.fees > 0);
  assert.ok(check.agent_commission > 0, 'agent got a share of the fee');
  assert.equal(check.withdrawals_pending, 6000);
  assert.equal(check.deposits, 100000);

  // Reports for today add up to the same figures.
  const rep = (await api('GET', `/api/admin/reports?from=${today()}&to=${today()}&group=day`, { token: owner })).body;
  assert.equal(rep.rows.length, 1);
  const t = rep.totals;
  assert.equal(t.deposits, 100000);
  assert.equal(t.withdrawals, 10000);
  assert.equal(t.games, 1);
  assert.equal(t.fees, check.fees);
  assert.equal(t.agent_commission, check.agent_commission);
  assert.equal(t.bonuses, check.bonuses);
  assert.equal(t.adjustments, 950);
  assert.equal(t.profit, t.fees - t.agent_commission - t.bonuses - t.adjustments);
  assert.equal(t.active_players, 3);
  assert.equal((await api('GET', '/api/admin/reports?from=2026-02-01&to=2026-01-01', { token: owner })).status, 400);

  // Agents page: the agent's player, their stakes and the commission match the ledger.
  const ag = (await api('GET', `/api/admin/agents?from=${today()}&to=${today()}`, { token: owner })).body.agents;
  assert.equal(ag.length, 1);
  assert.equal(ag[0].players, 1);
  assert.equal(ag[0].stakes, 2000);
  assert.equal(ag[0].commission, check.agent_commission);

  // Live view: the waiting round's cartelas with their players, and never the seed or the draw order.
  const liveView = (await api('GET', '/api/admin/live', { token: owner })).body;
  const room1 = liveView.rooms.find(r => r.roomId === 1);
  assert.deepEqual(room1.cards.map(x => x.cardId), [77, 78]);
  assert.equal(room1.cards[0].player.firstName, 'P6004');
  assert.equal(room1.cards[0].needed, 4, 'nothing called yet: best line is the 4 corners');
  const json = JSON.stringify(liveView);
  assert.ok(!/"seed"|"order"/.test(json), 'live view must not expose the seed or draw order');

  // If someone edits a balance behind the ledger's back, the check says so.
  await db.query('UPDATE users SET main_cents = main_cents + 1 WHERE id = $1', [c.id]);
  const broken = await reports.moneyCheck();
  assert.equal(broken.ok, false);
  assert.equal(broken.checks.find(x => x.key === 'ledger').ok, false);
});
