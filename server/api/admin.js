'use strict';

const crypto = require('crypto');
const express = require('express');
const db = require('../db');
const { config } = require('../config');
const session = require('../session');
const { verifyInitData } = require('../telegramAuth');
const wallet = require('../wallet');
const users = require('../services/users');
const deposits = require('../services/deposits');
const smsPhone = require('../services/smsPhone');
const withdrawals = require('../services/withdrawals');
const { getSettings, updateSettings, DEFAULTS } = require('../settings');
const { normalizePatterns } = require('../game/bingo');
const { validateCommissionSettings } = require('../game/commission');
const { toCents, wrap } = require('./player');
const staff = require('../services/staff');
const reports = require('../services/reports');
const ads = require('../services/ads');
const notify = require('../notify');

const ADMIN_TTL = 12 * 60 * 60;

/**
 * Password guessing limits. Wrong passwords are counted per IP address and in total over 15 minutes:
 * 5 from one address, or 30 from everywhere, lock password sign-in until the oldest of them is 15 minutes
 * old. Signing in from Telegram is not affected, so the owner is never locked out.
 */
const GUESS_WINDOW_MS = 15 * 60 * 1000;
const ADMIN_INIT_DATA_MAX_AGE = 60 * 60;
const MAX_GUESSES_PER_IP = 5;
const MAX_GUESSES_TOTAL = 200; // a stranger can't lock the owner out with a few guesses; the password is 12+ characters
const guessLimiter = {
  byIp: new Map(),
  all: [],
  alerted: 0,
  prune(now) {
    this.all = this.all.filter(t => now - t < GUESS_WINDOW_MS);
    if (this.byIp.size > 5000) {
      for (const [ip, list] of this.byIp) if (!list.some(t => now - t < GUESS_WINDOW_MS)) this.byIp.delete(ip);
    }
  },
  /** Milliseconds until this address may try again, or 0. */
  wait(ip, now = Date.now()) {
    this.prune(now);
    const mine = (this.byIp.get(ip) || []).filter(t => now - t < GUESS_WINDOW_MS);
    this.byIp.set(ip, mine);
    if (mine.length >= MAX_GUESSES_PER_IP) return GUESS_WINDOW_MS - (now - mine[mine.length - MAX_GUESSES_PER_IP]);
    if (this.all.length >= MAX_GUESSES_TOTAL) return GUESS_WINDOW_MS - (now - this.all[this.all.length - MAX_GUESSES_TOTAL]);
    return 0;
  },
  fail(ip, now = Date.now()) {
    this.byIp.set(ip, [...(this.byIp.get(ip) || []), now]);
    this.all.push(now);
  },
  succeed(ip) {
    this.byIp.delete(ip);
  },
  reset() {
    this.byIp.clear();
    this.all = [];
    this.alerted = 0;
  }
};

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

async function audit(actor, action, details) {
  await db.query('INSERT INTO audit_log (actor, action, details) VALUES ($1, $2, $3)', [actor, action, JSON.stringify(details || {})]);
}

