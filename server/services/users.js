'use strict';

const crypto = require('crypto');
const db = require('../db');
const wallet = require('../wallet');
const { getSettings } = require('../settings');

const LANGUAGES = ['am', 'en', 'om'];
const VOICES = ['A', 'AF', 'O', 'T', 'TG'];

function newRefCode() {
  // 7 characters, no easily confused letters.
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 7; i++) code += alphabet[crypto.randomInt(alphabet.length)];
  return code;
}

function pickLanguage(code) {
  const value = String(code || '').slice(0, 2).toLowerCase();
  if (value === 'en') return 'en';
  if (value === 'om') return 'om';
  return 'am';
}

/**
 * Creates the user on first contact or refreshes their Telegram profile.
 * `startParam` is an invite / agent code; it only counts for brand-new users.
 */
async function upsertTelegramUser(tgUser, startParam = null) {
  const existing = await db.query('SELECT * FROM users WHERE telegram_id = $1', [tgUser.id]);
  if (existing.rows.length) {
    const { rows } = await db.query(
      `UPDATE users SET first_name = $2, last_name = $3, username = $4, last_seen_at = now()
        WHERE telegram_id = $1 RETURNING *`,
      [tgUser.id, tgUser.first_name || '', tgUser.last_name || '', tgUser.username || null]
    );
    return { user: rows[0], created: false };
  }

  const settings = await getSettings();
  return db.tx(async client => {
    let referredBy = null;
    const code = String(startParam || '').trim().toUpperCase();
    if (/^[A-Z0-9]{4,20}$/.test(code)) {
      const ref = await client.query('SELECT id FROM users WHERE ref_code = $1', [code]);
      if (ref.rows.length) referredBy = ref.rows[0].id;
    }
    let user = null;
    for (let attempt = 0; attempt < 5 && !user; attempt++) {
      const { rows } = await client.query(
        `INSERT INTO users (telegram_id, first_name, last_name, username, language, ref_code, referred_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (ref_code) DO NOTHING
         RETURNING *`,
        [tgUser.id, tgUser.first_name || '', tgUser.last_name || '', tgUser.username || null,
          pickLanguage(tgUser.language_code), newRefCode(), referredBy]
      );
      user = rows[0] || null;
    }
    if (!user) throw new Error('Could not allocate an invite code.');
    if (settings.welcomeBonusCents > 0) {
      await wallet.move(client, {
        userId: user.id, wallet: 'bonus', amountCents: settings.welcomeBonusCents, kind: 'welcome_bonus'
      });
      user.bonus_cents = settings.welcomeBonusCents;
    }
    return { user, created: true };
  });
}

async function getById(id) {
  const { rows } = await db.query('SELECT * FROM users WHERE id = $1', [id]);
  return rows[0] || null;
}

async function getByTelegramId(telegramId) {
  const { rows } = await db.query('SELECT * FROM users WHERE telegram_id = $1', [telegramId]);
  return rows[0] || null;
}

// Ethiopian numbers in any usual form become +2519XXXXXXXX / +2517XXXXXXXX.
// Other countries' numbers (diaspora players) are kept in international form.
// Anything else, such as a local number with a digit too many, gives null.
function normalizePhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  const local = /^[79]\d{8}$/;
  if (digits.startsWith('251') && digits.length === 12) return local.test(digits.slice(3)) ? `+${digits}` : null;
  if (digits.startsWith('0') && digits.length === 10) return local.test(digits.slice(1)) ? `+251${digits.slice(1)}` : null;
  if (digits.length === 9) return local.test(digits) ? `+251${digits}` : null;
  if (!digits.startsWith('0') && !digits.startsWith('251') && digits.length >= 8 && digits.length <= 15) return `+${digits}`;
  return null;
}

async function setPhone(telegramId, phone) {
  const { rows } = await db.query(
    'UPDATE users SET phone = $2 WHERE telegram_id = $1 RETURNING *', [telegramId, normalizePhone(phone)]
  );
  return rows[0] || null;
}

async function updatePreferences(userId, { language, voice }) {
  if (language !== undefined && !LANGUAGES.includes(language)) throw new Error('Unknown language.');
  if (voice !== undefined && !VOICES.includes(voice)) throw new Error('Unknown voice.');
  const { rows } = await db.query(
    `UPDATE users SET language = COALESCE($2, language), voice = COALESCE($3, voice)
      WHERE id = $1 RETURNING *`,
    [userId, language ?? null, voice ?? null]
  );
  return rows[0];
}

async function stats(userId) {
  const { rows } = await db.query(
    `SELECT
       COUNT(DISTINCT round_id) FILTER (WHERE status IN ('won','lost','disqualified')) AS games,
       COUNT(*) FILTER (WHERE status = 'won') AS wins,
       COALESCE(SUM(amount_cents) FILTER (WHERE status IN ('won','lost','disqualified')), 0) AS bet_cents,
       COALESCE(SUM(win_cents), 0) AS won_cents
     FROM bets WHERE user_id = $1`,
    [userId]
  );
  const r = rows[0];
  return { games: Number(r.games), wins: Number(r.wins), betCents: Number(r.bet_cents), wonCents: Number(r.won_cents) };
}

async function referralSummary(userId) {
  const { rows } = await db.query(
    `SELECT
       (SELECT COUNT(*) FROM users WHERE referred_by = $1) AS invited,
       (SELECT COUNT(DISTINCT d.user_id) FROM deposits d JOIN users u ON u.id = d.user_id
          WHERE u.referred_by = $1 AND d.status = 'approved') AS deposited,
       (SELECT COALESCE(SUM(amount_cents), 0) FROM ledger
          WHERE user_id = $1 AND kind IN ('referral_bonus', 'agent_commission')) AS earned_cents`,
    [userId]
  );
  const r = rows[0];
  return { invited: Number(r.invited), deposited: Number(r.deposited), earnedCents: Number(r.earned_cents) };
}

function publicUser(user) {
  return {
    id: user.id,
    telegramId: user.telegram_id,
    firstName: user.first_name,
    lastName: user.last_name,
    username: user.username,
    phone: user.phone,
    language: user.language,
    voice: user.voice,
    refCode: user.ref_code,
    isAgent: user.is_agent,
    agentRatePct: Number(user.agent_rate_pct),
    mainCents: user.main_cents,
    bonusCents: user.bonus_cents,
    banned: user.banned,
    createdAt: user.created_at
  };
}

module.exports = {
  LANGUAGES, VOICES, upsertTelegramUser, getById, getByTelegramId, setPhone, normalizePhone,
  updatePreferences, stats, referralSummary, publicUser, pickLanguage
};
