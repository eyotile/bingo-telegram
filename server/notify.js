'use strict';

/**
 * Small indirection so services can send Telegram messages without depending on the bot.
 * The bot installs real senders at startup; without a bot token these are no-ops.
 */
const notify = {
  /** (telegramId, text) */
  user: async () => {},
  /** (text, inlineButtons?: [{text, data}][]) */
  admins: async () => {}
};

function install(senders) {
  Object.assign(notify, senders);
}

function safe(fn) {
  return (...args) => Promise.resolve()
    .then(() => fn(...args))
    .catch(error => console.error('[notify]', error.message));
}

module.exports = {
  notify,
  install,
  toUser: safe((...a) => notify.user(...a)),
  toAdmins: safe((...a) => notify.admins(...a))
};
