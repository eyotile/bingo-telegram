'use strict';

const crypto = require('crypto');

/**
 * Verifies Telegram Mini App initData (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app).
 * Every field except `hash` is part of the check string, including `signature`.
 * Returns { user, startParam, authDate } or throws.
 */
function verifyInitData(initData, botToken, maxAgeSeconds, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!botToken) throw new Error('Bot token is not configured.');
  if (typeof initData !== 'string' || !initData || initData.length > 8192) throw new Error('Missing initData.');

  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) throw new Error('Invalid initData hash.');
  params.delete('hash');

  const checkString = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');

  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expected = crypto.createHmac('sha256', secret).update(checkString).digest();
  const given = Buffer.from(hash, 'hex');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    throw new Error('initData signature does not match.');
  }

  const authDate = Number(params.get('auth_date'));
  if (!Number.isInteger(authDate)) throw new Error('initData has no auth_date.');
  if (maxAgeSeconds > 0 && nowSeconds - authDate > maxAgeSeconds) throw new Error('initData has expired.');

  let user;
  try {
    user = JSON.parse(params.get('user') || 'null');
  } catch {
    throw new Error('initData user is not valid JSON.');
  }
  if (!user || !Number.isSafeInteger(user.id)) throw new Error('initData has no user.');

  return { user, startParam: params.get('start_param') || null, authDate };
}

/** Builds signed initData, for tests and local tooling only. */
function signInitData(fields, botToken) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) {
    params.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
  }
  const checkString = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  params.set('hash', crypto.createHmac('sha256', secret).update(checkString).digest('hex'));
  return params.toString();
}

module.exports = { verifyInitData, signInitData };
