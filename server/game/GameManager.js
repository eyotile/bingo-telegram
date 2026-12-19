'use strict';

const { Client } = require('pg');
const db = require('../db');
const { RoomEngine, refundRound } = require('./RoomEngine');

// Any constant works, as long as every instance of this app uses the same one.
const GAME_LOCK_KEY = 72440031;

/**
 * Runs every room. Only one server process may run the game at a time: during a deploy Render runs the
 * old and the new instance side by side, and two game loops on one database would refund and pay the
 * same round. The process that holds a Postgres advisory lock runs the rooms; any other waits for it.
 * The lock lives on its own connection, so it is released the moment that process exits or loses the
 * database, and the rooms pause until it is taken again.
 */
class GameManager {
  constructor({ emitter, log = console, engineOptions = {}, lockRetryMs = 3000 }) {
    this.emitter = emitter;
    this.log = log;
    this.engineOptions = engineOptions;
    this.lockRetryMs = lockRetryMs;
    this.engines = new Map();
    this.lockClient = null;
    this.retryTimer = null;
    this.running = false;      // true while this process holds the lock and runs the rooms
    this.stopped = false;
    this.autoStart = true;
  }

  /** Rounds left open by a crash, restart or lost database can't be resumed; give everyone their stake back. */
  async recoverInterruptedRounds() {
    const { rows } = await db.query(`SELECT id FROM rounds WHERE status IN ('selecting', 'playing')`);
    for (const { id } of rows) {
      const users = await refundRound(id, 'server_restart');
      this.log.warn(`[game] refunded interrupted round ${id} (${users.length} bets)`);
    }
    return rows.length;
  }

  /**
   * Starts the rooms if this process gets the game lock; otherwise keeps trying in the background.
   * Never waits for another instance, so the server can start listening (and pass its health check).
   */
  async start({ autoStart = true } = {}) {
    this.autoStart = autoStart;
    this.stopped = false;
    let got = false;
    try {
      got = await this.acquireLock();
    } catch (error) {
      this.log.error(`[game] could not take the game lock: ${error.message}`);
    }
    if (got) await this.takeOver();
    else {
      if (!this.lockClient) this.log.warn('[game] another instance is running the game; waiting for it to stop');
      this.retryLock();
    }
    return this.running;
  }

  async acquireLock() {
    const client = new Client(db.clientConfig());
    client.on('error', error => {
      this.log.error(`[game] lock connection error: ${error.message}`);
      this.lostLock(client);
    });
    await client.connect();
    let ok = false;
    try {
      ({ rows: [{ ok }] } = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [GAME_LOCK_KEY]));
    } catch (error) {
      await client.end().catch(() => {});
      throw error;
    }
    if (!ok) {
      await client.end().catch(() => {});
      return false;
    }
    client.on('end', () => this.lostLock(client));
    this.lockClient = client;
    return true;
  }

  retryLock() {
    if (this.retryTimer || this.stopped) return;
    this.retryTimer = setTimeout(async () => {
      this.retryTimer = null;
      if (this.stopped || this.lockClient) return;
      let got = false;
      try { got = await this.acquireLock(); } catch { /* database still down */ }
      if (got) await this.takeOver();
      else this.retryLock();
    }, this.lockRetryMs);
    if (this.retryTimer.unref) this.retryTimer.unref();
  }

  /** Called with the lock held: refund what the previous runner left open, then (re)start every room. */
  async takeOver() {
    try {
      await this.recoverInterruptedRounds();
      const { rows } = await db.query('SELECT id FROM rooms ORDER BY sort_order, id');
      this.running = true;
      this.log.log('[game] running the rooms');
      for (const { id } of rows) this.ensureEngine(id);
      for (const engine of this.engines.values()) {
        if (!engine.stopped) continue;
        // This engine was paused when the lock was lost; its round was just refunded above.
        engine.announceInterrupted();
        engine.round = null;
        if (this.autoStart) engine.start().catch(error => engine.fail(error));
        else engine.stopped = false;
      }
    } catch (error) {
      this.log.error(`[game] could not start the rooms: ${error.message}`);
      this.running = false;
      const client = this.lockClient;
      this.lockClient = null;
      if (client) await client.end().catch(() => {});
      this.retryLock();
    }
  }

  /** The lock connection closed: another instance may take over, so stop touching rounds at once. */
  lostLock(client) {
    if (this.lockClient !== client) return;
    this.lockClient = null;
    this.running = false;
    for (const engine of this.engines.values()) engine.stop();
    if (this.stopped) return;
    this.log.error('[game] lost the game lock (database connection closed); rooms paused until it is back');
    this.retryLock();
  }

  ensureEngine(roomId, autoStart = this.autoStart) {
    let engine = this.engines.get(roomId);
    if (!engine) {
      engine = new RoomEngine(roomId, { emitter: this.emitter, log: this.log, ...this.engineOptions });
      this.engines.set(roomId, engine);
      if (!this.running) engine.stopped = true;           // started by takeOver once the lock is ours
      else if (autoStart) engine.start().catch(error => engine.fail(error));
    }
    return engine;
  }

  get(roomId) {
    return this.engines.get(Number(roomId)) || null;
  }

  summaries() {
    return [...this.engines.values()].map(engine => engine.summary()).filter(s => s.name);
  }

  /** Graceful shutdown: refund and announce the rounds in progress, then release the lock. */
  async shutdown(timeoutMs = 8000) {
    if (this.running) {
      const cancels = [...this.engines.values()].map(engine => engine
        .run(() => engine.cancelRound('server_restart'))
        .catch(error => this.log.error(`[room ${engine.roomId}] shutdown refund failed: ${error.message}`)));
      await Promise.race([Promise.all(cancels), new Promise(r => setTimeout(r, timeoutMs))]);
    }
    this.stop();
  }

  stop() {
    this.stopped = true;
    this.running = false;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    for (const engine of this.engines.values()) engine.stop();
    const client = this.lockClient;
    this.lockClient = null;
    if (client) client.end().catch(() => {});
  }
}

module.exports = { GameManager, GAME_LOCK_KEY };