function adminRouter({ manager, broadcast }) {
  const router = express.Router();
  // Ids in the path must be whole numbers; anything else is a 400, not a database error.
  for (const name of ['id', 'telegramId']) {
    router.param(name, (req, res, next, value) => (/^\d{1,18}$/.test(value) ? next() : res.status(400).json({ error: 'Bad id.' })));
  }

  // Admins sign in either with ADMIN_PASSWORD or by opening the mini app as a Telegram admin.
  router.post('/login', wrap(async (req, res) => {
    const { password, initData } = req.body || {};
    if (initData) {
      let telegramId = null;
      try {
        // Staff sign-in data must be fresh (opened within the hour), so an old copy can't be replayed.
        const { user } = verifyInitData(initData, config.botToken, Math.min(config.initDataMaxAgeSeconds, ADMIN_INIT_DATA_MAX_AGE));
        telegramId = user.id;
        if (await staff.roleForTelegramId(user.id)) {
          return res.json({ token: session.sign({ admin: `tg:${user.id}` }, ADMIN_TTL) });
        }
      } catch { /* fall through */ }
      // Only the signed-in person's own ID goes back, so an owner can check it against ADMIN_TELEGRAM_IDS.
      return res.status(403).json({
        error: telegramId
          ? `Your Telegram account (ID ${telegramId}) is not an owner or staff member. Owners are set in ADMIN_TELEGRAM_IDS.`
          : 'Telegram sign-in failed. Close the app and open it again.'
      });
    }
    const ip = req.ip || 'unknown';
    const waitMs = guessLimiter.wait(ip);
    if (waitMs > 0) {
      const minutes = Math.ceil(waitMs / 60000);
      return res.status(429).json({
        error: `Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}, or open the admin page from Telegram.`,
        code: 'LOCKED'
      });
    }
    if (!config.adminPassword || !password || !safeEqual(password, config.adminPassword)) {
      guessLimiter.fail(ip);
      await new Promise(r => setTimeout(r, 800)); // slow down guessing
      if (guessLimiter.wait(ip) > 0 && Date.now() - guessLimiter.alerted > GUESS_WINDOW_MS) {
        guessLimiter.alerted = Date.now();
        notify.toOwners(`⚠️ Admin password sign-in is locked for 15 minutes after repeated wrong passwords (last from ${ip}). If this wasn't you, change ADMIN_PASSWORD.`);
      }
      await audit('password', 'login.failed', { ip });
      return res.status(401).json({ error: 'Wrong password.' });
    }
    guessLimiter.succeed(ip);
    await audit('password', 'login.password', { ip });
    notify.toOwners(`🔐 Someone signed in to the admin page with the password (from ${ip}). If this wasn't you or your staff, change ADMIN_PASSWORD now.`);
    res.json({ token: session.sign({ admin: 'password', pw: passwordTag() }, ADMIN_TTL) });
  }));

  // The role is looked up on every request, so removing or demoting a staff member takes effect at once.
  router.use(wrap(async (req, res, next) => {
    const payload = session.verify(session.bearer(req));
    if (!payload || !payload.admin) return res.status(401).json({ error: 'Admin sign-in required.' });
    // A password sign-in ends when ADMIN_PASSWORD changes.
    if (payload.admin === 'password' && payload.pw !== passwordTag()) return res.status(401).json({ error: 'Admin sign-in required.' });
    const role = await staff.roleForActor(payload.admin);
    if (!role) return res.status(401).json({ error: 'Your admin access was removed.' });
    req.admin = payload.admin;
    req.role = role;
    next();
  }));
  const need = permission => (req, res, next) => (staff.can(req.role, permission)
    ? next()
    : res.status(403).json({ error: 'Your role does not allow this.', code: 'FORBIDDEN' }));

  router.get('/me', wrap(async (req, res) => {
    let name = req.admin === 'password' ? 'Owner (password)' : req.admin;
    const match = /^tg:(\d+)$/.exec(req.admin);
    if (match) {
      const { rows } = await db.query(
        `SELECT COALESCE(s.name, u.first_name) AS name FROM (SELECT $1::bigint AS id) x
           LEFT JOIN staff s ON s.telegram_id = x.id LEFT JOIN users u ON u.telegram_id = x.id`, [Number(match[1])]);
      if (rows[0] && rows[0].name) name = rows[0].name;
    }
    res.json({ actor: req.admin, name, role: req.role, permissions: staff.ROLES[req.role] });
  }));

  // Validation messages are explained to the admin; database and system errors are logged, not shown.
  const internal = error => !error || Boolean(error.severity || error.routine || error.syscall || error.errno);
  const fail = (res, error) => {
    if (!internal(error)) return res.status(400).json({ error: error.message, code: error.code });
    console.error('[admin]', error && (error.stack || error));
    return res.status(500).json({ error: 'Something went wrong. Try again.' });
  };

  router.get('/stats', need('dashboard'), wrap(async (req, res) => {
    const day = `date_trunc('day', now() AT TIME ZONE 'Africa/Addis_Ababa') AT TIME ZONE 'Africa/Addis_Ababa'`;
    const { rows: [s] } = await db.query(`
      SELECT
        (SELECT COUNT(*) FROM users) AS users,
        (SELECT COUNT(*) FROM users WHERE created_at >= ${day}) AS users_today,
        (SELECT COALESCE(SUM(fee_cents),0) FROM rounds WHERE status = 'finished' AND ended_at >= ${day}) AS fees_today,
        (SELECT COALESCE(SUM(fee_cents),0) FROM rounds WHERE status = 'finished') AS fees_total,
        (SELECT COUNT(*) FROM rounds WHERE status = 'finished' AND ended_at >= ${day}) AS games_today,
        (SELECT COALESCE(SUM(pot_cents),0) FROM rounds WHERE status = 'finished' AND ended_at >= ${day}) AS bets_today,
        (SELECT COALESCE(SUM(amount_cents),0) FROM deposits WHERE status = 'approved' AND decided_at >= ${day}) AS deposits_today,
        (SELECT COALESCE(SUM(amount_cents),0) FROM withdrawals WHERE status = 'paid' AND decided_at >= ${day}) AS withdrawals_today,
        (SELECT COUNT(*) FROM deposits WHERE status = 'pending') AS deposits_pending,
        (SELECT COUNT(*) FROM withdrawals WHERE status = 'pending') AS withdrawals_pending,
        (SELECT COALESCE(SUM(main_cents),0) FROM users) AS player_main_total,
        (SELECT COALESCE(SUM(bonus_cents),0) FROM users) AS player_bonus_total,
        (SELECT COALESCE(SUM(amount_cents),0) FROM ledger WHERE kind = 'agent_commission' AND created_at >= ${day}) AS agent_commission_today
    `);
    const out = Object.fromEntries(Object.entries(s).map(([k, v]) => [k, Number(v)]));
    if (!staff.can(req.role, 'reports')) {
      // Staff see the work queue and activity, not the house's money.
      for (const key of ['fees_today', 'fees_total', 'player_main_total', 'player_bonus_total', 'agent_commission_today']) delete out[key];
    }
    // Whoever handles payments sees whether the SMS phone is working (deposits wait for a person when it isn't).
    const phone = staff.can(req.role, 'payments') ? await smsPhone.status() : null;
    res.json({ stats: out, rooms: manager.summaries(), smsPhone: phone });
  }));

  // ----- deposits -----
  router.get('/deposits', need('payments'), wrap(async (req, res) => {
    const status = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : 'pending';
    const { rows } = await db.query(
      `SELECT d.*, u.first_name, u.username, u.phone, u.telegram_id,
              (SELECT s.amount_cents FROM incoming_sms s
                WHERE s.txn_id = d.txn_id AND s.matched_deposit_id IS NULL) AS sms_cents
         FROM deposits d JOIN users u ON u.id = d.user_id
        WHERE d.status = $1 ORDER BY d.id DESC LIMIT 100`, [status]
    );
    res.json({ deposits: rows });
  }));
  router.post('/deposits/:id/approve', need('payments'), wrap(async (req, res) => {
    try {
      const amountCents = req.body.amount !== undefined && req.body.amount !== '' ? toCents(req.body.amount) : undefined;
      const deposit = await deposits.approveDeposit(Number(req.params.id), { amountCents, reviewer: req.admin, role: req.role });
      await audit(req.admin, 'deposit.approve', { id: deposit.id, amountCents: deposit.amount_cents });
      res.json({ deposit });
    } catch (error) { fail(res, error); }
  }));
  router.post('/deposits/:id/reject', need('payments'), wrap(async (req, res) => {
    try {
      const deposit = await deposits.rejectDeposit(Number(req.params.id), { reviewer: req.admin, note: req.body.note });
      await audit(req.admin, 'deposit.reject', { id: deposit.id });
      res.json({ deposit });
    } catch (error) { fail(res, error); }
  }));
  router.post('/users/:id/deposit', need('payments.manual'), wrap(async (req, res) => {
    try {
      const deposit = await deposits.manualDeposit(Number(req.params.id), {
        amountCents: toCents(req.body.amount), note: req.body.note, reviewer: req.admin, role: req.role
      });
      await audit(req.admin, 'deposit.manual', { userId: Number(req.params.id), amountCents: deposit.amount_cents });
      res.json({ deposit });
    } catch (error) { fail(res, error); }
  }));

  router.get('/sms', need('payments'), wrap(async (req, res) => {
    const { rows } = await db.query('SELECT * FROM incoming_sms ORDER BY id DESC LIMIT 100');
    res.json({ sms: rows });
  }));

  // ----- withdrawals -----
  router.get('/withdrawals', need('payments'), wrap(async (req, res) => {
    const status = ['pending', 'paid', 'rejected'].includes(req.query.status) ? req.query.status : 'pending';
    const { rows } = await db.query(
      `SELECT w.*, u.first_name, u.username, u.phone, u.telegram_id
         FROM withdrawals w JOIN users u ON u.id = w.user_id
        WHERE w.status = $1 ORDER BY w.id DESC LIMIT 100`, [status]
    );
    res.json({ withdrawals: rows });
  }));
  router.post('/withdrawals/:id/paid', need('payments'), wrap(async (req, res) => {
    try {
      const w = await withdrawals.markPaid(Number(req.params.id), { reviewer: req.admin, note: req.body.note });
      await audit(req.admin, 'withdrawal.paid', { id: w.id });
      res.json({ withdrawal: w });
    } catch (error) { fail(res, error); }
  }));
  router.post('/withdrawals/:id/reject', need('payments'), wrap(async (req, res) => {
    try {
      const w = await withdrawals.rejectWithdrawal(Number(req.params.id), { reviewer: req.admin, note: req.body.note });
      await audit(req.admin, 'withdrawal.reject', { id: w.id });
      res.json({ withdrawal: w });
    } catch (error) { fail(res, error); }
  }));

  // ----- users -----
  router.get('/users', need('users.view'), wrap(async (req, res) => {
    const q = String(req.query.q || '').trim();
    const params = [];
    let where = '';
    if (q) {
      const digits = q.replace(/\D/g, '');
      // Phones are stored as +2519XXXXXXXX; match what admins type (09…, 9…, +2519…) on the last 9 digits.
      const phoneDigits = digits.length >= 9 ? digits.slice(-9) : digits;
      params.push(`%${q.replace(/^@/, '')}%`, phoneDigits || '-', digits || '-', q.toUpperCase());
      where = `WHERE u.first_name ILIKE $1 OR u.username ILIKE $1 OR u.phone LIKE '%' || $2 || '%'
               OR u.telegram_id::text = $3 OR u.ref_code = $4`;
    }
    const { rows } = await db.query(
      `SELECT u.*, (SELECT COUNT(*) FROM users r WHERE r.referred_by = u.id) AS invited
         FROM users u ${where} ORDER BY u.id DESC LIMIT 50`, params
    );
    res.json({ users: rows.map(u => ({ ...users.publicUser(u), invited: Number(u.invited) })) });
  }));
  router.get('/users/:id', need('users.view'), wrap(async (req, res) => {
    const user = await users.getById(Number(req.params.id));
    if (!user) return res.status(404).json({ error: 'Not found' });
    const [stats, ledger] = await Promise.all([
      users.stats(user.id),
      db.query('SELECT * FROM ledger WHERE user_id = $1 ORDER BY id DESC LIMIT 50', [user.id])
    ]);
    res.json({ user: users.publicUser(user), stats, ledger: ledger.rows });
  }));
  router.post('/users/:id/adjust', need('users.adjust'), wrap(async (req, res) => {
    const amount = Number(req.body.amount);
    const walletName = req.body.wallet === 'bonus' ? 'bonus' : 'main';
    if (!Number.isFinite(amount) || amount === 0) return res.status(400).json({ error: 'Enter a non-zero amount.' });
    const note = String(req.body.note || '').trim();
    if (!note) return res.status(400).json({ error: 'Write a reason.' });
    try {
      const balance = await db.tx(client => wallet.move(client, {
        userId: Number(req.params.id), wallet: walletName, amountCents: Math.round(amount * 100),
        kind: 'admin_adjust', note: `${req.admin}: ${note}`
      }));
      await audit(req.admin, 'user.adjust', { userId: Number(req.params.id), wallet: walletName, amount, note });
      res.json({ balance });
    } catch (error) { fail(res, error); }
  }));
  router.post('/users/:id/flags', need('users.flags'), wrap(async (req, res) => {
    const { banned, isAgent, agentRatePct } = req.body;
    if ((isAgent !== undefined || agentRatePct !== undefined) && !staff.can(req.role, 'agents')) {
      return res.status(403).json({ error: 'Only the owner can change agents.', code: 'FORBIDDEN' });
    }
    const rate = agentRatePct === undefined ? null : Number(agentRatePct);
    if (rate !== null && (!Number.isFinite(rate) || rate < 0 || rate > 100)) return res.status(400).json({ error: 'Rate must be 0–100.' });
    const { rows } = await db.query(
      `UPDATE users SET banned = COALESCE($2, banned), is_agent = COALESCE($3, is_agent),
              agent_rate_pct = COALESCE($4, agent_rate_pct) WHERE id = $1 RETURNING *`,
      [Number(req.params.id), typeof banned === 'boolean' ? banned : null, typeof isAgent === 'boolean' ? isAgent : null, rate]
    );
    if (!rows.length) return res.status(404).json({ error: 'Not found' });
    await audit(req.admin, 'user.flags', { userId: rows[0].id, banned, isAgent, agentRatePct });
    res.json({ user: users.publicUser(rows[0]) });
  }));

  // ----- rooms & rounds -----
  router.get('/rooms', need('rooms'), wrap(async (req, res) => {
    const { rows } = await db.query('SELECT * FROM rooms ORDER BY sort_order, id');
    res.json({ rooms: rows, live: manager.summaries() });
  }));
  router.post('/rooms', need('rooms'), wrap(async (req, res) => {
    try {
      const room = await saveRoom(null, req.body);
      manager.ensureEngine(room.id, true);
      await audit(req.admin, 'room.create', room);
      res.json({ room });
    } catch (error) { fail(res, error); }
  }));
  router.patch('/rooms/:id', need('rooms'), wrap(async (req, res) => {
    try {
      const room = await saveRoom(Number(req.params.id), req.body);
      await audit(req.admin, 'room.update', room);
      res.json({ room, note: 'Changes apply from the next round.' });
    } catch (error) { fail(res, error); }
  }));
  // ----- ads (shown to players while they pick cartelas and wait for a round) -----
  router.get('/ads', need('ads'), wrap(async (req, res) => res.json({ ads: await ads.list() })));
  router.post('/ads', need('ads'), wrap(async (req, res) => {
    try {
      const ad = await ads.save(null, req.body);
      await audit(req.admin, 'ad.create', { id: ad.id, title: ad.title });
      res.json({ ad });
    } catch (error) { fail(res, error); }
  }));
  router.patch('/ads/:id', need('ads'), wrap(async (req, res) => {
    try {
      const ad = await ads.save(Number(req.params.id), req.body);
      if (!ad) return res.status(404).json({ error: 'Not found' });
      await audit(req.admin, 'ad.update', { id: ad.id, title: ad.title, active: ad.active });
      res.json({ ad });
    } catch (error) { fail(res, error); }
  }));
  // The picture comes as the raw request body (Content-Type: image/...), not JSON.
  router.put('/ads/:id/image', need('ads'), express.raw({ type: 'image/*', limit: ads.MAX_IMAGE_BYTES + 1024 }), wrap(async (req, res) => {
    try {
      const ad = await ads.setImage(Number(req.params.id), req.body);
      if (!ad) return res.status(404).json({ error: 'Not found' });
      await audit(req.admin, 'ad.image', { id: ad.id, bytes: req.body.length });
      res.json({ ad });
    } catch (error) { fail(res, error); }
  }));
  router.delete('/ads/:id', need('ads'), wrap(async (req, res) => {
    if (!(await ads.remove(Number(req.params.id)))) return res.status(404).json({ error: 'Not found' });
    await audit(req.admin, 'ad.delete', { id: Number(req.params.id) });
    res.json({ ok: true });
  }));

  router.get('/rounds', need('rounds'), wrap(async (req, res) => {
    const params = [];
    let where = '';
    if (req.query.roomId) { params.push(Number(req.query.roomId)); where = 'WHERE room_id = $1'; }
    const { rows } = await db.query(
      `SELECT id, room_id, status, card_count, player_count, pot_cents, fee_percent, fee_cents, prize_cents,
              array_length(called, 1) AS calls, cancel_reason, seed_hash, seed, created_at, ended_at
         FROM rounds ${where} ORDER BY id DESC LIMIT 100`, params
    );
    res.json({ rounds: rows });
  }));
  router.get('/rounds/:id', need('rounds'), wrap(async (req, res) => {
    const { rows } = await db.query('SELECT * FROM rounds WHERE id = $1', [Number(req.params.id)]);
    if (!rows.length) return res.status(404).json({ error: 'Not found' });
    const bets = await db.query(
      `SELECT b.*, u.first_name, u.username FROM bets b JOIN users u ON u.id = b.user_id
        WHERE b.round_id = $1 ORDER BY b.card_id`, [rows[0].id]
    );
    res.json({ round: rows[0], bets: bets.rows });
  }));

  // ----- settings -----
  router.get('/settings', need('settings'), wrap(async (req, res) => res.json({
    settings: await getSettings(), defaults: DEFAULTS, heartbeatUrl: smsPhone.heartbeatUrl()
  })));
  router.patch('/settings', need('settings'), wrap(async (req, res) => {
    try {
      const settings = await updateSettings(req.body || {});
      await audit(req.admin, 'settings.update', req.body);
      res.json({ settings });
    } catch (error) { fail(res, error); }
  }));

  // ----- broadcast -----
  router.post('/broadcast', need('broadcast'), wrap(async (req, res) => {
    const text = String(req.body.text || '').trim();
    if (!text) return res.status(400).json({ error: 'Write a message.' });
    if (!broadcast) return res.status(400).json({ error: 'The bot is not configured.' });
    const result = await broadcast(text);
    await audit(req.admin, 'broadcast', { text, ...result });
    res.json(result);
  }));

  // ----- action log -----
  router.get('/audit', need('audit'), wrap(async (req, res) => {
    const params = [];
    const where = [];
    if (req.query.actor) { params.push(String(req.query.actor)); where.push(`a.actor = $${params.length}`); }
    if (req.query.action) { params.push(`${String(req.query.action)}%`); where.push(`a.action LIKE $${params.length}`); }
    if (req.query.before) { params.push(Number(req.query.before)); where.push(`a.id < $${params.length}`); }
    const { rows } = await db.query(
      `SELECT a.*, COALESCE(s.name, u.first_name, CASE WHEN a.actor = 'password' THEN 'Owner (password)' END) AS actor_name
         FROM audit_log a
         LEFT JOIN staff s ON a.actor = 'tg:' || s.telegram_id
         LEFT JOIN users u ON a.actor = 'tg:' || u.telegram_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY a.id DESC LIMIT 100`, params
    );
    const { rows: actors } = await db.query('SELECT DISTINCT actor FROM audit_log ORDER BY actor');
    res.json({ entries: rows, actors: actors.map(r => r.actor) });
  }));

  // ----- owner: reports, money check, agents, live, staff -----
  router.get('/reports', need('reports'), wrap(async (req, res) => {
    try { res.json(await reports.periodReport(req.query)); } catch (error) { fail(res, error); }
  }));
  router.get('/money-check', need('reports'), wrap(async (req, res) => res.json(await reports.moneyCheck())));
  router.get('/agents', need('agents'), wrap(async (req, res) => {
    try { res.json(await reports.agentReport(req.query)); } catch (error) { fail(res, error); }
  }));

  router.get('/live', need('live'), wrap(async (req, res) => {
    const rooms = [...manager.engines.values()].map(engine => engine.adminLive()).filter(r => r.name);
    const ids = [...new Set(rooms.flatMap(r => r.cards.map(c => c.userId)))];
    const { rows } = ids.length
      ? await db.query('SELECT id, first_name, username, phone FROM users WHERE id = ANY($1::bigint[])', [ids])
      : { rows: [] };
    const people = new Map(rows.map(u => [Number(u.id), u]));
    for (const room of rooms) {
      for (const card of room.cards) {
        const u = people.get(Number(card.userId)) || {};
        card.player = { id: card.userId, firstName: u.first_name || '', username: u.username || null, phone: u.phone || null };
      }
    }
    res.json({ rooms, now: Date.now() });
  }));

  router.get('/staff', need('staff'), wrap(async (req, res) => {
    res.json({ staff: await staff.list(), owners: config.adminTelegramIds, roles: staff.ROLES });
  }));
  router.post('/staff', need('staff'), wrap(async (req, res) => {
    try {
      const member = await staff.add(req.body || {}, req.admin);
      await audit(req.admin, 'staff.add', { telegramId: member.telegram_id, name: member.name, role: member.role });
      res.json({ member });
    } catch (error) { fail(res, error); }
  }));
  router.patch('/staff/:telegramId', need('staff'), wrap(async (req, res) => {
    try {
      const member = await staff.update(req.params.telegramId, req.body || {});
      await audit(req.admin, 'staff.update', { telegramId: member.telegram_id, ...req.body });
      res.json({ member });
    } catch (error) { fail(res, error); }
  }));

  return router;
}

