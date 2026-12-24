'use strict';

const { db, resetDb, createUser, balances, assertLedgerConsistent } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const deposits = require('../server/services/deposits');
const withdrawals = require('../server/services/withdrawals');
const notify = require('../server/notify');
const { updateSettings } = require('../server/settings');

const sent = [];
notify.install({
  user: async (telegramId, text) => sent.push({ to: telegramId, text }),
  admins: async (text, buttons) => sent.push({ to: 'admins', text, buttons })
});

const sms = (amount, txn) =>
  `You have received ETB ${amount} from Abebe Kebede(2519****1234) on 19/12/2026 18:20:11. Your transaction number is ${txn}. Your current balance is ETB 9,999.00.`;

test.beforeEach(async () => { sent.length = 0; await resetDb(); });
test.after(() => db.close());

test('deposit submitted first, approved automatically when the SMS arrives', async () => {
  const u = await createUser(1);
  const d = await deposits.submitDeposit(u, { amountCents: 10000, text: 'CLJ7ABC12X' });
  assert.equal(d.status, 'pending');
  assert.ok(sent.some(m => m.to === 'admins' && m.text.includes('waiting')));

  const r = await deposits.receiveSms({ sender: '127', body: sms('100.00', 'CLJ7ABC12X') });
  assert.equal(r.matched, true);
  assert.equal((await balances(u.id)).main, 10000);
  assert.ok(sent.some(m => m.to === 1 && m.text.startsWith('✅') && m.text.includes('100.00')), 'player told, in their language');
  await assertLedgerConsistent(assert);
});

test('SMS first, then the player pastes the whole SMS: approved for the SMS amount', async () => {
  const u = await createUser(1);
  await deposits.receiveSms({ sender: '127', body: sms('1,250.00', 'CLJ7ABC12Y') });
  // The player typed the wrong amount; the SMS amount is what the house actually received.
  const d = await deposits.submitDeposit(u, { amountCents: 200000, text: sms('1,250.00', 'CLJ7ABC12Y') });
  assert.equal(d.status, 'approved');
  assert.equal(d.amount_cents, 125000);
  assert.match(d.note, /SMS says 1250.00/);
  assert.equal((await balances(u.id)).main, 125000);
});

test('a transaction ID can only be used once', async () => {
  const u = await createUser(1);
  const v = await createUser(2);
  await deposits.receiveSms({ sender: '127', body: sms('100.00', 'CLJ7ABC12Z') });
  await deposits.submitDeposit(u, { amountCents: 10000, text: 'CLJ7ABC12Z' });
  await assert.rejects(deposits.submitDeposit(v, { amountCents: 10000, text: 'CLJ7ABC12Z' }), { code: 'DUPLICATE' });
  const again = await deposits.receiveSms({ sender: '127', body: sms('100.00', 'CLJ7ABC12Z') });
  assert.equal(again.reason, 'duplicate');
  assert.equal((await balances(v.id)).main, 0);
});

test('SMS from an unknown sender or a non-payment SMS approves nothing', async () => {
  const u = await createUser(1);
  await deposits.submitDeposit(u, { amountCents: 10000, text: 'CLJ7ABC777' });
  assert.equal((await deposits.receiveSms({ sender: '+251911223344', body: sms('100.00', 'CLJ7ABC777') })).reason, 'sender_not_allowed');
  const notPayment = await deposits.receiveSms({ sender: '127', body: 'You have transferred ETB 100.00 to X. Your transaction number is CLJ7ABC777.' });
  assert.equal(notPayment.matched, false);
  assert.equal((await balances(u.id)).main, 0);
});

test('deposit validation: minimum and missing transaction ID', async () => {
  const u = await createUser(1);
  await assert.rejects(deposits.submitDeposit(u, { amountCents: 500, text: 'CLJ7ABC12X' }), { code: 'AMOUNT_MIN' });
  await assert.rejects(deposits.submitDeposit(u, { amountCents: 10000, text: 'sent it' }), { code: 'NO_TXN' });
  // A phone number pasted in place of the transaction ID is refused with its own message.
  await assert.rejects(deposits.submitDeposit(u, { amountCents: 10000, text: '0912345678' }), { code: 'TXN_PHONE' });
  await assert.rejects(deposits.submitDeposit(u, { amountCents: 10000, text: '+251 912 345 678' }), { code: 'TXN_PHONE' });
  await assert.rejects(deposits.submitDeposit(u, { amountCents: 10000, text: '2121331112' }), { code: 'TXN_PHONE' });
});

