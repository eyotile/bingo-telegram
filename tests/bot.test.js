'use strict';

const { db, resetDb, createUser, balances } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBot } = require('../server/bot');
const deposits = require('../server/services/deposits');

let telegram;
const calls = [];
let updateId = 1;

function from(id, extra = {}) {
  return { id, is_bot: false, first_name: `User${id}`, language_code: 'en', ...extra };
}

function message(userId, fields) {
  return {
    update_id: updateId++,
    message: { message_id: updateId, date: Math.floor(Date.now() / 1000), chat: { id: userId, type: 'private' }, from: from(userId), ...fields }
  };
}

function command(userId, text) {
  const cmd = text.split(' ')[0];
  return message(userId, { text, entities: [{ type: 'bot_command', offset: 0, length: cmd.length }] });
}

function callback(userId, data) {
  return {
    update_id: updateId++,
    callback_query: {
      id: String(updateId), from: from(userId), chat_instance: 'x', data,
      message: { message_id: 1, date: 0, chat: { id: userId, type: 'private' }, text: 'Deposit #1 waiting' }
    }
  };
}

const sentTexts = () => calls.filter(c => c.method === 'sendMessage');

test.before(() => {
  telegram = createBot();
  telegram.bot.botInfo = {
    id: 42, is_bot: true, first_name: 'Bingo', username: 'test_bingo_bot',
    can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false
  };
  // Intercept every Bot API call instead of sending it to Telegram.
  telegram.bot.api.config.use(async (prev, method, payload) => {
    calls.push({ method, payload });
    return { ok: true, result: method === 'sendMessage' ? { message_id: 1, date: 0, chat: { id: payload.chat_id, type: 'private' } } : true };
  });
});
test.beforeEach(async () => { calls.length = 0; await resetDb(); });
test.after(() => db.close());

test('/start with an invite code registers the player and asks for their phone', async () => {
  const inviter = await createUser(10);
  await telegram.bot.handleUpdate(command(1, `/start ${inviter.ref_code}`));
  const { rows } = await db.query('SELECT * FROM users WHERE telegram_id = 1');
  assert.equal(rows[0].referred_by, inviter.id);
  const ask = sentTexts().at(-1).payload;
  assert.match(ask.text, /share your phone/i);
  assert.equal(ask.reply_markup.keyboard[0][0].request_contact, true);
});

test('sharing your own contact saves the phone; someone else\'s is refused', async () => {
  await telegram.bot.handleUpdate(command(1, '/start'));
  await telegram.bot.handleUpdate(message(1, { contact: { phone_number: '+251911555666', first_name: 'X', user_id: 2 } }));
  assert.equal((await db.query('SELECT phone FROM users WHERE telegram_id = 1')).rows[0].phone, null);
  assert.match(sentTexts().at(-1).payload.text, /your own phone/i);

  await telegram.bot.handleUpdate(message(1, { contact: { phone_number: '0911555666', first_name: 'X', user_id: 1 } }));
  assert.equal((await db.query('SELECT phone FROM users WHERE telegram_id = 1')).rows[0].phone, '+251911555666');
  const menu = sentTexts().at(-1).payload;
  assert.match(menu.text, /Choose an option/);
  assert.ok(menu.reply_markup.inline_keyboard.flat().some(b => b.callback_data === 'menu:balance'));
});

test('balance and language buttons', async () => {
  await createUser(1, { main: 12345, bonus: 500 });
  await telegram.bot.handleUpdate(callback(1, 'menu:balance'));
  assert.match(sentTexts().at(-1).payload.text, /123\.45/);
  await telegram.bot.handleUpdate(callback(1, 'lang:am'));
  assert.equal((await db.query('SELECT language FROM users WHERE telegram_id = 1')).rows[0].language, 'am');
  assert.match(sentTexts().find(c => /ቋንቋ/.test(c.payload.text)).payload.text, /ቋንቋ ተቀይሯል/);
});

test('only admins can use the approve buttons', async () => {
  const u = await createUser(1);
  const d = await deposits.submitDeposit(u, { amountCents: 5000, text: 'CLJ7BOT001' });
  await telegram.bot.handleUpdate(callback(1, `dep:ok:${d.id}`));
  assert.equal((await balances(u.id)).main, 0);
  const denied = calls.find(c => c.method === 'answerCallbackQuery');
  assert.match(denied.payload.text, /Admins only/);

  await telegram.bot.handleUpdate(callback(999, `dep:ok:${d.id}`)); // 999 is in ADMIN_TELEGRAM_IDS
  assert.equal((await balances(u.id)).main, 5000);
  assert.ok(calls.some(c => c.method === 'editMessageText' && /Approved 50.00/.test(c.payload.text)));
  // Pressing it twice doesn't pay twice.
  await telegram.bot.handleUpdate(callback(999, `dep:ok:${d.id}`));
  assert.equal((await balances(u.id)).main, 5000);
});
