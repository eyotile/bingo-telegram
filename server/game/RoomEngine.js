'use strict';

const crypto = require('crypto');
const db = require('../db');
const wallet = require('../wallet');
const { CARD_IDS, FREE, getCard, letterFor, claimStatus, completedLines, linesFor, normalizePatterns } = require('./bingo');
const fairness = require('./fairness');
const { calculateCommissionPercent } = require('./commission');

class GameError extends Error {
  constructor(code, message, params) {
    super(message || code);
    this.code = code;
    this.params = params;
  }
}

const FIRST_CALL_DELAY_MS = 1500;
// A line counts only if BINGO is pressed before the next number is called. A press that reaches the server
// up to this long after the next call still counts for the previous number: the app shows each number
// 0.45 s after the server calls it, and a slow network needs a moment more.
const CLAIM_GRACE_MS = 2000;
// Auto-BINGO claims when the number appears on players' phones (the app's 0.45 s playout delay), not
// before anyone can see it.
const AUTO_CLAIM_DELAY_MS = 450;

/**
 * Runs the rounds of one room. All state changes go through `this.run()`, a per-room queue, so the
 * in-memory state and the database never disagree (for example a cartela purchase racing the
 * selection countdown).
 *
 * Round lifecycle: selecting → playing → finished | cancelled → (break) → next round.
 */
// Shortest gap between two `cards_update` messages to one room.
const CARDS_EVERY_MS = 1000;

class RoomEngine {
  constructor(roomId, { emitter, log = console, seedFn = fairness.newSeed, onBalance, autoDelayMs = AUTO_CLAIM_DELAY_MS } = {}) {
    this.roomId = roomId;
    this.emitter = emitter;            // { toRoom(roomId, event, data), toUser(userId, event, data) }
    this.log = log;
    this.seedFn = seedFn;
    this.onBalance = onBalance || (() => {});
    this.room = null;
    this.round = null;
    this.timer = null;
    this.queue = Promise.resolve();
    this.stopped = false;
    this.nextRoundAt = null;
    this.failRetryMs = 10000;
    this.cardsTimer = null;
    this.lastCardsAt = 0;
    this.autoDelayMs = autoDelayMs;
    this.autoTimer = null;
    this.autoUsers = new Set();        // players who chose Auto: the server ticks and calls BINGO for them
  }

  // ---------- plumbing ----------

  run(fn) {
    const result = this.queue.then(() => (this.stopped ? null : fn()));
    this.queue = result.catch(() => {});
    return result;
  }

