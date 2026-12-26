'use strict';

const db = require('../db');
const { config } = require('../config');

/**
 * What each role may do. Owners (ADMIN_TELEGRAM_IDS and the ADMIN_PASSWORD login) may do everything.
 * Money that comes from nowhere (balance adjustments), settings, reports, staff and the action log
 * are owner-only.
 */
const PERMISSIONS = [
  'dashboard', 'payments', 'payments.manual', 'users.view', 'users.flags', 'users.adjust',
  'rooms', 'rounds', 'live', 'broadcast', 'ads', 'settings', 'reports', 'agents', 'staff', 'audit'
];
const ROLES = {
  owner: PERMISSIONS,
  manager: ['dashboard', 'payments', 'payments.manual', 'users.view', 'users.flags', 'rooms', 'rounds', 'live', 'broadcast', 'ads'],
  // Cashiers handle the money queue (deposits and withdrawals) and post ads; nothing else.
  cashier: ['dashboard', 'payments', 'users.view', 'ads']
};
const STAFF_ROLES = ['manager', 'cashier'];

function can(role, permission) {
  return Boolean(ROLES[role] && ROLES[role].includes(permission));
}

/** The role of a Telegram user right now: 'owner', a staff role, or null. */
async function roleForTelegramId(telegramId) {
  const id = Number(telegramId);
  if (config.adminTelegramIds.includes(id)) return 'owner';
  const { rows } = await db.query('SELECT role FROM staff WHERE telegram_id = $1 AND active', [id]);
  return rows.length ? rows[0].role : null;
}

/** The current role behind an admin session actor ('password' or 'tg:<id>'). */
async function roleForActor(actor) {
  if (actor === 'password') return config.adminPassword ? 'owner' : null;
  const match = /^tg:(\d+)$/.exec(String(actor || ''));
  return match ? roleForTelegramId(match[1]) : null;
}

/** Telegram ids that should get payment alerts (with approve/reject buttons). */
async function paymentRecipients() {
  const { rows } = await db.query(`SELECT telegram_id FROM staff WHERE active AND role = ANY($1::text[])`,
    [STAFF_ROLES.filter(r => can(r, 'payments'))]);
  return [...new Set([...config.adminTelegramIds, ...rows.map(r => Number(r.telegram_id))])];
}

async function list() {
  const { rows } = await db.query(
    `SELECT s.*, u.first_name, u.username, u.id AS user_id
       FROM staff s LEFT JOIN users u ON u.telegram_id = s.telegram_id
      ORDER BY s.active DESC, s.created_at`
  );
  return rows;
}

function cleanName(name) {
  const s = String(name || '').trim();
  if (!s || s.length > 60) throw new Error('Name is required (max 60).');
  return s;
}

async function add({ telegramId, name, role }, actor) {
  const id = Number(telegramId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Enter the Telegram ID (a number).');
  if (!STAFF_ROLES.includes(role)) throw new Error('Role must be manager or cashier.');
  if (config.adminTelegramIds.includes(id)) throw new Error('This Telegram ID is already an owner.');
  const { rows } = await db.query(
    `INSERT INTO staff (telegram_id, name, role, added_by) VALUES ($1, $2, $3, $4)
     ON CONFLICT (telegram_id) DO UPDATE SET name = EXCLUDED.name, role = EXCLUDED.role, active = true, updated_at = now()
     RETURNING *`,
    [id, cleanName(name), role, actor]
  );
  return rows[0];
}

async function update(telegramId, { name, role, active }) {
  if (role !== undefined && !STAFF_ROLES.includes(role)) throw new Error('Role must be manager or cashier.');
  const { rows } = await db.query(
    `UPDATE staff SET name = COALESCE($2, name), role = COALESCE($3, role), active = COALESCE($4, active), updated_at = now()
      WHERE telegram_id = $1 RETURNING *`,
    [Number(telegramId), name === undefined ? null : cleanName(name), role ?? null, typeof active === 'boolean' ? active : null]
  );
  if (!rows.length) throw new Error('Staff member not found.');
  return rows[0];
}

module.exports = { PERMISSIONS, ROLES, STAFF_ROLES, can, roleForTelegramId, roleForActor, paymentRecipients, list, add, update };
