'use strict';

const { Bot, InlineKeyboard, Keyboard, webhookCallback } = require('grammy');
const crypto = require('crypto');
const { config } = require('../config');
const db = require('../db');
const users = require('../services/users');
const deposits = require('../services/deposits');
const withdrawals = require('../services/withdrawals');
const staff = require('../services/staff');
const { getSettings } = require('../settings');
const notifyModule = require('../notify');
const { texts } = require('./texts');

const birr = cents => (cents / 100).toFixed(2);

function createBot() {
  if (!config.botToken) return null;
  const bot = new Bot(config.botToken);
  const appUrl = (path = '') => (config.publicUrl ? `${config.publicUrl}/${path ? `#/${path}` : ''}` : null);

  async function userFor(ctx, startParam = null) {
    const { user } = await users.upsertTelegramUser(ctx.from, startParam);
    return user;
  }

  function mainMenu(t) {
    const kb = new InlineKeyboard();
    if (config.publicUrl) {
      kb.webApp(t.play, appUrl()).row()
        .webApp(t.deposit, appUrl('wallet/deposit')).webApp(t.withdraw, appUrl('wallet/withdraw')).row();
    }
    kb.text(t.balance, 'menu:balance').text(t.invite, 'menu:invite').row();
    if (config.supportUsername) kb.url(t.support, `https://t.me/${config.supportUsername}`);
    kb.text(t.language, 'menu:language');
    return kb;
  }

  async function showMenu(ctx, user) {
    const t = texts(user.language, config.brandName);
    if (user.banned) return ctx.reply(t.banned);
    if (!user.phone) {
      const { welcomeBonusCents } = await getSettings();
      const text = welcomeBonusCents > 0 ? `${t.sharePhone}\n\n${t.sharePhoneBonus(birr(welcomeBonusCents))}` : t.sharePhone;
      return ctx.reply(text, {
        reply_markup: new Keyboard().requestContact(t.sharePhoneButton).resized().oneTime()
      });
    }
    return ctx.reply(t.menu, { reply_markup: mainMenu(t) });
  }

  /**
   * One message with one big Play button: the chat stays a doorway into the mini app, where the player
   * picks a language, shares their phone and plays. `lead` is put above the prompt (e.g. "phone saved").
   */
  async function sendPlay(ctx, user, lead = '') {
    const t = texts(user.language, config.brandName);
    const prompt = user.language_chosen
      ? t.playPrompt
      : `🏠 ${config.brandName} Bingo\n\n👇 ለመጫወት ይጫኑ · Tap to play · Taphachuuf tuqaa`;
    const label = user.language_chosen ? t.play : '▶️ PLAY · ይጫወቱ';
    return ctx.reply(lead ? `${lead}\n\n${prompt}` : prompt, { reply_markup: new InlineKeyboard().webApp(label, appUrl()) });
  }

  bot.command('start', async ctx => {
    if (ctx.chat.type !== 'private') return;
    const user = await userFor(ctx, ctx.match || null);
    // With the mini app online, /start is just a Play button: language and phone are asked inside the app.
    if (config.publicUrl && !user.banned) return sendPlay(ctx, user);
    if (!user.language_chosen) return sendLanguage(ctx);
    const t = texts(user.language, config.brandName);
    await ctx.reply(t.welcome(ctx.from.first_name || ''));
    await showMenu(ctx, user);
  });

  bot.on('message:contact', async ctx => {
    const contact = ctx.message.contact;
    const user = await userFor(ctx);
    const t = texts(user.language, config.brandName);
    if (contact.user_id !== ctx.from.id) return ctx.reply(t.phoneNotYours);
    const updated = await users.setPhone(ctx.from.id, contact.phone_number);
    if (!updated || !updated.phone) return ctx.reply(t.phoneInvalid);
    await ctx.reply(t.phoneSaved, { reply_markup: { remove_keyboard: true } });
    const bonus = updated.welcomeBonusCents > 0 ? t.welcomeBonusAdded(birr(updated.welcomeBonusCents)) : '';
    if (config.publicUrl && !updated.banned) return sendPlay(ctx, updated, bonus);
    if (bonus) await ctx.reply(bonus);
    await showMenu(ctx, updated);
  });

  const openApp = path => async ctx => {
    const user = await userFor(ctx);
    const t = texts(user.language, config.brandName);
    if (user.banned) return showMenu(ctx, user);
    if (!config.publicUrl) return ctx.reply(t.noWebApp);
    const label = { '': t.play, 'wallet/deposit': t.deposit, 'wallet/withdraw': t.withdraw }[path];
    return ctx.reply(label, { reply_markup: new InlineKeyboard().webApp(label, appUrl(path)) });
  };
  bot.command('play', openApp(''));
  // Owner and staff open the dashboard from the chat; everyone else just gets the Play button.
  bot.command('admin', async ctx => {
    if (ctx.chat.type !== 'private') return;
    const role = await staff.roleForTelegramId(ctx.from.id);
    if (!role || !config.publicUrl) return openApp('')(ctx);
    const label = role === 'owner' ? '🛠 Owner dashboard' : '🛠 Staff panel';
    return ctx.reply(`${label} · ${role}`, { reply_markup: new InlineKeyboard().webApp(label, appUrl('admin')) });
  });
  bot.command('deposit', openApp('wallet/deposit'));
  bot.command('withdraw', openApp('wallet/withdraw'));

  async function sendBalance(ctx) {
    const user = await userFor(ctx);
    const t = texts(user.language, config.brandName);
    return ctx.reply(t.balanceText(birr(user.main_cents), birr(user.bonus_cents)));
  }
  async function sendInvite(ctx) {
    const user = await userFor(ctx);
    const t = texts(user.language, config.brandName);
    const settings = await getSettings();
    const link = users.inviteUrl(user.ref_code) || `https://t.me/${ctx.me.username}?start=${user.ref_code}`;
    return ctx.reply(t.inviteText(link, birr(settings.referralBonusCents)));
  }
  async function sendLanguage(ctx) {
    const user = await userFor(ctx);
    // New players see the question in all three languages, since we don't know theirs yet.
    const t = texts(user.language, config.brandName);
    const question = user.language_chosen ? t.chooseLanguage : '🌐 ቋንቋ ይምረጡ · Choose your language · Afaan filadhaa';
    return ctx.reply(question, {
      reply_markup: new InlineKeyboard().text('አማርኛ', 'lang:am').text('English', 'lang:en').text('Afaan Oromoo', 'lang:om')
    });
  }
  bot.command('balance', sendBalance);
  bot.command('invite', sendInvite);
  bot.command('language', sendLanguage);
  bot.command('help', async ctx => {
    const user = await userFor(ctx);
    return ctx.reply(texts(user.language, config.brandName).help);
  });

  bot.callbackQuery('menu:balance', async ctx => { await ctx.answerCallbackQuery(); return sendBalance(ctx); });
  bot.callbackQuery('menu:invite', async ctx => { await ctx.answerCallbackQuery(); return sendInvite(ctx); });
  bot.callbackQuery('menu:language', async ctx => { await ctx.answerCallbackQuery(); return sendLanguage(ctx); });
  bot.callbackQuery(/^lang:(am|en|om)$/, async ctx => {
    const user = await userFor(ctx);
    const updated = await users.updatePreferences(user.id, { language: ctx.match[1] });
    await ctx.answerCallbackQuery();
    const t = texts(updated.language, config.brandName);
    const lead = user.language_chosen ? t.languageSaved : t.welcome(ctx.from.first_name || '');
    if (config.publicUrl && !updated.banned) return sendPlay(ctx, updated, lead);
    await ctx.reply(lead);
    return showMenu(ctx, updated);
  });

  // Admin approve / reject buttons sent with deposit and withdrawal alerts.
  bot.callbackQuery(/^(dep|wd):(ok|no):(\d+)(?::(\d+))?$/, async ctx => {
    const role = await staff.roleForTelegramId(ctx.from.id);
    if (!staff.can(role, 'payments')) return ctx.answerCallbackQuery({ text: 'Admins only.', show_alert: true });
    const [, kind, action, rawId, rawCents] = ctx.match;
    const id = Number(rawId);
    // A button credits at most the amount written on it, and never more than the SMS proves.
    const amountCents = rawCents ? Number(rawCents) : undefined;
    const reviewer = `tg:${ctx.from.id}`;
    let label;
    try {
      if (kind === 'dep' && action === 'ok') label = `✅ Approved ${birr((await deposits.approveDeposit(id, { reviewer, role, amountCents, allowOver: false })).amount_cents)} Birr`;
      if (kind === 'dep' && action === 'no') { await deposits.rejectDeposit(id, { reviewer }); label = '❌ Rejected'; }
      if (kind === 'wd' && action === 'ok') { await withdrawals.markPaid(id, { reviewer }); label = '✅ Marked paid'; }
      if (kind === 'wd' && action === 'no') { await withdrawals.rejectWithdrawal(id, { reviewer }); label = '↩️ Rejected and refunded'; }
      await db.query('INSERT INTO audit_log (actor, action, details) VALUES ($1, $2, $3)',
        [reviewer, `${kind}.${action}`, JSON.stringify({ id, amountCents })]);
    } catch (error) {
      return ctx.answerCallbackQuery({ text: error.message, show_alert: true });
    }
    await ctx.answerCallbackQuery({ text: label });
    const original = ctx.callbackQuery.message && ctx.callbackQuery.message.text;
    if (original) await ctx.editMessageText(`${original}\n\n${label} by ${ctx.from.first_name}`).catch(() => {});
  });

  bot.on('message:text', async ctx => {
    if (ctx.chat.type !== 'private') return;
    const user = await userFor(ctx);
    return showMenu(ctx, user);
  });

  bot.catch(error => console.error('[bot]', error.error || error));

  notifyModule.install({
    user: (telegramId, text) => bot.api.sendMessage(telegramId, text),
    admins: async (text, buttons) => {
      const reply_markup = buttons
        ? { inline_keyboard: buttons.map(row => row.map(b => ({ text: b.text, callback_data: b.data }))) }
        : undefined;
      for (const id of await staff.paymentRecipients()) {
        await bot.api.sendMessage(id, text, { reply_markup }).catch(e => console.error('[notify admin]', e.message));
      }
    },
    owners: async text => {
      for (const id of config.adminTelegramIds) {
        await bot.api.sendMessage(id, text).catch(e => console.error('[notify owner]', e.message));
      }
    }
  });

  /** Sends a message to every non-banned player, about 20 per second (under Telegram's limit). */
  async function broadcast(text) {
    const { rows } = await db.query('SELECT telegram_id FROM users WHERE NOT banned ORDER BY id');
    (async () => {
      let sent = 0;
      let failed = 0;
      for (const { telegram_id: id } of rows) {
        try { await bot.api.sendMessage(id, text); sent++; } catch { failed++; }
        await new Promise(r => setTimeout(r, 50));
      }
      notifyModule.toAdmins(`📣 Broadcast finished: ${sent} sent, ${failed} failed.`);
    })();
    return { queued: rows.length };
  }

  /**
   * Connects the bot to Telegram. Never throws: if Telegram is unreachable or the token is wrong, the game
   * and the mini app keep running and the bot retries every 30 seconds.
   */
  // Telegram allows only A-Z, a-z, 0-9, _ and - in the webhook secret, and generated secrets
  // (for example Render's) can contain + / =. Send a hex digest of the configured secret instead.
  const telegramSecret = crypto.createHash('sha256').update(String(config.webhookSecret)).digest('hex');

  function launch(app) {
    const production = config.publicUrl && config.env === 'production';
    const path = '/telegram/webhook';
    if (production) app.post(path, webhookCallback(bot, 'express', { secretToken: telegramSecret }));
    const connect = async () => {
      try {
        await connectOnce(production, path);
      } catch (error) {
        console.error(`[bot] could not connect to Telegram (${error.message}); retrying in 30 s`);
        setTimeout(connect, 30000).unref();
      }
    };
    connect();
  }

  async function connectOnce(production, path) {
    await bot.init();
    if (!config.botUsername) config.botUsername = bot.botInfo.username;
    const reported = Boolean(bot.botInfo.has_main_web_app);
    config.mainWebApp = reported || config.mainWebAppForced;
    console.log(`[bot] @${bot.botInfo.username}: Telegram reports Main Mini App ${reported ? 'on' : 'off'}`
      + `${config.mainWebAppForced ? ' (MAIN_MINI_APP=true)' : ''}; invite links open the ${config.mainWebApp ? 'game' : 'chat'}`);
    const commands = [
      { command: 'play', description: 'Play Bingo' },
      { command: 'balance', description: 'Balance' },
      { command: 'deposit', description: 'Deposit' },
      { command: 'withdraw', description: 'Withdraw' },
      { command: 'invite', description: 'Invite friends' },
      { command: 'language', description: 'Language' }
    ];
    await bot.api.setMyCommands(commands).catch(e => console.error('[bot] setMyCommands', e.message));
    // Owners also see /admin in their own chat's command menu.
    for (const chat_id of config.adminTelegramIds) {
      await bot.api.setMyCommands([{ command: 'admin', description: 'Owner dashboard' }, ...commands], { scope: { type: 'chat', chat_id } })
        .catch(e => console.error('[bot] setMyCommands owner', e.message));
    }
    // What a new visitor sees in the empty chat before pressing Start, and on the bot's profile.
    const descriptions = {
      '': [`🏠 ${config.brandName} Bingo · live Bingo with real players.\n\nPress START, then ▶️ PLAY.\nSTART ይጫኑ፣ ከዚያ ▶️ PLAY ይጫኑ።`, `▶️ ${config.brandName} Bingo · Tap Open / PLAY to start`],
      am: [`🏠 ${config.brandName} ቢንጎ · ከእውነተኛ ተጫዋቾች ጋር የቀጥታ ቢንጎ።\n\nSTART ይጫኑ፣ ከዚያ ▶️ PLAY ይጫኑ።`, `▶️ ${config.brandName} ቢንጎ · ለመጀመር PLAY ይጫኑ`],
      en: [`🏠 ${config.brandName} Bingo · live Bingo with real players.\n\nPress START, then ▶️ PLAY.`, `▶️ ${config.brandName} Bingo · Tap Open / PLAY to start`],
      om: [`🏠 ${config.brandName} Bingoo · taphattoota dhugaa wajjin.\n\nSTART tuqaa, sana booda ▶️ PLAY tuqaa.`, `▶️ ${config.brandName} Bingoo · jalqabuuf PLAY tuqaa`]
    };
    for (const [language_code, [description, short_description]] of Object.entries(descriptions)) {
      const lang = language_code ? { language_code } : {};
      await bot.api.setMyDescription(description, lang).catch(e => console.error('[bot] setMyDescription', e.message));
      await bot.api.setMyShortDescription(short_description, lang).catch(e => console.error('[bot] setMyShortDescription', e.message));
    }
    if (config.publicUrl) {
      await bot.api.setChatMenuButton({
        menu_button: { type: 'web_app', text: '▶️ PLAY', web_app: { url: `${config.publicUrl}/` } }
      }).catch(e => console.error('[bot] setChatMenuButton', e.message));
    }
    if (production) {
      await bot.api.setWebhook(`${config.publicUrl}${path}`, {
        secret_token: telegramSecret,
        allowed_updates: ['message', 'callback_query']
      });
      console.log('[bot] webhook set');
    } else {
      await bot.api.deleteWebhook().catch(() => {});
      bot.start({ allowed_updates: ['message', 'callback_query'] }).catch(e => console.error('[bot] polling stopped', e.message));
      console.log('[bot] long polling');
    }
  }

  return { bot, launch, broadcast };
}

module.exports = { createBot };
