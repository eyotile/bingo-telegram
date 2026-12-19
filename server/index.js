'use strict';

const { config, assertProductionConfig } = require('./config');
const db = require('./db');
const { createApp } = require('./app');
const { createBot } = require('./bot');

async function main() {
  assertProductionConfig();
  await db.migrate();

  const telegram = createBot();
  const { app, server, manager } = createApp({ broadcast: telegram ? telegram.broadcast : null });

  if (telegram) {
    await telegram.launch(app);
  } else {
    console.warn('[bot] BOT_TOKEN is not set: running without the Telegram bot.');
  }
  if (!config.disableGameLoop) await manager.start();

  server.listen(config.port, () => console.log(`${config.brandName} listening on :${config.port}`));

  const shutdown = async signal => {
    console.log(`${signal}: shutting down`);
    manager.stop();
    if (telegram) await telegram.bot.stop().catch(() => {});
    server.close();
    await db.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
