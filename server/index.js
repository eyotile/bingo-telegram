'use strict';

const { config, assertProductionConfig } = require('./config');
const db = require('./db');
const { createApp } = require('./app');
const { createBot } = require('./bot');
const smsPhone = require('./services/smsPhone');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Log and keep running: one forgotten promise must not take every room and the bot down.
process.on('unhandledRejection', error => console.error('[unhandled rejection]', error));

/** The database may still be starting (or briefly down) when the server boots: wait for it. */
async function migrateWhenReady() {
  for (let attempt = 1; ; attempt++) {
    try {
      await db.migrate();
      return;
    } catch (error) {
      if (attempt >= 60) throw error;
      console.error(`[db] not ready (${error.message}); retrying in 5 s`);
      await sleep(5000);
    }
  }
}

async function main() {
  assertProductionConfig();
  await migrateWhenReady();

  const telegram = createBot();
  const { app, server, manager } = createApp({ broadcast: telegram ? telegram.broadcast : null });

  if (telegram) telegram.launch(app);   // connects in the background, retries if Telegram is down
  else console.warn('[bot] BOT_TOKEN is not set: running without the Telegram bot.');

  // Starts the rooms, or waits in the background while an older instance still runs them.
  if (!config.disableGameLoop) await manager.start();

  // Tell the admins if the SMS phone stops checking in.
  setInterval(() => smsPhone.checkSilence().catch(error => console.error('[sms phone]', error.message)), 60 * 1000).unref();

  server.listen(config.port, () => console.log(`${config.brandName} listening on :${config.port}`));
  console.log(`[admin] ${config.adminTelegramIds.length} owner Telegram ID(s) set; password sign-in ${config.adminPassword ? 'on' : 'off'}`);

  let stopping = false;
  const shutdown = async signal => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal}: shutting down`);
    // Refund and announce rounds in progress, then release the game lock for the next instance.
    await manager.shutdown();
    if (telegram) await telegram.bot.stop().catch(() => {});
    server.close();
    await db.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
