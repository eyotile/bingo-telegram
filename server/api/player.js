'use strict';

const crypto = require('crypto');

const express = require('express');
const db = require('../db');
const { config } = require('../config');
const session = require('../session');
const { verifyInitData } = require('../telegramAuth');
const users = require('../services/users');
const staff = require('../services/staff');
const deposits = require('../services/deposits');
const smsPhone = require('../services/smsPhone');
const withdrawals = require('../services/withdrawals');
const { getSettings } = require('../settings');
const fairness = require('../game/fairness');
const ads = require('../services/ads');

const { httpLimit } = require('../rateLimit');

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** Converts a birr amount from the client ("50", 50, "50.5") to santim. */
function toCents(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0 || number > 10_000_000) return NaN;
  return Math.round(number * 100);
}

function page(req) {
  const p = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  return { limit: 20, offset: (p - 1) * 20, page: p };
}

async function requireUser(req, res, next) {
  const payload = session.verify(session.bearer(req));
  if (!payload || !payload.uid) return res.status(401).json({ error: 'Please reopen the app from Telegram.', code: 'REOPEN' });
  const user = await users.getById(payload.uid);
  if (!user) return res.status(401).json({ error: 'Account not found.', code: 'NO_USER' });
  if (user.banned) return res.status(403).json({ error: 'Your account is suspended.', code: 'BANNED' });
  req.user = user;
  next();
}

