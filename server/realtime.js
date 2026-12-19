'use strict';

const { Server } = require('socket.io');
const session = require('./session');
const users = require('./services/users');

/**
 * Socket.IO layer. Clients authenticate with the session token from /api/auth/telegram.
 * Every action re-reads the player from the database, so bans and balances are always current.
 *
 * Client → server (all with an ack callback `(result) => {}`):
 *   join_room {roomId} · leave_room {roomId} · select_card {roomId, cardId}
 *   deselect_card {roomId, cardId} · set_auto {roomId, enabled} · claim {roomId, cardId}
 * Server → client:
 *   room_state · cards_update · number_called · claim_window · round_result · round_cancelled
 *   card_disqualified (personal) · balance (personal)
 */
function createRealtime(httpServer, { corsOrigin } = {}) {
  const io = new Server(httpServer, {
    cors: corsOrigin ? { origin: corsOrigin } : undefined,
    pingInterval: 20000,
    pingTimeout: 20000
  });

  const emitter = {
    toRoom: (roomId, event, data) => io.to(`room:${roomId}`).emit(event, data),
    toUser: (userId, event, data) => io.to(`user:${userId}`).emit(event, data)
  };

  async function pushBalance(userId) {
    const user = await users.getById(userId);
    if (user) emitter.toUser(userId, 'balance', { mainCents: user.main_cents, bonusCents: user.bonus_cents });
  }

  function attach(manager) {
    io.use((socket, next) => {
      const payload = session.verify(socket.handshake.auth && socket.handshake.auth.token);
      if (!payload || !payload.uid) return next(new Error('unauthorized'));
      socket.data.userId = payload.uid;
      next();
    });

    io.on('connection', socket => {
      const userId = socket.data.userId;
      socket.join(`user:${userId}`);

      const handle = (event, fn) => {
        socket.on(event, async (payload, ack) => {
          const reply = typeof ack === 'function' ? ack : () => {};
          try {
            const user = await users.getById(userId);
            if (!user) throw Object.assign(new Error('Account not found.'), { code: 'NO_USER' });
            if (user.banned) throw Object.assign(new Error('Your account is suspended.'), { code: 'BANNED' });
            const engine = manager.get(payload && payload.roomId);
            if (!engine) throw Object.assign(new Error('Room not found.'), { code: 'NO_ROOM' });
            reply({ ok: true, ...(await fn(engine, user, payload || {})) });
          } catch (error) {
            reply({ ok: false, code: error.code || 'ERROR', error: error.code ? error.message : 'Something went wrong.' });
            if (!error.code) console.error(`[socket ${event}]`, error);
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
      handle('claim', async (engine, user, { cardId }) => ({ result: await engine.claim(user, cardId) }));
    });
  }

  return { io, emitter, attach, pushBalance };
}

module.exports = { createRealtime };
