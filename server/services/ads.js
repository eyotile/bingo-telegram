'use strict';

const db = require('../db');

const MAX_IMAGE_BYTES = 800 * 1024;
const LIST_TTL_MS = 30 * 1000;

class AdError extends Error {
  constructor(message) { super(message); this.code = 'BAD_AD'; }
}

/** The picture formats players' phones can show. SVG is refused: it can carry scripts. */
function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.toString('ascii', 0, 4) === 'GIF8') return 'image/gif';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** "@name" or "t.me/name" become Telegram links; anything else must be an https:// address. */
function cleanLink(value) {
  let s = String(value || '').trim();
  if (!s) return null;
  if (/^@[A-Za-z0-9_]{4,32}$/.test(s)) s = `https://t.me/${s.slice(1)}`;
  else if (/^t\.me\//i.test(s)) s = `https://${s}`;
  let url;
  try { url = new URL(s); } catch { throw new AdError('The link must be a web address starting with https://, or a Telegram @username.'); }
  if (url.protocol !== 'https:') throw new AdError('The link must start with https://');
  if (s.length > 500) throw new AdError('The link is too long.');
  return url.toString();
}

function cleanDate(value, label) {
  if (value === null || value === undefined || value === '') return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new AdError(`${label} is not a valid date.`);
  return d;
}

function validate(input) {
  const b = input || {};
  const title = String(b.title || '').trim();
  const body = String(b.body || '').trim();
  if (title.length > 60) throw new AdError('The title can be at most 60 characters.');
  if (body.length > 200) throw new AdError('The text can be at most 200 characters.');
  const seconds = Number(b.seconds);
  if (!Number.isInteger(seconds) || seconds < 3 || seconds > 30) throw new AdError('Show each ad for 3 to 30 seconds.');
  let roomIds = null;
  if (Array.isArray(b.roomIds) && b.roomIds.length) {
    roomIds = [...new Set(b.roomIds.map(Number))];
    if (roomIds.some(id => !Number.isInteger(id) || id <= 0) || roomIds.length > 50) throw new AdError('Pick the rooms again.');
  }
  const startsAt = cleanDate(b.startsAt, 'The start');
  const endsAt = cleanDate(b.endsAt, 'The end');
  if (startsAt && endsAt && endsAt <= startsAt) throw new AdError('The end must be after the start.');
  const sortOrder = Number(b.sortOrder || 0);
  if (!Number.isInteger(sortOrder) || Math.abs(sortOrder) > 1000) throw new AdError('Order must be a whole number.');
  return { title, body, linkUrl: cleanLink(b.linkUrl), seconds, roomIds, active: b.active !== false, startsAt, endsAt, sortOrder };
}

const COLUMNS = `id, title, body, link_url, image_type, (image IS NOT NULL) AS has_image, seconds, room_ids, active,
  starts_at, ends_at, sort_order, views, clicks, created_at, updated_at`;

/** How the admin app sees an ad. */
function adminView(r) {
  return {
    id: r.id, title: r.title, body: r.body, linkUrl: r.link_url, seconds: r.seconds, roomIds: r.room_ids, active: r.active,
    startsAt: r.starts_at, endsAt: r.ends_at, sortOrder: r.sort_order, views: Number(r.views), clicks: Number(r.clicks),
    imageUrl: r.has_image ? imageUrl(r) : null, createdAt: r.created_at, updatedAt: r.updated_at
  };
}

/** The picture's address changes whenever the ad changes, so phones can keep it cached for good. */
function imageUrl(r) {
  return `/api/ads/${r.id}/image?v=${new Date(r.updated_at).getTime()}`;
}

let cache = null;
function invalidate() { cache = null; }

async function list() {
  const { rows } = await db.query(`SELECT ${COLUMNS} FROM ads ORDER BY sort_order, id`);
  return rows.map(adminView);
}

async function save(id, input) {
  const a = validate(input);
  const params = [a.title, a.body, a.linkUrl, a.seconds, a.roomIds, a.active, a.startsAt, a.endsAt, a.sortOrder];
  const { rows } = id
    ? await db.query(
      `UPDATE ads SET title = $1, body = $2, link_url = $3, seconds = $4, room_ids = $5, active = $6, starts_at = $7,
              ends_at = $8, sort_order = $9, updated_at = now() WHERE id = $10 RETURNING ${COLUMNS}`, [...params, id])
    : await db.query(
      `INSERT INTO ads (title, body, link_url, seconds, room_ids, active, starts_at, ends_at, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${COLUMNS}`, params);
  if (!rows.length) return null;
  invalidate();
  return adminView(rows[0]);
}

async function setImage(id, buf) {
  const type = sniffImage(buf);
  if (!type) throw new AdError('Use a PNG, JPG, GIF or WebP picture.');
  if (buf.length > MAX_IMAGE_BYTES) throw new AdError('The picture is too big (max 800 KB).');
  const { rows } = await db.query(
    `UPDATE ads SET image = $2, image_type = $3, updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`, [id, buf, type]);
  if (!rows.length) return null;
  invalidate();
  return adminView(rows[0]);
}

async function remove(id) {
  const { rowCount } = await db.query('DELETE FROM ads WHERE id = $1', [id]);
  invalidate();
  return rowCount > 0;
}

async function image(id) {
  const { rows } = await db.query('SELECT image, image_type FROM ads WHERE id = $1 AND image IS NOT NULL', [id]);
  return rows[0] || null;
}

/** The ads running now in a room, in order. The list is cached briefly: every player in a room asks for it. */
async function activeFor(roomId) {
  if (!cache || Date.now() - cache.at > LIST_TTL_MS) {
    const { rows } = await db.query(
      `SELECT ${COLUMNS} FROM ads
        WHERE active AND (starts_at IS NULL OR starts_at <= now() + interval '30 seconds')
          AND (ends_at IS NULL OR ends_at > now()) AND (image IS NOT NULL OR title <> '' OR body <> '')
        ORDER BY sort_order, id`);
    cache = { at: Date.now(), rows };
  }
  const now = Date.now();
  return cache.rows
    .filter(r => (!r.room_ids || r.room_ids.includes(Number(roomId)))
      && (!r.starts_at || r.starts_at.getTime() <= now) && (!r.ends_at || r.ends_at.getTime() > now))
    .map(r => ({ id: r.id, title: r.title, body: r.body, linkUrl: r.link_url, seconds: r.seconds, imageUrl: r.image_type ? imageUrl(r) : null }));
}

// Counting. Each player counts once per ad per 10 minutes for views and per minute for clicks, so the numbers
// stay honest if someone taps repeatedly or the app sends twice.
const seen = new Map();
function firstTime(key, windowMs) {
  const now = Date.now();
  if (seen.size > 50000) for (const [k, t] of seen) if (now - t > 10 * 60 * 1000) seen.delete(k);
  const last = seen.get(key);
  if (last && now - last < windowMs) return false;
  seen.set(key, now);
  return true;
}

async function recordViews(userId, ids) {
  const fresh = [...new Set((Array.isArray(ids) ? ids : []).slice(0, 20).map(Number))]
    .filter(id => Number.isInteger(id) && id > 0 && firstTime(`v:${userId}:${id}`, 10 * 60 * 1000));
  if (fresh.length) await db.query('UPDATE ads SET views = views + 1 WHERE id = ANY($1::int[])', [fresh]);
  return fresh.length;
}

async function recordClick(userId, id) {
  if (!firstTime(`c:${userId}:${id}`, 60 * 1000)) return false;
  await db.query('UPDATE ads SET clicks = clicks + 1 WHERE id = $1', [id]);
  return true;
}

module.exports = { list, save, setImage, remove, image, activeFor, recordViews, recordClick, sniffImage, cleanLink, AdError, MAX_IMAGE_BYTES, _reset: () => { invalidate(); seen.clear(); } };
