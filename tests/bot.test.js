'use strict';

const { db, resetDb, createUser, balances, assertLedgerConsistent } = require('./helpers');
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
  // A new player chooses a language first, asked in all three languages.
  const picker = sentTexts().at(-1).payload;
  assert.match(picker.text, /ቋንቋ ይምረጡ · Choose your language · Afaan filadhaa/);
  assert.deepEqual(picker.reply_markup.inline_keyboard.flat().map(b => b.callback_data), ['lang:am', 'lang:en', 'lang:om']);

  await telegram.bot.handleUpdate(callback(1, 'lang:en'));
  const after = (await db.query('SELECT language, language_chosen FROM users WHERE telegram_id = 1')).rows[0];
  assert.deepEqual(after, { language: 'en', language_chosen: true });
  assert.ok(sentTexts().some(c => /Welcome to/.test(c.payload.text)));
  const ask = sentTexts().at(-1).payload;
  assert.match(ask.text, /share your phone/i);
  assert.match(ask.text, /10\.00 Birr welcome bonus/);
  assert.equal(ask.reply_markup.keyboard[0][0].request_contact, true);

  // Once the language is set, /start goes straight to the welcome and the menu.
  const before = sentTexts().length;
  await telegram.bot.handleUpdate(command(1, '/start'));
  assert.ok(!sentTexts().slice(before).some(c => /Choose your language/.test(c.payload.text)));
});

test('sharing a phone pays the welcome bonus once per account and once per phone number', async () => {
  await telegram.bot.handleUpdate(command(1, '/start'));
  await telegram.bot.handleUpdate(callback(1, 'lang:en'));
  await telegram.bot.handleUpdate(message(1, { contact: { phone_number: '0911555666', first_name: 'X', user_id: 1 } }));
  const first = (await db.query('SELECT id, bonus_cents, main_cents FROM users WHERE telegram_id = 1')).rows[0];
  assert.equal(first.bonus_cents, 1000);
  assert.equal(first.main_cents, 0);
  assert.ok(sentTexts().some(c => /10\.00 Birr welcome bonus was added/.test(c.payload.text)));

  // Sharing again pays nothing more.
  await telegram.bot.handleUpdate(message(1, { contact: { phone_number: '0911555666', first_name: 'X', user_id: 1 } }));
  assert.equal((await balances(first.id)).bonus, 1000);

  // Another Telegram account with the same number gets nothing.
  await telegram.bot.handleUpdate(command(2, '/start'));
  await telegram.bot.handleUpdate(message(2, { contact: { phone_number: '+251 911 555 666', first_name: 'Y', user_id: 2 } }));
  assert.equal((await db.query('SELECT bonus_cents FROM users WHERE telegram_id = 2')).rows[0].bonus_cents, 0);

  const { rows } = await db.query("SELECT COUNT(*)::int AS n FROM ledger WHERE kind = 'welcome_bonus'");
  assert.equal(rows[0].n, 1);
  await assertLedgerConsistent(assert);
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

test('with the mini app online, /start is one Play button and the chat asks nothing', async t => {
  const { config } = require('../server/config');
  const saved = config.publicUrl;
  config.publicUrl = 'https://bingo.example';
  t.after(() => { config.publicUrl = saved; });
  const inviter = await createUser(10);

  await telegram.bot.handleUpdate(command(1, `/start ${inviter.ref_code}`));
  assert.equal((await db.query('SELECT referred_by FROM users WHERE telegram_id = 1')).rows[0].referred_by, inviter.id);
  assert.equal(sentTexts().length, 1);
  const first = sentTexts()[0].payload;
  assert.match(first.text, /Tap to play/);
  const [button] = first.reply_markup.inline_keyboard.flat();
  assert.ok(button.web_app.url.startsWith('https://bingo.example'));
  assert.ok(!sentTexts().some(c => /Choose your language/.test(c.payload.text)));

  // A contact shared in the chat still pays the bonus once, then points back to Play.
  await telegram.bot.handleUpdate(message(1, { contact: { phone_number: '0911555666', first_name: 'X', user_id: 1 } }));
  const last = sentTexts().at(-1).payload;
  assert.match(last.text, /welcome bonus was added/);
  assert.ok(last.reply_markup.inline_keyboard.flat()[0].web_app);

  // /play gives the button even before a phone is saved.
  calls.length = 0;
  await telegram.bot.handleUpdate(command(2, '/play'));
  assert.ok(sentTexts().at(-1).payload.reply_markup.inline_keyboard.flat()[0].web_app);
});

test('/admin opens the dashboard for the owner only', async t => {
  const { config } = require('../server/config');
  const saved = config.publicUrl;
  config.publicUrl = 'https://bingo.example';
  t.after(() => { config.publicUrl = saved; });

  await telegram.bot.handleUpdate(command(999, '/admin')); // 999 is in ADMIN_TELEGRAM_IDS
  const owner = sentTexts().at(-1).payload;
  assert.match(owner.text, /Owner dashboard/);
  assert.equal(owner.reply_markup.inline_keyboard.flat()[0].web_app.url, 'https://bingo.example/#/admin');

  await telegram.bot.handleUpdate(command(5, '/admin'));
  const player = sentTexts().at(-1).payload;
  assert.doesNotMatch(player.text, /dashboard/i);
  assert.ok(!player.reply_markup.inline_keyboard.flat()[0].web_app.url.includes('admin'));
});