function playerRouter({ manager }) {
  const router = express.Router();
  // Ids in the path must be whole numbers; anything else is a 400, not a database error.
  for (const name of ['id', 'telegramId']) {
    router.param(name, (req, res, next, value) => (/^\d{1,18}$/.test(value) ? next() : res.status(400).json({ error: 'Bad id.' })));
  }
  // Deposit and withdrawal requests: 6 per player per 10 minutes. Each one alerts the cashiers.
  const moneyLimit = httpLimit({ windowMs: 10 * 60 * 1000, perAccount: 6, key: req => `u:${req.user.id}` });

  router.post('/auth/telegram', wrap(async (req, res) => {
    let verified;
    try {
      verified = verifyInitData(req.body && req.body.initData, config.botToken, config.initDataMaxAgeSeconds);
    } catch (error) {
      return res.status(401).json({ error: error.message, code: 'REOPEN' });
    }
    const { user } = await users.upsertTelegramUser(verified.user, verified.startParam);
    res.json({ token: session.sign({ uid: user.id }), user: users.publicUser(user) });
  }));

  if (config.devAuth) {
    // Local development and automated tests only. Refused in production by assertProductionConfig().
    router.post('/auth/dev', wrap(async (req, res) => {
      const telegramId = Number(req.body.telegramId);
      if (!Number.isSafeInteger(telegramId)) return res.status(400).json({ error: 'telegramId required' });
      const { user } = await users.upsertTelegramUser(
        { id: telegramId, first_name: req.body.firstName || `Player ${telegramId}`, language_code: 'en' },
        req.body.startParam || null
      );
      if (req.body.phone && !user.phone) await users.setPhone(telegramId, req.body.phone);
      res.json({ token: session.sign({ uid: user.id }), user: users.publicUser(await users.getById(user.id)) });
    }));
  }

  router.get('/config', wrap(async (req, res) => {
    const s = await getSettings();
    res.json({
      brandName: config.brandName,
      botUsername: config.botUsername,
      supportUsername: config.supportUsername,
      channelUsername: config.channelUsername,
      depositAccounts: s.depositAccounts,
      welcomeBonusCents: s.welcomeBonusCents,
      minDepositCents: s.minDepositCents,
      minWithdrawCents: s.minWithdrawCents,
      maxWithdrawCents: s.maxWithdrawCents,
      minGamesBeforeWithdraw: s.minGamesBeforeWithdraw,
      withdrawMethods: s.withdrawMethods,
      referralBonusCents: s.referralBonusCents
    });
  }));

  router.get('/rooms', (req, res) => res.json({ rooms: manager.summaries(), now: Date.now() }));

  // Lets anyone check a finished round: the seed matches the published hash and reproduces the calls.
  router.get('/rounds/:id/verify', wrap(async (req, res) => {
    const id = Number(req.params.id);
    const { rows } = await db.query(
      'SELECT id, room_id, status, seed_hash, seed, called, stake_cents, card_count, pot_cents, fee_cents, prize_cents, created_at, ended_at FROM rounds WHERE id = $1',
      [id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Round not found.', code: 'NO_ROUND_FOUND' });
    const round = rows[0];
    const out = {
      roundId: round.id,
      roomId: round.room_id,
      status: round.status,
      seedHash: round.seed_hash,
      seed: round.seed,
      called: round.called,
      potCents: round.pot_cents,
      feeCents: round.fee_cents,
      prizeCents: round.prize_cents
    };
    if (round.seed) {
      const order = fairness.drawOrder(round.seed, round.id);
      out.hashMatches = fairness.commitment(round.seed) === round.seed_hash;
      out.callsMatch = round.called.every((n, i) => n === order[i]);
      out.howToVerify = 'sha256(seed) must equal seedHash. The call order is a Fisher-Yates shuffle of 1..75 driven by HMAC-SHA256(seed, "round:<roundId>:<counter>"), 4 bytes at a time with rejection sampling. See server/game/fairness.js.';
    }
    res.json(out);
  }));

  router.post('/sms/incoming', wrap(async (req, res) => {
    // The header is preferred; ?secret= stays for forwarder apps that can't set headers.
    const secret = String(req.get('x-sms-secret') || req.query.secret || '');
    if (!config.smsWebhookSecret || !sameSecret(secret, config.smsWebhookSecret)) return res.status(401).json({ error: 'bad secret' });
    // Accept the field names used by common SMS-forwarder apps.
    const b = req.body || {};
    const sender = b.from || b.sender || b.phone || b.number || '';
    const body = b.text || b.message || b.body || b.content || b.msg || '';
    if (!body) return res.status(400).json({ error: 'no text' });
    res.json(await deposits.receiveSms({ sender, body }));
  }));

  // The SMS phone checks in here every few minutes (the forwarder app's "Heartbeat URL"). GET works too, so
  // the link can be tried in a browser.
  router.all('/sms/heartbeat', wrap(async (req, res) => {
    const key = smsPhone.heartbeatKey();
    if (!key || !sameSecret(String(req.query.key || ''), key)) return res.status(401).json({ error: 'bad key' });
    await smsPhone.recordHeartbeat();
    res.json({ ok: true });
  }));

  // Ad pictures are loaded by <img> tags, which cannot send the sign-in token. The address carries the
  // ad's version, so phones may keep the picture for good.
  router.get('/ads/:id/image', wrap(async (req, res) => {
    const img = await ads.image(Number(req.params.id));
    if (!img) return res.status(404).json({ error: 'Not found' });
    res.set({ 'Content-Type': img.image_type, 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Disposition': 'inline' });
    res.send(img.image);
  }));

  // ---------- signed-in player ----------
  router.use(wrap(requireUser));

  router.get('/ads', wrap(async (req, res) => {
    const roomId = Number.parseInt(req.query.roomId, 10);
    res.json({ ads: Number.isInteger(roomId) && roomId > 0 ? await ads.activeFor(roomId) : [] });
  }));
  router.post('/ads/views', wrap(async (req, res) => res.json({ counted: await ads.recordViews(req.user.id, req.body && req.body.ids) })));
  router.post('/ads/:id/click', wrap(async (req, res) => res.json({ counted: await ads.recordClick(req.user.id, Number(req.params.id)) })));

  router.get('/me', wrap(async (req, res) => {
    const [stats, referrals, staffRole] = await Promise.all([
      users.stats(req.user.id), users.referralSummary(req.user.id), staff.roleForTelegramId(req.user.telegram_id)
    ]);
    const inviteLink = users.inviteUrl(req.user.ref_code);
    // staffRole only decides whether the mini app shows the dashboard button; the dashboard checks again itself.
    res.json({ user: users.publicUser(req.user), stats, referrals, inviteLink, staffRole });
  }));

  router.patch('/me', wrap(async (req, res) => {
    try {
      const user = await users.updatePreferences(req.user.id, { language: req.body.language, voice: req.body.voice });
      res.json({ user: users.publicUser(user) });
    } catch (error) {
      res.status(400).json({ error: error.message, code: 'BAD_REQUEST' });
    }
  }));

  router.get('/me/bets', wrap(async (req, res) => {
    const { limit, offset, page: p } = page(req);
    const { rows } = await db.query(
      `SELECT b.id, b.round_id, b.card_id, b.amount_cents, b.from_bonus_cents, b.status, b.win_cents, b.created_at,
              r.room_id, r.stake_cents, r.status AS round_status, rm.name AS room_name
         FROM bets b JOIN rounds r ON r.id = b.round_id JOIN rooms rm ON rm.id = r.room_id
        WHERE b.user_id = $1 AND b.status <> 'refunded'
        ORDER BY b.id DESC LIMIT $2 OFFSET $3`,
      [req.user.id, limit, offset]
    );
    res.json({ page: p, bets: rows });
  }));

  router.get('/me/deposits', wrap(async (req, res) => {
    const { rows } = await db.query(
      `SELECT id, method, claimed_cents, amount_cents, txn_id, status, note, created_at, decided_at
         FROM deposits WHERE user_id = $1 ORDER BY id DESC LIMIT 30`, [req.user.id]
    );
    res.json({ deposits: rows });
  }));

  router.get('/me/withdrawals', wrap(async (req, res) => {
    const { rows } = await db.query(
      `SELECT id, amount_cents, method, account, account_name, status, note, created_at, decided_at
         FROM withdrawals WHERE user_id = $1 ORDER BY id DESC LIMIT 30`, [req.user.id]
    );
    res.json({ withdrawals: rows });
  }));

  router.get('/me/referrals', wrap(async (req, res) => {
    const { rows } = await db.query(
      `SELECT u.first_name, u.created_at,
              EXISTS (SELECT 1 FROM deposits d WHERE d.user_id = u.id AND d.status = 'approved') AS deposited
         FROM users u WHERE u.referred_by = $1 ORDER BY u.id DESC LIMIT 50`, [req.user.id]
    );
    res.json({ friends: rows });
  }));

  router.post('/deposits', moneyLimit, wrap(async (req, res) => {
    try {
      const deposit = await deposits.submitDeposit(req.user, {
        amountCents: toCents(req.body.amount), text: req.body.text, method: 'telebirr'
      });
      res.json({ deposit });
    } catch (error) {
      if (error instanceof deposits.DepositError) return res.status(400).json({ error: error.message, code: error.code, params: error.params });
      throw error;
    }
  }));

  router.post('/withdrawals', moneyLimit, wrap(async (req, res) => {
    try {
      const withdrawal = await withdrawals.requestWithdrawal(req.user, {
        amountCents: toCents(req.body.amount),
        method: String(req.body.method || ''),
        account: req.body.account,
        accountName: req.body.accountName
      });
      res.json({ withdrawal });
    } catch (error) {
      if (error instanceof withdrawals.WithdrawalError) return res.status(400).json({ error: error.message, code: error.code, params: error.params });
      throw error;
    }
  }));

  return router;
}

/** Constant-time comparison, so response timing doesn't leak the secret. */
function sameSecret(given, expected) {
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

module.exports = { playerRouter, toCents, wrap };
