'use strict';

const { db, resetDb, createUser, quietLog } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server/app');
const session = require('../server/session');
const ads = require('../server/services/ads');

// A real 1x1 PNG, and a script-carrying SVG that must be refused.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

let ctx;
let base;
let owner;
async function call(method, url, { token, body, raw, type } = {}) {
  const headers = { ...(token ? { authorization: `Bearer ${token}` } : {}) };
  if (raw) headers['content-type'] = type;
  else if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${url}`, { method, headers, body: raw || (body === undefined ? undefined : JSON.stringify(body)) });
  const isJson = (res.headers.get('content-type') || '').includes('json');
  return { status: res.status, headers: res.headers, body: isJson ? await res.json() : Buffer.from(await res.arrayBuffer()) };
}
const ad = (extra = {}) => ({ title: 'Shop', body: 'Big sale', linkUrl: '@homebingo_shop', seconds: 5, ...extra });

test.before(async () => {
  ctx = createApp({ log: quietLog });
  await new Promise(resolve => ctx.server.listen(0, resolve));
  base = `http://127.0.0.1:${ctx.server.address().port}`;
});
test.beforeEach(async () => {
  await resetDb();
  ads._reset();
  owner = (await call('POST', '/api/admin/login', { body: { password: 'admin-pass' } })).body.token;
});
test.after(async () => {
  ctx.manager.stop();
  ctx.io.close();
  await new Promise(resolve => ctx.server.close(resolve));
  await db.close();
});

test('owner creates an ad with a picture; players in the right rooms see it', async () => {
  const created = await call('POST', '/api/admin/ads', { token: owner, body: ad({ roomIds: [1, 2] }) });
  assert.equal(created.status, 200);
  const { id, linkUrl } = created.body.ad;
  assert.equal(linkUrl, 'https://t.me/homebingo_shop');

  assert.equal((await call('PUT', `/api/admin/ads/${id}/image`, { token: owner, raw: SVG, type: 'image/svg+xml' })).status, 400);
  assert.equal((await call('PUT', `/api/admin/ads/${id}/image`, { token: owner, raw: Buffer.alloc(900 * 1024, 1), type: 'image/png' })).status, 413);
  const up = await call('PUT', `/api/admin/ads/${id}/image`, { token: owner, raw: PNG, type: 'image/png' });
  assert.equal(up.status, 200);
  assert.match(up.body.ad.imageUrl, new RegExp(`^/api/ads/${id}/image\\?v=\\d+$`));

  const player = session.sign({ uid: (await createUser(10)).id });
  assert.equal((await call('GET', '/api/ads?roomId=1')).status, 401);
  const inRoom1 = await call('GET', '/api/ads?roomId=1', { token: player });
  assert.equal(inRoom1.body.ads.length, 1);
  assert.equal(inRoom1.body.ads[0].seconds, 5);
  assert.equal((await call('GET', '/api/ads?roomId=3', { token: player })).body.ads.length, 0);

  // The picture loads without a token, cached for good, as the type it really is.
  const img = await call('GET', inRoom1.body.ads[0].imageUrl);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.match(img.headers.get('cache-control'), /immutable/);
  assert.deepEqual(img.body, PNG);
});

test('switched-off, not-yet-started and ended ads are not shown', async () => {
  const player = session.sign({ uid: (await createUser(11)).id });
  const hour = 3600 * 1000;
  await call('POST', '/api/admin/ads', { token: owner, body: ad({ title: 'off', active: false }) });
  await call('POST', '/api/admin/ads', { token: owner, body: ad({ title: 'later', startsAt: new Date(Date.now() + hour).toISOString() }) });
  await call('POST', '/api/admin/ads', { token: owner, body: ad({ title: 'over', startsAt: new Date(Date.now() - 2 * hour).toISOString(), endsAt: new Date(Date.now() - hour).toISOString() }) });
  await call('POST', '/api/admin/ads', { token: owner, body: ad({ title: 'now', sortOrder: 1 }) });
  const now = await call('GET', '/api/ads?roomId=4', { token: player });
  assert.deepEqual(now.body.ads.map(a => a.title), ['now']);
});

test('bad ads are refused with a clear message', async () => {
  const bad = async body => (await call('POST', '/api/admin/ads', { token: owner, body })).body.error;
  assert.match(await bad(ad({ seconds: 60 })), /3 to 30 seconds/);
  assert.match(await bad(ad({ linkUrl: 'javascript:alert(1)' })), /https/);
  assert.match(await bad(ad({ linkUrl: 'http://example.com' })), /https/);
  assert.match(await bad(ad({ title: 'x'.repeat(61) })), /60 characters/);
  assert.match(await bad(ad({ startsAt: '2026-12-25T10:00:00Z', endsAt: '2026-12-24T10:00:00Z' })), /after the start/);
});

test('views and clicks count once per player per period; managers and cashiers may run ads; a cashier gets nothing more', async () => {
  const { body: { ad: a } } = await call('POST', '/api/admin/ads', { token: owner, body: ad() });
  const p1 = session.sign({ uid: (await createUser(12)).id });
  const p2 = session.sign({ uid: (await createUser(13)).id });
  await call('POST', '/api/ads/views', { token: p1, body: { ids: [a.id, a.id] } });
  await call('POST', '/api/ads/views', { token: p1, body: { ids: [a.id] } });
  await call('POST', '/api/ads/views', { token: p2, body: { ids: [a.id] } });
  await call('POST', `/api/ads/${a.id}/click`, { token: p1 });
  await call('POST', `/api/ads/${a.id}/click`, { token: p1 });
  const listed = (await call('GET', '/api/admin/ads', { token: owner })).body.ads[0];
  assert.equal(listed.views, 2);
  assert.equal(listed.clicks, 1);

  await db.query(`INSERT INTO staff (telegram_id, name, role, added_by) VALUES (700, 'M', 'manager', 'test'), (701, 'C', 'cashier', 'test')`);
  const manager = session.sign({ admin: 'tg:700' }, 3600);
  const cashier = session.sign({ admin: 'tg:701' }, 3600);
  assert.equal((await call('GET', '/api/admin/ads', { token: manager })).status, 200);
  assert.equal((await call('GET', '/api/admin/ads', { token: cashier })).status, 200);
  assert.equal((await call('GET', '/api/admin/withdrawals', { token: cashier })).status, 200);
  assert.equal((await call('GET', '/api/admin/deposits', { token: cashier })).status, 200);
  for (const path of ['/api/admin/settings', '/api/admin/rooms', '/api/admin/staff', '/api/admin/reports']) {
    assert.equal((await call('GET', path, { token: cashier })).status, 403, path);
  }
  assert.equal((await call('DELETE', `/api/admin/ads/${a.id}`, { token: cashier })).status, 200);
  assert.equal((await call('GET', '/api/ads?roomId=1', { token: p1 })).body.ads.length, 0);
  const log = await db.query(`SELECT action FROM audit_log WHERE action LIKE 'ad.%' ORDER BY id`);
  assert.deepEqual(log.rows.map(r => r.action), ['ad.create', 'ad.delete']);
});
