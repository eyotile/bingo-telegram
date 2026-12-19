'use strict';

/**
 * Small indirection so services can send Telegram messages without depending on the bot.
 * The bot installs real senders at startup; without a bot token these are no-ops.
 */
const notify = {
  /** (telegramId, text) */
  user: async () => {},
  /** (text, inlineButtons?: [{text, data}][]) */
  admins: async () => {},
  /** (text) – owners only (ADMIN_TELEGRAM_IDS), for security alerts */
  owners: async () => {}
};

function install(senders) {
  Object.assign(notify, senders);
}

function safe(fn) {
  return (...args) => Promise.resolve()
    .then(() => fn(...args))
    .catch(error => console.error('[notify]', error.message));
}

/** Player-facing bot texts in the player's language (from users.language). */
function playerTexts(language) {
  const { texts } = require('./bot/texts');
  const { config } = require('./config');
  return texts(language, config.brandName);
}

module.exports = {
  playerTexts,
  notify,
  install,
  toUser: safe((...a) => notify.user(...a)),
  toAdmins: safe((...a) => notify.admins(...a)),
  toOwners: safe((...a) => notify.owners(...a))
};