const ROOM_FIELDS = {
  name: v => { const s = String(v || '').trim(); if (!s || s.length > 40) throw new Error('Name is required (max 40).'); return s; },
  stake_cents: v => { const c = toCents(v); if (!Number.isSafeInteger(c)) throw new Error('Stake must be a positive amount.'); return c; },
  // Every room is played by hand (tick and press BINGO); the old automatic "easy" mode is gone.
  mode: v => { if (v !== 'strict') throw new Error('Every room is played by hand: mode must be strict.'); return v; },
  patterns: v => JSON.stringify(normalizePatterns(v)),
  selection_seconds: v => intRange(v, 10, 300, 'Selection time'),
  call_interval_ms: v => intRange(v, 1500, 15000, 'Call interval'),
  declaration_ms: v => intRange(v, 1000, 10000, 'Claim window'),
  break_seconds: v => intRange(v, 3, 120, 'Break'),
  min_players: v => intRange(v, 1, 1000, 'Minimum players'),
  max_cards_per_user: v => intRange(v, 1, 10, 'Max cartelas per player'),
  auto_required_from: v => intRange(v, 1, 11, 'Auto-BINGO required from'),
  commission: v => JSON.stringify(validateCommissionSettings(v)),
  enabled: v => Boolean(v),
  sort_order: v => intRange(v, 0, 1000, 'Order')
};