  schedule(ms, fn) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.run(fn).catch(error => this.fail(error));
    }, Math.max(0, ms));
  }

  async fail(error) {
    this.log.error(`[room ${this.roomId}] ${error.stack || error}`);
    // Protect players' money first: refund whatever is in flight, then start over. If the refund itself
    // fails (database down), keep the round and try again until it succeeds; never drop it, or the
    // stakes would stay taken until the next restart.
    try {
      await this.run(() => this.cancelRound('error'));
    } catch (inner) {
      this.log.error(`[room ${this.roomId}] could not cancel round, retrying in ${this.failRetryMs / 1000} s: ${inner.message || inner}`);
      this.schedule(this.failRetryMs, () => this.cancelRound('error'));
    }
  }

  /** Tells players the round they were in was stopped and refunded (after the game lock was lost). */
  announceInterrupted() {
    const round = this.round;
    if (!round || (round.status !== 'selecting' && round.status !== 'playing')) return;
    round.status = 'cancelled';
    this.emitter.toRoom(this.roomId, 'round_cancelled', {
      roomId: this.roomId, roundId: round.id, reason: 'server_restart', seed: round.seed, seedHash: round.seedHash
    });
    for (const userId of this.playersOf(round)) this.onBalance(userId);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.cardsTimer);
    clearTimeout(this.autoTimer);
    this.cardsTimer = null;
    this.autoTimer = null;
  }

  start() {
    this.stopped = false;
    return this.run(() => this.newRound());
  }

  // ---------- round lifecycle ----------

  async loadRoom() {
    const { rows } = await db.query('SELECT * FROM rooms WHERE id = $1', [this.roomId]);
    if (!rows.length) throw new Error(`Room ${this.roomId} not found`);
    this.room = rows[0];
    this.room.patterns = normalizePatterns(this.room.patterns);
    return this.room;
  }

  async newRound() {
    clearTimeout(this.timer);
    await this.loadRoom();
    if (!this.room.enabled) {
      this.round = null;
      this.nextRoundAt = null;
      this.broadcastState();
      this.schedule(10000, () => this.newRound());
      return;
    }
    const seed = this.seedFn();
    const seedHash = fairness.commitment(seed);
    const { rows } = await db.query(
      `INSERT INTO rounds (room_id, status, mode, patterns, stake_cents, seed_hash)
       VALUES ($1, 'selecting', $2, $3, $4, $5) RETURNING id`,
      [this.room.id, this.room.mode, JSON.stringify(this.room.patterns), this.room.stake_cents, seedHash]
    );
    const id = rows[0].id;
    this.round = {
      id,
      status: 'selecting',
      mode: this.room.mode,
      patterns: this.room.patterns,
      stakeCents: this.room.stake_cents,
      seed,
      seedHash,
      order: fairness.drawOrder(seed, id),
      called: [],
      cards: new Map(),          // cardId -> { betId, userId, fromBonus, fromMain, disqualified, pending }
      pending: new Set(),        // purchases still being written to the database
      claims: new Set(),         // cardIds with a valid claim on the current number
      claimWindowEndsAt: null,
      lastCallAt: null,
      selectingEndsAt: Date.now() + this.room.selection_seconds * 1000,
      potCents: 0,
      feePercent: 0,
      prizeCents: 0
    };
    this.nextRoundAt = null;
    this.broadcastState();
    this.schedule(this.room.selection_seconds * 1000, () => this.closeSelection());
  }

  playersOf(round = this.round) {
    return new Set([...round.cards.values()].map(c => c.userId));
  }

  estimate(round = this.round) {
    const cardCount = round.cards.size;
    const potCents = cardCount * round.stakeCents;
    if (!cardCount) return { potCents: 0, feePercent: 0, feeCents: 0, prizeCents: 0 };
    const feePercent = Number(calculateCommissionPercent(this.room.commission, cardCount));
    const feeCents = Math.round((potCents * feePercent) / 100);
    return { potCents, feePercent, feeCents, prizeCents: potCents - feeCents };
  }

  async closeSelection() {
    const round = this.round;
    if (!round || round.status !== 'selecting') return;
    await this.settlePurchases(round);
    const players = this.playersOf(round);
    if (players.size < this.room.min_players) {
      await this.cancelRound(players.size === 0 ? 'no_players' : 'not_enough_players');
      return;
    }
    const { potCents, feePercent, feeCents, prizeCents } = this.estimate(round);
    const { rowCount } = await db.query(
      `UPDATE rounds SET status = 'playing', started_at = now(), card_count = $2, player_count = $3,
         pot_cents = $4, fee_percent = $5, fee_cents = $6, prize_cents = $7
       WHERE id = $1 AND status = 'selecting'`,
      [round.id, round.cards.size, players.size, potCents, feePercent, feeCents, prizeCents]
    );
    if (!rowCount) throw new GameError('ROUND_GONE', `Round ${round.id} was closed elsewhere`);
    Object.assign(round, { status: 'playing', potCents, feePercent, feeCents, prizeCents });
    this.broadcastState();
    this.schedule(FIRST_CALL_DELAY_MS, () => this.callNext());
  }

  async callNext() {
    const round = this.round;
    if (!round || round.status !== 'playing' || round.claimWindowEndsAt) return;
    if (round.called.length >= 75) {
      await this.cancelRound('no_winner');
      return;
    }
    const number = round.order[round.called.length];
    round.called.push(number);
    round.lastCallAt = Date.now();
    const saved = db.query('UPDATE rounds SET called = array_append(called, $2) WHERE id = $1', [round.id, number]);
    // Sent to every phone in the room at once, stamped with the server time of the call: the app shows and
    // announces it at that time plus a small fixed delay, so phones on fast and slow networks see it together.
    // (A crash between this and the write is safe: restart recovery refunds rounds left open.)
    this.emitter.toRoom(this.roomId, 'number_called', {
      roomId: this.roomId, roundId: round.id, number, letter: letterFor(number), index: round.called.length, at: Date.now()
    });
    await saved;

    // Manual players tick the numbers and press BINGO before the next call; Auto players are claimed for
    // when the number shows on their phones. After the last ball, there is one more interval to claim.
    // Timed from the call itself, so the database write never stretches the beat.
    const since = Date.now() - round.lastCallAt;
    this.schedule(this.room.call_interval_ms - since, () => this.callNext());
    if (this.autoCards(round).length) {
      clearTimeout(this.autoTimer);
      this.autoTimer = setTimeout(() => {
        this.autoTimer = null;
        this.run(() => this.autoClaim(round)).catch(error => this.fail(error));
      }, Math.max(0, this.autoDelayMs - since));
    }
  }

  /** The cartelas in the round whose players chose Auto and that can still win. */
  autoCards(round = this.round) {
    if (!this.autoUsers.size || !round) return [];
    return [...round.cards.entries()]
      .filter(([cardId, e]) => this.autoUsers.has(e.userId) && !e.disqualified && !round.claims.has(cardId))
      .map(([cardId]) => cardId);
  }

  /** Calls BINGO for every Auto cartela whose line is complete in time. */
  autoClaim(round, userId = null) {
    if (this.round !== round || round.status !== 'playing' || !round.called.length) return [];
    const called = new Set(round.called);
    const won = this.autoCards(round)
      .filter(cardId => userId === null || round.cards.get(cardId).userId === userId)
      .filter(cardId => this.lineStatus(round, cardId, called) === 'fresh');
    if (!won.length) return [];
    for (const cardId of won) round.claims.add(cardId);
    for (const id of new Set(won.map(cardId => round.cards.get(cardId).userId))) {
      const cardIds = won.filter(cardId => round.cards.get(cardId).userId === id);
      this.emitter.toUser(id, 'auto_bingo', { roomId: this.roomId, roundId: round.id, cardIds });
    }
    this.openClaimWindow();
    return won;
  }

  /**
   * Whether `numbers` (called numbers the player has ticked) make a line on the cartela in time:
   * 'fresh' — the line was completed by the newest number, or by the one before it if the next call was
   *           less than CLAIM_GRACE_MS ago;
   * 'late'  — there is a line, but the player let the next number be called first;
   * 'none'  — no complete line.
   */
  lineStatus(round, cardId, numbers) {
    const card = getCard(cardId);
    const called = round.called;
    const last = called[called.length - 1];
    const { status } = claimStatus(card, numbers, last, round.patterns);
    if (status !== 'late' || called.length < 2 || Date.now() - round.lastCallAt > CLAIM_GRACE_MS) return status;
    const before = new Set([...numbers].filter(n => n !== last));
    return claimStatus(card, before, called[called.length - 2], round.patterns).status === 'fresh' ? 'fresh' : 'late';
  }

  openClaimWindow() {
    const round = this.round;
    if (round.claimWindowEndsAt) return;
    round.claimWindowEndsAt = Date.now() + this.room.declaration_ms;
    this.emitter.toRoom(this.roomId, 'claim_window', {
      roomId: this.roomId, roundId: round.id, endsAt: round.claimWindowEndsAt
    });
    this.schedule(this.room.declaration_ms, () => this.settle());
  }

  async settle() {
    const round = this.round;
    if (!round || round.status !== 'playing' || !round.claims.size) return;
    clearTimeout(this.timer);
    const winners = [...round.claims].sort((a, b) => a - b);
    const shareCents = Math.floor(round.prizeCents / winners.length);
    // Rounding leftovers stay with the house so payouts never exceed the prize.
    const feeCents = round.potCents - shareCents * winners.length;
    const called = new Set(round.called);
    const lastNumber = round.called[round.called.length - 1];

    let result;
    try {
      result = await db.tx(async client => {
        // Pay only a round that is still open in the database. If it was refunded in the meantime (by
        // another instance's restart recovery), paying it too would hand out money nobody staked.
        const { rows: [current] } = await client.query('SELECT status FROM rounds WHERE id = $1 FOR UPDATE', [round.id]);
        if (!current || current.status !== 'playing') {
          throw new GameError('ROUND_GONE', `Round ${round.id} is ${current ? current.status : 'missing'}; not paying it`);
        }
        const paid = [];
        for (const cardId of winners) {
          const entry = round.cards.get(cardId);
          await client.query(`UPDATE bets SET status = 'won', win_cents = $2 WHERE id = $1`, [entry.betId, shareCents]);
          if (shareCents > 0) {
            await wallet.move(client, {
              userId: entry.userId, wallet: 'main', amountCents: shareCents,
              kind: 'win', refType: 'round', refId: round.id
            });
          }
          paid.push(entry.userId);
        }
        await client.query(
          `UPDATE bets SET status = 'lost' WHERE round_id = $1 AND status = 'active'`, [round.id]
        );
        const agentIds = await this.payAgentCommissions(client, round, feeCents);
        await client.query(
          `UPDATE rounds SET status = 'finished', ended_at = now(), seed = $2, fee_cents = $3 WHERE id = $1`,
          [round.id, round.seed, feeCents]
        );
        const { rows } = await client.query(
          `SELECT id, first_name, username FROM users WHERE id = ANY($1::bigint[])`, [paid]
        );
        return { names: new Map(rows.map(r => [r.id, r])), agentIds };
      });
    } catch (error) {
      if (error.code !== 'ROUND_GONE') throw error;
      this.log.error(`[room ${this.roomId}] ${error.message}`);
      this.announceInterrupted();
      this.scheduleNextRound();
      return;
    }

    round.status = 'finished';
    const winnerList = winners.map(cardId => {
      const entry = round.cards.get(cardId);
      const user = result.names.get(entry.userId) || {};
      const status = claimStatus(getCard(cardId), called, lastNumber, round.patterns);
      return {
        cardId,
        name: user.first_name || user.username || 'Player',
        card: getCard(cardId),
        lines: status.lines.map(l => l.cells),
        prizeCents: shareCents,
        userRef: publicUserRef(entry.userId)
      };
    });
    this.emitter.toRoom(this.roomId, 'round_result', {
      roomId: this.roomId,
      roundId: round.id,
      winners: winnerList,
      prizeCents: round.prizeCents,
      called: round.called,
      seed: round.seed,
      seedHash: round.seedHash
    });
    for (const userId of new Set(winners.map(id => round.cards.get(id).userId))) this.onBalance(userId);
    for (const agentId of result.agentIds) this.onBalance(agentId);
    this.scheduleNextRound();
  }

  async payAgentCommissions(client, round, feeCents) {
    if (feeCents <= 0 || round.potCents <= 0) return [];
    const { rows } = await client.query(
      `SELECT b.amount_cents, a.id AS agent_id, a.agent_rate_pct
         FROM bets b
         JOIN users u ON u.id = b.user_id
         JOIN users a ON a.id = u.referred_by AND a.is_agent AND a.agent_rate_pct > 0
        WHERE b.round_id = $1 AND b.status IN ('won', 'lost', 'disqualified')`,
      [round.id]
    );
    const perAgent = new Map();
    for (const row of rows) {
      const share = Math.floor((feeCents * row.amount_cents * Number(row.agent_rate_pct)) / (round.potCents * 100));
      if (share > 0) perAgent.set(row.agent_id, (perAgent.get(row.agent_id) || 0) + share);
    }
    for (const [agentId, amount] of perAgent) {
      await wallet.move(client, {
        userId: agentId, wallet: 'main', amountCents: amount,
        kind: 'agent_commission', refType: 'round', refId: round.id
      });
    }
    return [...perAgent.keys()];
  }

  /** Refunds every stake in the round and ends it. Used for too few players, no winner and errors. */
  async cancelRound(reason) {
    const round = this.round;
    clearTimeout(this.timer);
    if (!round || round.status === 'finished' || round.status === 'cancelled') {
      this.scheduleNextRound();
      return;
    }
    await this.settlePurchases(round);
    await refundRound(round.id, reason, round.seed);
    round.status = 'cancelled';
    this.emitter.toRoom(this.roomId, 'round_cancelled', {
      roomId: this.roomId, roundId: round.id, reason, seed: round.seed, seedHash: round.seedHash
    });
    for (const userId of this.playersOf(round)) this.onBalance(userId);
    this.scheduleNextRound();
  }

  scheduleNextRound() {
    const breakMs = (this.room ? this.room.break_seconds : 8) * 1000;
    this.nextRoundAt = Date.now() + breakMs;
    this.schedule(breakMs, () => this.newRound());
  }

  // ---------- player actions ----------

  /**
   * Buys a cartela. Purchases don't wait in the room queue: the checks and the reservation below run
   * synchronously (so two players can never both get one cartela, and nobody goes over the limit), then
   * the database write runs in parallel with other players' purchases. Closing or cancelling the round
   * waits for every purchase still in flight (`round.pending`).
   */
  async selectCard(user, cardId) {
    if (this.stopped) return null;
    const round = this.requireSelecting();
    cardId = Number(cardId);
    if (!getCard(cardId)) throw new GameError('BAD_CARD', 'Unknown cartela.');
    if (user.banned) throw new GameError('BANNED', 'Your account is suspended.');
    const existing = round.cards.get(cardId);
    if (existing) {
      throw new GameError(existing.userId === user.id ? 'ALREADY_YOURS' : 'TAKEN', 'This cartela is taken.');
    }
    const mine = [...round.cards.values()].filter(c => c.userId === user.id).length;
    if (mine >= this.room.max_cards_per_user) {
      throw new GameError('MAX_CARDS', `You can pick up to ${this.room.max_cards_per_user} cartelas.`, { max: this.room.max_cards_per_user });
    }
    const autoClaim = this.autoUsers.has(user.id);
    const entry = { betId: null, userId: user.id, fromBonus: 0, fromMain: 0, disqualified: false, pending: null };
    round.cards.set(cardId, entry);
    entry.pending = (async () => {
      try {
        // One atomic statement: round still open, stake taken (bonus first), bet and ledger rows written.
        const stake = await wallet.placeStake(db.query, {
          roundId: round.id, userId: user.id, cardId, amountCents: round.stakeCents, autoClaim
        });
        if (stake.closed) throw new GameError('SELECTION_CLOSED', 'Selection time is over. Wait for the next round.');
        Object.assign(entry, { betId: stake.betId, fromBonus: stake.fromBonus, fromMain: stake.fromMain });
        entry.balance = stake.balance;
      } catch (error) {
        if (round.cards.get(cardId) === entry) round.cards.delete(cardId);
        throw error;
      } finally {
        round.pending.delete(entry.pending);
        entry.pending = null;
      }
    })();
    round.pending.add(entry.pending);
    await entry.pending;
    this.broadcastCards();
    this.onBalance(user.id, entry.balance);
    delete entry.balance;
    return this.myState(user.id);
  }

  deselectCard(user, cardId) {
    return this.run(async () => {
      const round = this.requireSelecting();
      cardId = Number(cardId);
      let entry = round.cards.get(cardId);
      if (entry && entry.pending) {
        await entry.pending.catch(() => {});      // a purchase of this cartela is still being written
        entry = round.cards.get(cardId);
      }
      if (!entry || entry.userId !== user.id) throw new GameError('NOT_YOURS', 'That is not your cartela.');
      const balance = await wallet.returnStake(db.query, { betId: entry.betId, userId: user.id, fromBonus: entry.fromBonus, fromMain: entry.fromMain });
      round.cards.delete(cardId);
      this.broadcastCards();
      this.onBalance(user.id, balance);
      return this.myState(user.id);
    });
  }

  /** Waits until no purchase of this round is still being written. */
  async settlePurchases(round = this.round) {
    while (round && round.pending.size) await Promise.allSettled([...round.pending]);
  }

  /**
   * The player's choice of Auto (the server ticks and calls BINGO for them) or Manual. The app sends it when
   * it joins a room and whenever the player switches. Switching to Auto mid-game claims at once a line
   * that is still in time.
   */
  setAutoClaim(user, enabled) {
    return this.run(async () => {
      if (enabled) this.autoUsers.add(user.id); else this.autoUsers.delete(user.id);
      if (enabled && this.round) this.autoClaim(this.round, user.id);
      return this.myState(user.id);
    });
  }

  /** BINGO for one cartela (older app versions). See claimCards. */
  claim(user, cardId, marks) {
    if (!Array.isArray(marks)) return Promise.reject(new GameError('BAD_MARKS', 'Send the numbers you ticked on this cartela.'));
    return this.claimCards(user, { [cardId]: marks }, [Number(cardId)]);
  }

  /**
   * The BINGO button: checks every cartela the player has in the round. `marksByCard` maps a cartela to the
   * numbers ticked on it; only ticked numbers that were really called count.
   *  - A line completed in time (see lineStatus) is accepted. The first valid BINGO pauses the game and opens
   *    the claim window; everyone with a valid BINGO during the window shares the prize.
   *  - A line the player let pass (the next number was called first) no longer counts. Nothing is lost:
   *    the cartelas keep playing for another line.
   *  - No complete line at all is a false BINGO: the cartelas checked are out of this round.
   */
  claimCards(user, marksByCard, only = null) {
    return this.run(async () => {
      const round = this.round;
      if (!marksByCard || typeof marksByCard !== 'object' || Array.isArray(marksByCard)) {
        throw new GameError('BAD_MARKS', 'Send the numbers you ticked on your cartelas.');
      }
      const mineAll = round ? [...round.cards.entries()].filter(([, e]) => e.userId === user.id) : [];
      const mine = only ? mineAll.filter(([cardId]) => only.includes(cardId)) : mineAll;
      if (round && round.status === 'finished' && mine.length) {
        throw new GameError('ALREADY_WON', 'The claim window is closed: someone else called BINGO first.');
      }
      if (!round || round.status !== 'playing' || !round.called.length) {
        throw new GameError('NOT_PLAYING', 'The game has not started.');
      }
      if (!mine.length) throw new GameError('NOT_YOURS', 'That is not your cartela.');
      const live = mine.filter(([, e]) => !e.disqualified);
      if (!live.length) throw new GameError('DISQUALIFIED', 'This cartela was disqualified.');

      const already = live.filter(([cardId]) => round.claims.has(cardId)).map(([cardId]) => cardId);
      const called = new Set(round.called);
      const status = new Map();
      for (const [cardId] of live) {
        if (round.claims.has(cardId)) continue;
        const marks = marksByCard[cardId] === undefined ? [] : marksByCard[cardId];
        if (!Array.isArray(marks) || marks.length > 25 || !marks.every(Number.isInteger)) {
          throw new GameError('BAD_MARKS', 'Send the numbers you ticked on your cartelas.');
        }
        status.set(cardId, this.lineStatus(round, cardId, new Set(marks.filter(n => called.has(n)))));
      }
      const won = [...status].filter(([, st]) => st === 'fresh').map(([cardId]) => cardId);
      if (won.length || already.length) {
        for (const cardId of won) round.claims.add(cardId);
        this.openClaimWindow();
        const cardIds = [...already, ...won];
        return { ok: true, cardId: cardIds[0], cardIds, status: 'accepted' };
      }
      if ([...status.values()].includes('late')) {
        return { ok: false, status: 'late', reason: 'late' };
      }
      const reason = 'no_bingo';
      const out = live.map(([cardId]) => cardId);
      for (const [, entry] of live) entry.disqualified = true;
      await db.query(`UPDATE bets SET status = 'disqualified' WHERE id = ANY($1::bigint[])`, [live.map(([, e]) => e.betId)]);
      for (const cardId of out) {
        this.emitter.toUser(user.id, 'card_disqualified', { roomId: this.roomId, roundId: round.id, cardId, reason });
      }
      return { ok: false, cardId: out[0], cardIds: out, status: 'disqualified', reason };
    });
  }

  requireSelecting() {
    const round = this.round;
    if (!round || round.status !== 'selecting' || Date.now() >= round.selectingEndsAt) {
      throw new GameError('SELECTION_CLOSED', 'Selection time is over. Wait for the next round.');
    }
    return round;
  }

  // ---------- views ----------

  publicState() {
    const room = this.room;
    const round = this.round;
    const base = room ? {
      roomId: room.id,
      name: room.name,
      stakeCents: room.stake_cents,
      mode: room.mode,
      patterns: room.patterns,
      maxCardsPerUser: room.max_cards_per_user,
      autoRequiredFrom: room.auto_required_from,
      minPlayers: room.min_players,
      callIntervalMs: room.call_interval_ms,
      enabled: room.enabled,
      totalCards: CARD_IDS.length,
      nextRoundAt: this.nextRoundAt
    } : { roomId: this.roomId };
    if (!round) return { ...base, round: null };
    const live = round.status === 'selecting' ? this.estimate(round) : round;
    return {
      ...base,
      round: {
        id: round.id,
        status: round.status,
        mode: round.mode,
        seedHash: round.seedHash,
        selectingEndsAt: round.selectingEndsAt,
        called: round.called,
        taken: [...round.cards.keys()],
        cardCount: round.cards.size,
        playerCount: this.playersOf(round).size,
        potCents: live.potCents,
        feePercent: live.feePercent,
        prizeCents: live.prizeCents,
        claimWindowEndsAt: round.claimWindowEndsAt
      }
    };
  }

  myState(userId) {
    const round = this.round;
    const autoClaim = this.autoUsers.has(userId);
    if (!round) return { roundId: null, cards: [], autoClaim };
    const cards = [...round.cards.entries()]
      .filter(([, entry]) => entry.userId === userId && !entry.pending)
      .map(([cardId, entry]) => ({ cardId, card: getCard(cardId), disqualified: entry.disqualified }));
    return { roundId: round.id, cards, autoClaim };
  }

  summary() {
    const state = this.publicState();
    const r = state.round;
    return {
      roomId: state.roomId,
      name: state.name,
      stakeCents: state.stakeCents,
      mode: state.mode,
      enabled: state.enabled,
      status: r ? r.status : 'idle',
      selectingEndsAt: r ? r.selectingEndsAt : null,
      playerCount: r ? r.playerCount : 0,
      cardCount: r ? r.cardCount : 0,
      prizeCents: r ? r.prizeCents : 0,
      calledCount: r ? r.called.length : 0,
      nextRoundAt: state.nextRoundAt
    };
  }

  /**
   * Read-only view for the owner: every cartela in the round with its player and how many numbers it
   * still needs. Deliberately leaves out the seed and the draw order, so nobody can see future calls.
   */
  adminLive() {
    const summary = this.summary();
    const round = this.round;
    if (!round || !['selecting', 'playing'].includes(round.status)) return { ...summary, roundId: round ? round.id : null, called: [], cards: [] };
    const called = new Set(round.called);
    const lines = linesFor(round.patterns);
    const cards = [...round.cards.entries()].map(([cardId, entry]) => {
      const card = getCard(cardId);
      const needed = Math.min(...lines.map(line => line.cells.filter(([r, c]) => card[r][c] !== FREE && !called.has(card[r][c])).length));
      return {
        cardId, userId: entry.userId, disqualified: entry.disqualified, needed, card,
        auto: this.autoUsers.has(entry.userId), claimed: round.claims.has(cardId)
      };
    }).sort((a, b) => a.needed - b.needed || a.cardId - b.cardId);
    return {
      ...summary, roundId: round.id, seedHash: round.seedHash, called: round.called,
      potCents: round.potCents, feePercent: round.feePercent, claimWindowEndsAt: round.claimWindowEndsAt, cards
    };
  }

  broadcastState() {
    this.emitter.toRoom(this.roomId, 'room_state', this.publicState());
  }

  /**
   * Tells the room which cartelas are taken. At most one message per room every CARDS_EVERY_MS: with
   * hundreds of players buying at once, one message per purchase to everyone would be n² messages. The
   * buyer already gets their own cartela in the purchase reply.
   */
  broadcastCards() {
    const wait = this.lastCardsAt + CARDS_EVERY_MS - Date.now();
    if (wait <= 0 && !this.cardsTimer) return this.sendCards();
    if (!this.cardsTimer) {
      this.cardsTimer = setTimeout(() => { this.cardsTimer = null; this.sendCards(); }, Math.max(0, wait));
    }
  }

  sendCards() {
    const round = this.round;
    if (!round || this.stopped) return;
    this.lastCardsAt = Date.now();
    const live = this.estimate(round);
    this.emitter.toRoom(this.roomId, 'cards_update', {
      roomId: this.roomId,
      roundId: round.id,
      taken: [...round.cards.keys()],
      cardCount: round.cards.size,
      playerCount: this.playersOf(round).size,
      potCents: live.potCents,
      feePercent: live.feePercent,
      prizeCents: live.prizeCents
    });
  }
}

