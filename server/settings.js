'use strict';

const db = require('./db');

/** Business settings, editable by admins. Stored in the `settings` table, merged over these defaults. */
const DEFAULTS = Object.freeze({
  // Where players send money. Shown on the deposit screen.
  depositAccounts: [
    { method: 'telebirr', label: 'Telebirr', accountName: 'Your name here', accountNumber: '09XXXXXXXX' }
  ],
  minDepositCents: 1000,
  minWithdrawCents: 5000,
  maxWithdrawCents: 1000000,
  // Games a player must have played (rounds with a real bet) before withdrawing.
  minGamesBeforeWithdraw: 3,
  // A player must have at least one approved deposit before withdrawing.
  requireDepositBeforeWithdraw: true,
  withdrawMethods: ['telebirr', 'cbe', 'abyssinia', 'awash'],
  // Paid to the inviter's bonus wallet when an invited friend's first deposit is approved.
  referralBonusCents: 1000,
  // Paid once to a new player's bonus wallet when they share their phone number (once per number).
  welcomeBonusCents: 1000,
  // SMS senders accepted by the SMS webhook. Telebirr sends from 127; letter names are easy to spoof.
  // An empty list accepts nothing.
  smsSenders: ['127'],
  // SMS deposits above this, or above the daily total per player, wait for an admin instead of
  // approving themselves. 0 turns the limit off.
  smsAutoApproveMaxCents: 500000,
  smsAutoApproveDailyCents: 2000000,
  // Regexes (case-insensitive) used to read incoming Telebirr SMS. Change them if Telebirr's wording changes.
  smsAmountPattern: '(?:ETB|Birr|ብር)\\s*([0-9][0-9,]*(?:\\.[0-9]{1,2})?)',
  smsTxnPattern: '(?:transaction (?:number|id)|trans(?:action)?\\.? ?(?:no|id)|ቁጥር(?:ዎ)?)\\s*(?:is|:|ነው)?\\s*([A-Z0-9]{8,14})',
  smsReceivedPattern: '(?:received|ተቀብለዋል|credited)',
  // The payer's phone in the SMS ("from Abebe (2519****5678)" or "from 0911225678"): the group captures its
  // last 4 digits. Masked digits (*) are skipped.
  smsPayerPattern: '(?:from|ከ)\\s*(?:[^()\\n]{0,60}\\()?\\s*[+0-9*\\s]*?([0-9]{4})(?![0-9*])',
  // On: approve automatically only when the SMS's payer number ends like the player's own phone; others wait
  // for an admin (stops someone who learns another player's transaction ID from claiming their money).
  // Off (the owner's choice): payments from any number are approved at once, and the admin alert names the
  // paying number. The transaction ID still works only once, and the automatic limits still apply.
  smsRequirePayerMatch: false,
  // Pending deposits one player may have at a time.
  maxPendingDeposits: 3
});

let cache = null;
let cacheAt = 0;

let loading = null;

/**
 * The current settings (cached for 5 s). Code running inside a transaction must pass its `client`:
 * asking the pool for a second connection while holding one deadlocks once every connection is held.
 */
async function getSettings(client = null) {
  if (cache && Date.now() - cacheAt < 5000) return cache;
  if (client) return load(client);
  // One load at a time: a burst of requests shares it instead of each taking a connection.
  if (!loading) loading = load(db).finally(() => { loading = null; });
  return loading;
}

async function load(runner) {
  const { rows } = await runner.query('SELECT key, value FROM settings');
  const stored = Object.fromEntries(rows.map(r => [r.key, r.value]));
  cache = { ...DEFAULTS, ...stored };
  cacheAt = Date.now();
  return cache;
}

function validate(key, value) {
  if (!Object.hasOwn(DEFAULTS, key)) throw new Error(`Unknown setting ${key}`);
  const def = DEFAULTS[key];
  if (typeof def === 'number' && (!Number.isSafeInteger(value) || value < 0)) throw new Error(`${key} must be a whole number ≥ 0`);
  if (typeof def === 'boolean' && typeof value !== 'boolean') throw new Error(`${key} must be true or false`);
  if (typeof def === 'string') {
    if (typeof value !== 'string') throw new Error(`${key} must be text`);
    if (key.endsWith('Pattern')) new RegExp(value, 'i'); // throws on a bad pattern
  }
  if (Array.isArray(def) && !Array.isArray(value)) throw new Error(`${key} must be a list`);
}

async function updateSettings(changes) {
  for (const [key, value] of Object.entries(changes)) validate(key, value);
  await db.tx(async client => {
    for (const [key, value] of Object.entries(changes)) {
      await client.query(
        'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
        [key, JSON.stringify(value)]
      );
    }
  });
  cache = null;
  return getSettings();
}

function clearCache() { cache = null; cacheAt = 0; }

module.exports = { DEFAULTS, getSettings, updateSettings, clearCache };