test('admin approve (with amount override) and reject', async () => {
  const u = await createUser(1);
  const d1 = await deposits.submitDeposit(u, { amountCents: 10000, text: 'CLJ7AAAA11' });
  const approved = await deposits.approveDeposit(d1.id, { amountCents: 9000, reviewer: 'test', role: 'owner' });
  assert.equal(approved.amount_cents, 9000);
  await assert.rejects(deposits.approveDeposit(d1.id, { reviewer: 'test', role: 'owner' }), { code: 'NOT_PENDING' });
  const d2 = await deposits.submitDeposit(u, { amountCents: 10000, text: 'CLJ7AAAA22' });
  await deposits.rejectDeposit(d2.id, { reviewer: 'test', note: 'No such payment' });
  assert.equal((await balances(u.id)).main, 9000);
  // An SMS arriving after an admin approval can't approve a second time.
  await deposits.receiveSms({ sender: '127', body: sms('100.00', 'CLJ7AAAA11') });
  assert.equal((await balances(u.id)).main, 9000);
  await assertLedgerConsistent(assert);
});

test('referral bonus is paid once, on the friend\'s first deposit, and not to agents', async () => {
  const inviter = await createUser(10);
  const agent = await createUser(11, { isAgent: true, agentRate: 10 });
  const friend = await createUser(1, { referredBy: inviter.id });
  const agentFriend = await createUser(2, { referredBy: agent.id });
  await deposits.manualDeposit(friend.id, { amountCents: 5000, reviewer: 'test' });
  await deposits.manualDeposit(friend.id, { amountCents: 5000, reviewer: 'test' });
  await deposits.manualDeposit(agentFriend.id, { amountCents: 5000, reviewer: 'test' });
  assert.deepEqual(await balances(inviter.id), { main: 0, bonus: 1000 });
  assert.deepEqual(await balances(agent.id), { main: 0, bonus: 0 });
  await assertLedgerConsistent(assert);
});

async function playedGames(user, count, fromBonus = 0) {
  for (let i = 0; i < count; i++) {
    const { rows } = await db.query(
      `INSERT INTO rounds (room_id, status, mode, patterns, stake_cents, seed_hash) VALUES (1, 'finished', 'easy', '{}', 500, 'x') RETURNING id`
    );
    await db.query(
      `INSERT INTO bets (round_id, user_id, card_id, amount_cents, from_bonus_cents, status) VALUES ($1, $2, 1, 500, $3, 'lost')`,
      [rows[0].id, user.id, fromBonus]
    );
  }
}

test('withdrawal rules: deposit first, minimum games, minimum amount, one at a time', async () => {
  const u = await createUser(1, { main: 20000 });
  const req = { amountCents: 6000, method: 'telebirr', account: '0911223344' };
  await assert.rejects(withdrawals.requestWithdrawal(u, req), { code: 'NO_DEPOSIT' });
  await deposits.manualDeposit(u.id, { amountCents: 1000, reviewer: 'test' });
  // Games played only with bonus money don't count.
  await playedGames(u, 3, 500);
  await assert.rejects(withdrawals.requestWithdrawal(u, req), { code: 'GAMES' });
  await playedGames(u, 3);
  await assert.rejects(withdrawals.requestWithdrawal(u, { ...req, amountCents: 100 }), { code: 'AMOUNT_MIN' });
  await assert.rejects(withdrawals.requestWithdrawal(u, { ...req, method: 'paypal' }), { code: 'METHOD' });
  await assert.rejects(withdrawals.requestWithdrawal(u, { ...req, account: 'abc' }), { code: 'ACCOUNT' });
  await assert.rejects(withdrawals.requestWithdrawal(u, { ...req, amountCents: 500000 }), { code: 'FUNDS' });

  const w = await withdrawals.requestWithdrawal(u, req);
  assert.equal((await balances(u.id)).main, 21000 - 6000);
  assert.ok(sent.some(m => m.to === 'admins' && m.buttons));
  await assert.rejects(withdrawals.requestWithdrawal(u, req), { code: 'PENDING' });

  await withdrawals.rejectWithdrawal(w.id, { reviewer: 'test', note: 'Wrong number' });
  assert.equal((await balances(u.id)).main, 21000);
  const w2 = await withdrawals.requestWithdrawal(u, req);
  await withdrawals.markPaid(w2.id, { reviewer: 'test' });
  await assert.rejects(withdrawals.markPaid(w2.id, { reviewer: 'test' }), { code: 'NOT_PENDING' });
  assert.equal((await balances(u.id)).main, 15000);
  await assertLedgerConsistent(assert);
});

test('bonus balance can be played but not withdrawn', async () => {
  const u = await createUser(1, { bonus: 50000 });
  await deposits.manualDeposit(u.id, { amountCents: 1000, reviewer: 'test' });
  await playedGames(u, 3);
  await assert.rejects(
    withdrawals.requestWithdrawal(u, { amountCents: 6000, method: 'cbe', account: '1000123456789' }),
    { code: 'FUNDS' }
  );
});

test('settings can change withdrawal rules and SMS patterns', async () => {
  await updateSettings({ minGamesBeforeWithdraw: 0, requireDepositBeforeWithdraw: false });
  const u = await createUser(1, { main: 10000 });
  await withdrawals.requestWithdrawal(u, { amountCents: 5000, method: 'awash', account: '01320123456' });
  await assert.rejects(updateSettings({ smsTxnPattern: '([' }), /Invalid regular expression/);
  await assert.rejects(updateSettings({ nope: 1 }), /Unknown setting/);
});