/** Short non-identifying tag so a winner can recognise themselves without exposing user ids. */
function publicUserRef(userId) {
  return crypto.createHash('sha256').update(`user:${userId}`).digest('hex').slice(0, 10);
}

/** Refunds all live bets of a round and marks it cancelled. Safe to call for any unfinished round. */
async function refundRound(roundId, reason, seed = null) {
  return db.tx(async client => {
    // Lock the round first (settle does the same), so a refund and a payout can never both happen.
    const { rows: [round] } = await client.query('SELECT status FROM rounds WHERE id = $1 FOR UPDATE', [roundId]);
    if (!round || round.status === 'finished' || round.status === 'cancelled') return [];
    const { rows } = await client.query(
      `SELECT id, user_id, amount_cents, from_bonus_cents FROM bets
        WHERE round_id = $1 AND status IN ('active', 'disqualified') FOR UPDATE`,
      [roundId]
    );
    for (const bet of rows) {
      await wallet.refundStake(client, bet.user_id, {
        fromBonus: bet.from_bonus_cents,
        fromMain: bet.amount_cents - bet.from_bonus_cents
      }, { refType: 'bet', refId: bet.id });
      await client.query(`UPDATE bets SET status = 'refunded' WHERE id = $1`, [bet.id]);
    }
    await client.query(
      `UPDATE rounds SET status = 'cancelled', cancel_reason = $2, ended_at = now(),
              seed = COALESCE($3, seed) WHERE id = $1`,
      [roundId, reason, seed]
    );
    return rows.map(r => r.user_id);
  });
}

module.exports = { RoomEngine, GameError, refundRound, publicUserRef };