function intRange(value, min, max, label) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${label} must be a whole number from ${min} to ${max}.`);
  return n;
}

async function saveRoom(id, body) {
  // The stake arrives in birr from the admin form; everything else uses column names.
  const input = { ...body };
  if (input.stake !== undefined) input.stake_cents = input.stake;
  delete input.stake;
  const values = {};
  for (const [key, check] of Object.entries(ROOM_FIELDS)) {
    if (input[key] !== undefined) values[key] = check(input[key]);
  }
  if (id === null) {
    for (const required of ['name', 'stake_cents']) if (values[required] === undefined) throw new Error(`${required} is required.`);
    const keys = Object.keys(values);
    const { rows } = await db.query(
      `INSERT INTO rooms (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`,
      keys.map(k => values[k])
    );
    return rows[0];
  }
  const keys = Object.keys(values);
  if (!keys.length) throw new Error('Nothing to change.');
  const { rows } = await db.query(
    `UPDATE rooms SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`,
    [id, ...keys.map(k => values[k])]
  );
  if (!rows.length) throw new Error('Room not found.');
  return rows[0];
}

/** A short tag of the current admin password (not reversible), stored in password sign-in tokens. */
function passwordTag() {
  return require('crypto').createHmac('sha256', config.sessionSecret).update(`pw:${config.adminPassword}`).digest('hex').slice(0, 16);
}

module.exports = { adminRouter, guessLimiter };
