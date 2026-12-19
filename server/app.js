'use strict';

const db = require('./db');

const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const helmet = require('helmet');
const { config } = require('./config');
const { createRealtime } = require('./realtime');
const { GameManager } = require('./game/GameManager');
const { playerRouter } = require('./api/player');
const { adminRouter } = require('./api/admin');

/**
 * Builds the HTTP server, Socket.IO and the game manager. Does not listen; see index.js.
 * @param {{ broadcast?: Function, engineOptions?: object, log?: Console }} options
 */
function createApp(options = {}) {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet({
    // The mini app runs inside Telegram's iframe/webview, so it must be frameable.
    frameguard: false,
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'script-src': ["'self'", 'https://telegram.org'],
        'frame-ancestors': ["'self'", 'https://web.telegram.org', 'https://*.telegram.org', 'https://t.me'],
        'img-src': ["'self'", 'data:', 'https://t.me', 'https://*.telegram.org'],
        'connect-src': ["'self'", 'wss:', 'ws:'],
        'media-src': ["'self'", 'blob:']
      }
    }
  }));
  app.use(express.json({ limit: '64kb' }));
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));

  const server = http.createServer(app);
  const realtime = createRealtime(server);
  const manager = new GameManager({
    emitter: realtime.emitter,
    log: options.log || console,
    engineOptions: { onBalance: userId => realtime.pushBalance(userId).catch(() => {}), ...(options.engineOptions || {}) }
  });
  realtime.attach(manager);

  // Render's health check: fails while the database is unreachable. `game` is false on an instance that
  // is waiting for another one to hand over the game loop (during a deploy).
  app.get('/healthz', async (req, res) => {
    try {
      await db.query('SELECT 1');
      res.json({ ok: true, game: manager.running });
    } catch (error) {
      res.status(503).json({ ok: false, error: 'database unreachable' });
    }
  });
  app.use('/api/admin', adminRouter({ manager, broadcast: options.broadcast }));
  app.use('/api', playerRouter({ manager }));

  // Built mini app (web/dist). Long cache for hashed assets, no cache for index.html.
  const dist = path.join(__dirname, '..', 'web', 'dist');
  if (fs.existsSync(dist)) {
    app.use('/assets', express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '365d' }));
    app.use(express.static(dist, { index: false, maxAge: '7d' }));
    app.get(/^\/(?!api\/|socket\.io\/|telegram\/).*/, (req, res) => {
      res.set('Cache-Control', 'no-cache');
      res.sendFile(path.join(dist, 'index.html'));
    });
  }

  app.use((error, req, res, next) => { // eslint-disable-line no-unused-vars
    console.error('[http]', error);
    res.status(500).json({ error: 'Something went wrong.' });
  });

  return { app, server, io: realtime.io, manager, realtime };
}

module.exports = { createApp, config };
