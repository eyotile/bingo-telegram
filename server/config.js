'use strict';

function int(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n)) throw new Error(`${name} must be a whole number`);
  return n;
}

function list(name) {
  return String(process.env[name] || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
}

const config = {
  env: process.env.NODE_ENV || 'development',
  port: int('PORT', 3000),
  brandName: process.env.BRAND_NAME || 'Home',
  databaseUrl: process.env.DATABASE_URL || 'postgresql://bingo:bingo@localhost:5432/bingo',
  databaseSsl: process.env.DATABASE_SSL === 'true',

  // Telegram
  botToken: process.env.BOT_TOKEN || '',
  botUsername: (process.env.BOT_USERNAME || '').replace(/^@/, ''),
  // Filled in from Telegram when the bot connects: true once a Main Mini App is set up in @BotFather.
  // Invite links then open the game directly (t.me/bot?startapp=CODE) instead of the bot chat.
  // MAIN_MINI_APP=true forces this on, for bots where the setting works but Telegram doesn't report it.
  mainWebApp: process.env.MAIN_MINI_APP === 'true',
  mainWebAppForced: process.env.MAIN_MINI_APP === 'true',
  // Public https URL of this server (mini app + webhook). Empty = long polling, no web app button.
  // Render sets RENDER_EXTERNAL_URL automatically.
  publicUrl: (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, ''),
  webhookSecret: process.env.WEBHOOK_SECRET || '',
  adminTelegramIds: list('ADMIN_TELEGRAM_IDS').map(Number).filter(Number.isFinite),
  supportUsername: (process.env.SUPPORT_USERNAME || '').replace(/^@/, ''),
  channelUsername: (process.env.CHANNEL_USERNAME || '').replace(/^@/, ''),

  // Secrets
  sessionSecret: process.env.SESSION_SECRET || '',
  adminPassword: process.env.ADMIN_PASSWORD || '',
  smsWebhookSecret: process.env.SMS_WEBHOOK_SECRET || '',

  // How old Telegram initData may be before we refuse it.
  initDataMaxAgeSeconds: int('INIT_DATA_MAX_AGE_SECONDS', 24 * 60 * 60),
  sessionTtlSeconds: int('SESSION_TTL_SECONDS', 7 * 24 * 60 * 60),

  // Lets tests and local demos skip Telegram entirely. Never enable in production.
  devAuth: process.env.DEV_AUTH === 'true',
  // Disable the game loop (tests drive rooms manually).
  disableGameLoop: process.env.DISABLE_GAME_LOOP === 'true'
};

function assertProductionConfig() {
  if (config.env !== 'production') return;
  const missing = [];
  if (!config.botToken) missing.push('BOT_TOKEN');
  if (!config.publicUrl) missing.push('PUBLIC_URL');
  if (!config.sessionSecret || config.sessionSecret.length < 32) missing.push('SESSION_SECRET (32+ chars)');
  if (!config.webhookSecret) missing.push('WEBHOOK_SECRET');
  if (missing.length) throw new Error(`Missing production settings: ${missing.join(', ')}`);
  if (config.adminPassword && config.adminPassword.length < 12) {
    throw new Error('ADMIN_PASSWORD must be at least 12 characters, or leave it empty and sign in to the admin page from Telegram');
  }
  if (config.devAuth) throw new Error('DEV_AUTH must not be enabled in production');
}

if (!config.sessionSecret) {
  if (['test', 'development'].includes(config.env) && !config.botToken) {
    // Local development and tests only; production refuses to start without one.
    config.sessionSecret = 'dev-only-session-secret-change-me-0123456789';
  } else {
    // Anything that looks deployed gets a random secret, never a known one. Sessions end on each restart.
    config.sessionSecret = require('crypto').randomBytes(32).toString('hex');
    console.warn('[config] SESSION_SECRET is not set: using a random one for this run.');
  }
}

module.exports = { config, assertProductionConfig };
