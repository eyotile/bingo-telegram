'use strict';

const fs = require('fs');
const { EventEmitter } = require('events');
const path = require('path');
const { Pool, types } = require('pg');
const { config } = require('./config');

// BIGINT (int8) as JS number. All money is stored in santim (1/100 birr) and stays far below 2^53.
types.setTypeParser(20, value => Number(value));

let pool = null;

// Emits 'balances' with the user ids whose wallets a transaction changed, right after it commits.
const balanceEvents = new EventEmitter();
balanceEvents.setMaxListeners(50);

/** Connection settings, also used for the game loop's own lock connection. */
function clientConfig() {
  return {
    connectionString: config.databaseUrl,
    ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined,
    connectionTimeoutMillis: 5000,
    keepAlive: true
  };
}

function getPool() {
  if (!pool) {
    // 20 connections (DB_POOL_MAX): purchases now run in parallel, and Render Postgres allows ~100.
    pool = new Pool({ ...clientConfig(), max: Number(process.env.DB_POOL_MAX) || 20 });
    // An idle connection dropped by the server (database restart, network blip) must not crash the
    // process: pg emits 'error' on the pool, and an unhandled 'error' event kills Node.
    pool.on('error', error => console.error('[db] connection lost:', error.message));
  }
  return pool;
}

function query(text, params) {
  return getPool().query(text, params);
}

/** Runs fn(client) inside a transaction. Rolls back on any thrown error. */
async function tx(fn) {
  const client = await getPool().connect();
  const changed = new Set();
  client.changedUsers = changed;          // wallet.move records every user whose balance it touches
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    if (changed.size) balanceEvents.emit('balances', [...changed]);
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* connection already broken */ }
    throw error;
  } finally {
    client.changedUsers = null;
    client.release();
  }
}

async function migrate() {
  const dir = path.join(__dirname, 'migrations');
  await query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  const done = new Set((await query('SELECT name FROM schema_migrations')).rows.map(r => r.name));
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    await tx(async client => {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
    });
  }
}

async function close() {
  if (pool) {
    const p = pool;
    pool = null;
    await p.end();
  }
}

module.exports = { getPool, clientConfig, query, tx, migrate, close, balanceEvents };
