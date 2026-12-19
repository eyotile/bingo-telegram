'use strict';

const db = require('../db');
const { RoomEngine, refundRound } = require('./RoomEngine');

class GameManager {
  constructor({ emitter, log = console, engineOptions = {} }) {
    this.emitter = emitter;
    this.log = log;
    this.engineOptions = engineOptions;
    this.engines = new Map();
  }

  /** Rounds left open by a crash or restart can't be resumed; give everyone their stake back. */
  async recoverInterruptedRounds() {
    const { rows } = await db.query(`SELECT id FROM rounds WHERE status IN ('selecting', 'playing')`);
    for (const { id } of rows) {
      const users = await refundRound(id, 'server_restart');
      this.log.warn(`[game] refunded interrupted round ${id} (${users.length} bets)`);
    }
    return rows.length;
  }

  async start({ autoStart = true } = {}) {
    await this.recoverInterruptedRounds();
    const { rows } = await db.query('SELECT id FROM rooms ORDER BY sort_order, id');
    for (const { id } of rows) this.ensureEngine(id, autoStart);
  }

  ensureEngine(roomId, autoStart = true) {
    let engine = this.engines.get(roomId);
    if (!engine) {
      engine = new RoomEngine(roomId, { emitter: this.emitter, log: this.log, ...this.engineOptions });
      this.engines.set(roomId, engine);
      if (autoStart) engine.start().catch(error => engine.fail(error));
    }
    return engine;
  }

  get(roomId) {
    return this.engines.get(Number(roomId)) || null;
  }

  summaries() {
    return [...this.engines.values()].map(engine => engine.summary()).filter(s => s.name);
  }

  stop() {
    for (const engine of this.engines.values()) engine.stop();
  }
}

module.exports = { GameManager };
