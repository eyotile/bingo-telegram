'use strict';

const { Server } = require('socket.io');
const session = require('./session');
const users = require('./services/users');
const db = require('./db');
const { TokenBucket } = require('./rateLimit');

/**
 * Socket.IO layer. Clients authenticate with the session token from /api/auth/telegram.
 * Every action re-reads the player (cached for 2 s), so a ban takes effect at once; balances are checked in SQL.
 *
 * Client → server (all with an ack callback `(result) => {}`):
 *   join_room {roomId} · leave_room {roomId} · select_card {roomId, cardId}
 *   deselect_card {roomId, cardId} · claim {roomId, cards: {cardId: marks}} · set_auto {roomId, enabled}
 * Server → client:
 *   room_state · cards_update · number_called · claim_window · round_result · round_cancelled
 *   card_disqualified (personal) · balance (personal)
 */
function createRealtime(httpServer, { corsOrigin } = {}) {
  const io = new Server(httpServer, {
    cors: corsOrigin ? { origin: corsOrigin } : undefined,
    // Notice a dead phone connection within ~20 s so the app reconnects and catches up quickly.
    pingInterval: 10000,
    pingTimeout: 10000,
    // Every message the app sends is tiny (a claim is ~25 numbers). The default 1 MB invites abuse.
    maxHttpBufferSize: 8 * 1024
  });

  const emitter = {
    toRoom: (roomId, event, data) => io.to(`room:${roomId}`).emit(event, data),
    toUser: (userId, event, data) => io.to(`user:${userId}`).emit(event, data)
  };

  async function sendBalance(userId) {
    const user = await users.getById(userId);
    if (user) emitter.toUser(userId, 'balance', { mainCents: user.main_cents, bonusCents: user.bonus_cents });
  }

  // Coalesce: a purchase or a payout can change one player's balance several times in a moment.
  // A caller that already knows the new balance (a purchase statement returns it) passes it, and it is
  // sent without reading the database, unless more than one change for that player landed in the window.
  const due = new Map();   // userId -> known balance, or null to read it
  let flushTimer = null;
  function pushBalance(userId, balance = null) {
    const id = Number(userId);
    due.set(id, due.has(id) ? null : balance);
    if (!flushTimer) {
      flushTimer = setTimeout(() => {
        flushTimer = null;
        const batch = [...due];
        due.clear();
        for (const [uid, known] of batch) {
          if (known) emitter.toUser(uid, 'balance', known);
          else sendBalance(uid).catch(() => {});
        }
      }, 60);
    }
    return Promise.resolve();
  }

  // Every committed wallet change (deposit approved, withdrawal, refund, adjustment, bonus, win) is pushed
  // to the player's open app, so the balance on screen is never stale.
  const onBalances = ids => ids.forEach(id => pushBalance(id));
  db.balanceEvents.on('balances', onBalances);
  const closeIo = io.close.bind(io);
  io.close = (...args) => {
    db.balanceEvents.off('balances', onBalances);
    clearTimeout(flushTimer);
    return closeIo(...args);
  };

  // Per-player limits on socket events (all of a player's connections share them).
  const actions = new TokenBucket({ capacity: 15, perSecond: 5 });   // select, deselect, auto, claim
  const joins = new TokenBucket({ capacity: 10, perSecond: 1 });     // join, leave
  const clocks = new TokenBucket({ capacity: 10, perSecond: 1 });    // clock pings

  // The player row behind each event, cached for a moment: a burst of taps costs one database read, and a
  // ban still takes effect within USER_TTL_MS. Money is always checked inside the database statement itself.
  const USER_TTL_MS = 2000;
  const userCache = new Map();
  function currentUser(userId) {
    const hit = userCache.get(userId);
    if (hit && hit.until > Date.now()) return hit.promise;
    const promise = users.getById(userId);
    userCache.set(userId, { promise, until: Date.now() + USER_TTL_MS });
    promise.catch(() => userCache.delete(userId));
    if (userCache.size > 20000) userCache.clear();
    return promise;
  }

  // At most this many open connections per player; the oldest is closed when another one arrives.
  const MAX_SOCKETS_PER_USER = 5;

  function attach(manager) {
    io.use((socket, next) => {
      const payload = session.verify(socket.handshake.auth && socket.handshake.auth.token);
      if (!payload || !payload.uid) return next(new Error('unauthorized'));
      socket.data.userId = payload.uid;
      next();
    });

    io.on('connection', socket => {
      const userId = socket.data.userId;
      const open = io.sockets.adapter.rooms.get(`user:${userId}`);
      if (open && open.size >= MAX_SOCKETS_PER_USER) {
        const oldest = io.sockets.sockets.get(open.values().next().value);
        if (oldest) oldest.disconnect(true);
      }
      socket.join(`user:${userId}`);
      // Clock check: the app measures its offset from the server clock to show each ball at the same moment.
      socket.on('clock', (_payload, ack) => {
        if (typeof ack === 'function' && clocks.take(userId)) ack({ now: Date.now() });
      });

      const handle = (event, fn) => {
        const bucket = event === 'join_room' || event === 'leave_room' ? joins : actions;
        socket.on(event, async (payload, ack) => {
          const reply = typeof ack === 'function' ? ack : () => {};
          if (!bucket.take(userId)) {
            return reply({ ok: false, code: 'RATE_LIMIT', error: 'Too fast. Wait a moment.', params: { seconds: 1 } });
          }
          try {
            const user = await currentUser(userId);
            if (!user) throw Object.assign(new Error('Account not found.'), { code: 'NO_USER' });
            if (user.banned) throw Object.assign(new Error('Your account is suspended.'), { code: 'BANNED' });
            const engine = manager.get(payload && payload.roomId);
            if (!engine) throw Object.assign(new Error('Room not found.'), { code: 'NO_ROOM' });
            reply({ ok: true, ...(await fn(engine, user, payload || {})) });
          } catch (error) {
            // Only our own error codes (UPPER_CASE) reach the player; database errors stay in the log.
            const known = typeof error.code === 'string' && /^[A-Z][A-Z_]+$/.test(error.code);
            reply(known
              ? { ok: false, code: error.code, error: error.message, params: error.params }
              : { ok: false, code: 'ERROR', error: 'Something went wrong.' });
            if (!known) console.error(`[socket ${event}]`, error);
          }
        });
      };

      handle('join_room', async (engine, user) => {
        for (const room of socket.rooms) if (room.startsWith('room:')) socket.leave(room);
        socket.join(`room:${engine.roomId}`);
        return { state: engine.publicState(), mine: engine.myState(user.id) };
      });
      handle('leave_room', async engine => {
        socket.leave(`room:${engine.roomId}`);
        return {};
      });
      handle('select_card', async (engine, user, { cardId }) => ({ mine: await engine.selectCard(user, cardId) }));
      handle('deselect_card', async (engine, user, { cardId }) => ({ mine: await engine.deselectCard(user, cardId) }));
      handle('set_auto', async (engine, user, { enabled }) => ({ mine: await engine.setAutoClaim(user, enabled) }));
      // One BINGO button checks all the player's cartelas: { cards: { [cardId]: ticked numbers } }.
      // Older app versions send one cartela: { cardId, marks }.
      handle('claim', async (engine, user, { cardId, marks, cards }) => ({
        result: cards !== undefined ? await engine.claimCards(user, cards) : await engine.claim(user, cardId, marks)
      }));
    });
  }

  return { io, emitter, attach, pushBalance };
}

module.exports = { createRealtime };
