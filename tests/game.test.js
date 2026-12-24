'use strict';

const { db, resetDb, createUser, balances, totalMoney, assertLedgerConsistent, recorder, quietLog, playToEnd } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const { RoomEngine } = require('../server/game/RoomEngine');
const { GameManager } = require('../server/game/GameManager');
const { getCard, claimStatus } = require('../server/game/bingo');

const EASY_ROOM = 1;   // 5 Birr
const STRICT_ROOM = 3; // 20 Birr

/** An engine whose timers never fire: the test drives every step. */
function manualEngine(roomId, rec, opts = {}) {
  const engine = new RoomEngine(roomId, { emitter: rec.emitter, log: quietLog, ...opts });
  engine.schedule = () => {};
  return engine;
}

async function feeOf(roundId) {
  const { rows } = await db.query('SELECT * FROM rounds WHERE id = $1', [roundId]);
  return rows[0];
}

/** The numbers on a cartela that have been called: what a player who ticks everything has ticked. */
const ticked = (engine, cardId) => getCard(cardId).flat().filter(n => engine.round.called.includes(n));

test.beforeEach(resetDb);
test.after(() => db.close());

test('full round: players who tick and press BINGO are paid; money is conserved', async () => {
  const a = await createUser(1, { main: 10000 });
  const b = await createUser(2, { main: 5000, bonus: 300 });
  const rec = recorder();
  const engine = manualEngine(EASY_ROOM, rec);
  await engine.start();
  const before = await totalMoney();

  await engine.selectCard(a, 1);
  await engine.selectCard(a, 2);
  await engine.selectCard(b, 3);
  // Bonus is spent first: b had 3.00 bonus, the 5.00 stake takes all of it plus 2.00 main.
  assert.deepEqual(await balances(b.id), { main: 4800, bonus: 0 });

  await engine.run(() => engine.closeSelection());
  assert.equal(engine.round.status, 'playing');
  assert.equal(engine.round.potCents, 1500);

  await playToEnd(engine);
  assert.equal(engine.round.status, 'finished');
  const round = await feeOf(engine.round.id);
  assert.equal(round.status, 'finished');
  assert.ok(round.seed, 'seed is revealed after the round');

  const result = rec.of('round_result')[0].data;
  assert.ok(result.winners.length >= 1);
  const paid = result.winners.reduce((sum, w) => sum + w.prizeCents, 0);
  assert.equal(paid + Number(round.fee_cents), 1500, 'prize + house fee = pot');
  assert.equal(await totalMoney(), before - Number(round.fee_cents), 'only the house fee leaves player wallets');

  // Every winner really has a completed line using the last called number.
  const called = new Set(round.called);
  for (const w of result.winners) {
    assert.equal(claimStatus(getCard(w.cardId), called, round.called[round.called.length - 1], round.patterns).status, 'fresh');
  }
  const bets = (await db.query('SELECT status FROM bets WHERE round_id = $1', [round.id])).rows.map(r => r.status);
  assert.ok(bets.every(s => s === 'won' || s === 'lost'));
  await assertLedgerConsistent(assert);
});

test('selection rules: taken, max cards, funds, deselect refund, closed', async () => {
  const a = await createUser(1, { main: 3000 });
  const b = await createUser(2, { main: 400 });
  const rec = recorder();
  const engine = manualEngine(EASY_ROOM, rec);
  await engine.start();

  await engine.selectCard(a, 10);
  await assert.rejects(engine.selectCard(b, 10), { code: 'TAKEN' });
  await assert.rejects(engine.selectCard(a, 10), { code: 'ALREADY_YOURS' });
  await assert.rejects(engine.selectCard(b, 11), { code: 'INSUFFICIENT_FUNDS' });
  await assert.rejects(engine.selectCard(a, 999), { code: 'BAD_CARD' });
  await engine.selectCard(a, 11);
  await engine.selectCard(a, 12);
  await engine.selectCard(a, 13);
  await assert.rejects(engine.selectCard(a, 14), { code: 'MAX_CARDS' });
  assert.equal((await balances(a.id)).main, 1000);

  await engine.deselectCard(a, 13);
  assert.equal((await balances(a.id)).main, 1500);
  await assert.rejects(engine.deselectCard(b, 12), { code: 'NOT_YOURS' });
  // A deselected cartela is free again for someone else.
  const c = await createUser(3, { main: 1000 });
  await engine.selectCard(c, 13);

  engine.round.selectingEndsAt = Date.now() - 1;
  await assert.rejects(engine.selectCard(c, 20), { code: 'SELECTION_CLOSED' });
  await assert.rejects(engine.deselectCard(a, 10), { code: 'SELECTION_CLOSED' });
  await new Promise(resolve => setTimeout(resolve, 1100));  // cards_update is sent at most once a second
  assert.deepEqual(rec.of('cards_update').at(-1).data.taken.sort((x, y) => x - y), [10, 11, 12, 13]);
  await assertLedgerConsistent(assert);
});

test('too few players: round is cancelled and everyone is refunded', async () => {
  const a = await createUser(1, { main: 2000, bonus: 100 });
  const rec = recorder();
  const engine = manualEngine(EASY_ROOM, rec);
  await engine.start();
  await engine.selectCard(a, 1);
  await engine.selectCard(a, 2); // two cards, but one player; min_players is 2
  await engine.run(() => engine.closeSelection());
  assert.equal(engine.round.status, 'cancelled');
  assert.equal(rec.of('round_cancelled')[0].data.reason, 'not_enough_players');
  assert.deepEqual(await balances(a.id), { main: 2000, bonus: 100 });
  await assertLedgerConsistent(assert);
});

/** Plays calls until `card` has a line that uses the last number. */
async function callUntilFresh(engine, cardId) {
  for (let i = 0; i < 75; i++) {
    await engine.run(() => engine.callNext());
    const called = engine.round.called;
    if (claimStatus(getCard(cardId), new Set(called), called.at(-1), engine.round.patterns).status === 'fresh') return;
  }
  throw new Error('card never completed');
}

async function strictSetup() {
  const a = await createUser(1, { main: 10000 });
  const b = await createUser(2, { main: 10000 });
  const rec = recorder();
  const engine = manualEngine(STRICT_ROOM, rec);
  await engine.start();
  await engine.selectCard(a, 1);
  await engine.selectCard(b, 2);
  await engine.run(() => engine.closeSelection());
  return { a, b, rec, engine };
}

test('the first BINGO pauses the game; nobody else calls BINGO in the window, so it wins alone', async () => {
  const { a, b, rec, engine } = await strictSetup();
  await callUntilFresh(engine, 1);
  const calls = engine.round.called.length;
  const res = await engine.claim(a, 1, ticked(engine, 1));
  assert.equal(res.status, 'accepted');
  // The claim window opens: the game pauses and the room is told.
  assert.equal(engine.round.status, 'playing');
  assert.ok(rec.of('claim_window')[0].data.endsAt > Date.now());
  await engine.run(() => engine.callNext());
  assert.equal(engine.round.called.length, calls, 'no new ball during the claim window');
  // The window closes: the round is paid.
  await engine.run(() => engine.settle());
  assert.equal(engine.round.status, 'finished');
  // Anyone pressing BINGO after that is told someone was first; nothing is disqualified.
  await assert.rejects(engine.claim(b, 2, ticked(engine, 2)), { code: 'ALREADY_WON' });
  const result = rec.of('round_result')[0].data;
  assert.deepEqual(result.winners.map(w => w.cardId), [1]);
  // pot 40.00, 20% fee → 32.00 prize
  assert.equal(result.winners[0].prizeCents, 3200);
  assert.equal((await balances(a.id)).main, 10000 - 2000 + 3200);
  await assertLedgerConsistent(assert);
});

/** Cartela and row pairs that share a number, so both rows can be completed by the same ball. */
function sharedRows(cardA) {
  const { CARD_IDS } = require('../server/game/bingo');
  const A = getCard(cardA);
  for (const id of CARD_IDS) {
    if (id === cardA) continue;
    const B = getCard(id);
    for (let ra = 0; ra < 5; ra++) for (let rb = 0; rb < 5; rb++) {
      const x = A[ra].find(n => n && B[rb].includes(n));
      if (x) return { cardB: id, rowA: A[ra].filter(Boolean), rowB: B[rb].filter(Boolean), x };
    }
  }
  throw new Error('no shared row');
}

/** Puts the rows first in the draw, so the shared number completes both on the same ball. */
function rigOrder(engine, { rowA, rowB, x }) {
  const first = [...new Set([...rowA, ...rowB].filter(n => n !== x)), x];
  engine.round.order = [...first, ...engine.round.order.filter(n => !first.includes(n))];
}

test('two valid BINGOs in the same claim window share the prize, whoever\'s phone was faster', async () => {
  const a = await createUser(1, { main: 10000 });
  const b = await createUser(2, { main: 10000 });
  const rec = recorder();
  const engine = manualEngine(STRICT_ROOM, rec);
  await engine.start();
  const shared = sharedRows(1);
  await engine.selectCard(a, 1);
  await engine.selectCard(b, shared.cardB);
  await engine.run(() => engine.closeSelection());
  rigOrder(engine, shared);
  while (engine.round.called.at(-1) !== shared.x) await engine.run(() => engine.callNext());
  assert.equal((await engine.claim(a, 1, ticked(engine, 1))).status, 'accepted');
  assert.equal((await engine.claim(b, shared.cardB, ticked(engine, shared.cardB))).status, 'accepted', 'the second phone is still in time');
  await engine.run(() => engine.settle());
  const result = rec.of('round_result')[0].data;
  assert.deepEqual(result.winners.map(w => w.cardId), [1, shared.cardB].sort((x, y) => x - y));
  assert.deepEqual(result.winners.map(w => w.prizeCents), [1600, 1600]);
  await assertLedgerConsistent(assert);
});

test('every call carries the server time, so phones can show it at the same moment', async () => {
  const { rec, engine } = await strictSetup();
  const before = Date.now();
  await engine.run(() => engine.callNext());
  const call = rec.of('number_called')[0].data;
  assert.ok(call.at >= before && call.at <= Date.now());
});

test('strict room: a false claim disqualifies the cartela', async () => {
  const { a, rec, engine } = await strictSetup();
  await engine.run(() => engine.callNext());
  const res = await engine.claim(a, 1, ticked(engine, 1));
  assert.equal(res.status, 'disqualified');
  assert.equal(res.reason, 'no_bingo');
  assert.equal(rec.of('card_disqualified')[0].to, `user:${a.id}`);
  await assert.rejects(engine.claim(a, 1, []), { code: 'DISQUALIFIED' });
  const bet = (await db.query('SELECT status FROM bets WHERE card_id = 1')).rows[0];
  assert.equal(bet.status, 'disqualified');
});

test('a line counts only until the next number is called (with a short grace for slow phones)', async () => {
  const { a, rec, engine } = await strictSetup();
  await callUntilFresh(engine, 1);
  // The player didn't press before the next number. If BINGO reaches the server within the grace period
  // after that call, it still counts for the line completed by the number before.
  const isFresh = () => claimStatus(getCard(1), new Set(engine.round.called), engine.round.called.at(-1), engine.round.patterns).status === 'fresh';
  await engine.run(() => engine.callNext());
  if (!isFresh()) {
    engine.round.lastCallAt = Date.now() - 3000; // grace over: the line was let pass
    const late = await engine.claim(a, 1, ticked(engine, 1));
    assert.equal(late.status, 'late');
    // A missed line costs nothing: the cartela keeps playing.
    assert.equal(engine.round.cards.get(1).disqualified, false);
    assert.equal(rec.of('card_disqualified').length, 0);
    engine.round.lastCallAt = Date.now(); // the same press, but right after the next call
  }
  const res = await engine.claim(a, 1, ticked(engine, 1));
  assert.equal(res.status, 'accepted');
  await engine.run(() => engine.settle());
  assert.deepEqual(rec.of('round_result')[0].data.winners.map(w => w.cardId), [1]);
  await assertLedgerConsistent(assert);
});

test('a line missed for two numbers is late even within the grace period', async () => {
  const { a, engine } = await strictSetup();
  await callUntilFresh(engine, 1);
  const lineDone = engine.round.called.length;
  const isFresh = () => claimStatus(getCard(1), new Set(engine.round.called), engine.round.called.at(-1), engine.round.patterns).status === 'fresh';
  while (engine.round.called.length < lineDone + 2 || isFresh()) await engine.run(() => engine.callNext());
  // Was any line of the cartela completed by the number before the newest one? Then this case doesn't apply.
  const before = engine.round.called.slice(0, -1);
  if (claimStatus(getCard(1), new Set(before), before.at(-1), engine.round.patterns).status === 'fresh') return;
  engine.round.lastCallAt = Date.now();
  assert.equal((await engine.claim(a, 1, ticked(engine, 1))).status, 'late');
});

test('nothing is claimed automatically: without a BINGO the round runs out of balls and is refunded', async () => {
  const a = await createUser(1, { main: 5000 });
  const b = await createUser(2, { main: 5000 });
  const rec = recorder();
  const engine = manualEngine(EASY_ROOM, rec);
  await engine.start();
  await engine.selectCard(a, 1);
  await engine.selectCard(b, 2);
  await engine.run(() => engine.closeSelection());
  await playToEnd(engine, { claim: false });
  assert.equal(engine.round.called.length, 75, 'every ball was called, no automatic winner');
  assert.equal(rec.of('round_result').length, 0);
  assert.equal(rec.of('round_cancelled')[0].data.reason, 'no_winner');
  assert.deepEqual(await balances(a.id), { main: 5000, bonus: 0 });
  assert.deepEqual(await balances(b.id), { main: 5000, bonus: 0 });
  await assertLedgerConsistent(assert);
});

test('only ticked numbers count: a line with an unticked number is not a BINGO', async () => {
  const { a, b, engine } = await strictSetup();
  await callUntilFresh(engine, 1);
  await assert.rejects(engine.claim(a, 1), { code: 'BAD_MARKS' }); // no ticks sent at all
  const called = new Set(engine.round.called);
  // One ticked number can't make a line, even though the player's cartela has a complete one.
  const res = await engine.claim(a, 1, ticked(engine, 1).slice(0, 1));
  assert.equal(res.status, 'disqualified');
  assert.equal(res.reason, 'no_bingo');
  // Ticking numbers that were never called doesn't help either.
  const uncalled = getCard(2).flat().filter(n => n && !called.has(n));
  const res2 = await engine.claim(b, 2, uncalled);
  assert.equal(res2.status, 'disqualified');
});

test('one BINGO button checks all the player\'s cartelas', async () => {
  const a = await createUser(1, { main: 10000 });
  const b = await createUser(2, { main: 10000 });
  const rec = recorder();
  const engine = manualEngine(STRICT_ROOM, rec);
  await engine.start();
  await engine.selectCard(a, 1);
  await engine.selectCard(a, 2);
  await engine.selectCard(b, 3);
  await engine.run(() => engine.closeSelection());
  await callUntilFresh(engine, 2);
  const res = await engine.claimCards(a, { 1: ticked(engine, 1), 2: ticked(engine, 2) });
  assert.equal(res.status, 'accepted');
  assert.ok(res.cardIds.includes(2));
  assert.ok(engine.round.claims.has(2));
  await engine.run(() => engine.settle());
  assert.ok(rec.of('round_result')[0].data.winners.some(w => w.cardId === 2));
  await assertLedgerConsistent(assert);
});

test('a false BINGO from the one button takes all the player\'s cartelas out of the round', async () => {
  const a = await createUser(1, { main: 10000 });
  const b = await createUser(2, { main: 10000 });
  const rec = recorder();
  const engine = manualEngine(STRICT_ROOM, rec);
  await engine.start();
  await engine.selectCard(a, 1);
  await engine.selectCard(a, 2);
  await engine.selectCard(b, 3);
  await engine.run(() => engine.closeSelection());
  await engine.run(() => engine.callNext());
  const res = await engine.claimCards(a, { 1: ticked(engine, 1), 2: ticked(engine, 2) });
  assert.equal(res.status, 'disqualified');
  assert.deepEqual(res.cardIds.sort(), [1, 2]);
  assert.equal(rec.of('card_disqualified').length, 2);
  const { rows } = await db.query(`SELECT card_id, status FROM bets WHERE user_id = $1 ORDER BY card_id`, [a.id]);
  assert.deepEqual(rows.map(r => r.status), ['disqualified', 'disqualified']);
  assert.equal(engine.round.cards.get(3).disqualified, false, 'the other player is not affected');
  await assert.rejects(engine.claimCards(a, {}), { code: 'DISQUALIFIED' });
  await assert.rejects(engine.claimCards(a, [1]), { code: 'BAD_MARKS' });
});

test('Auto players: the server calls BINGO for them when the number shows', async () => {
  const a = await createUser(1, { main: 10000 });
  const b = await createUser(2, { main: 10000 });
  const rec = recorder();
  const engine = manualEngine(STRICT_ROOM, rec, { autoDelayMs: 5 });
  await engine.start();
  const mine = await engine.setAutoClaim(a, true);
  assert.equal(mine.autoClaim, true);
  await engine.selectCard(a, 1);
  await engine.selectCard(b, 2);
  await engine.run(() => engine.closeSelection());
  const bet = (await db.query('SELECT auto_claim FROM bets WHERE card_id = 1')).rows[0];
  assert.equal(bet.auto_claim, true);
  await callUntilFresh(engine, 1);
  await new Promise(resolve => setTimeout(resolve, 30));
  await engine.run(async () => {});
  assert.ok(engine.round.claims.has(1), 'claimed without pressing BINGO');
  assert.deepEqual(rec.of('auto_bingo')[0].data.cardIds, [1]);
  assert.equal(rec.of('auto_bingo')[0].to, `user:${a.id}`);
  assert.ok(rec.of('claim_window').length);
  await engine.run(() => engine.settle());
  assert.deepEqual(rec.of('round_result')[0].data.winners.map(w => w.cardId), [1]);
  // Switching back to Manual stops it.
  assert.equal((await engine.setAutoClaim(a, false)).autoClaim, false);
  engine.stop();
  await assertLedgerConsistent(assert);
});

test('ties split the prize equally; leftover santim stays with the house', async () => {
  const a = await createUser(1, { main: 10000 });
  const b = await createUser(2, { main: 10000 });
  const c = await createUser(3, { main: 10000 });
  const rec = recorder();
  const engine = manualEngine(EASY_ROOM, rec);
  await engine.start();
  for (const [u, card] of [[a, 1], [b, 2], [c, 3]]) await engine.selectCard(u, card);
  await engine.run(() => engine.closeSelection());
  await engine.run(() => engine.callNext());
  // Simulate three cartelas completing on the same ball.
  engine.round.claims = new Set([1, 2, 3]);
  await engine.run(() => engine.settle());
  // pot 15.00, 20% fee → prize 12.00, 4.00 each
  const result = rec.of('round_result')[0].data;
  assert.deepEqual(result.winners.map(w => w.prizeCents), [400, 400, 400]);

  // With a prize that doesn't divide evenly the remainder goes to the house.
  const engine2 = manualEngine(EASY_ROOM, recorder());
  await engine2.start();
  await engine2.selectCard(a, 5);
  await engine2.selectCard(b, 6);
  await engine2.selectCard(c, 7);
  await engine2.run(() => engine2.closeSelection());
  engine2.round.prizeCents = 1001;
  await engine2.run(() => engine2.callNext());
  engine2.round.claims = new Set([5, 6, 7]);
  await engine2.run(() => engine2.settle());
  const round = await feeOf(engine2.round.id);
  assert.equal(Number(round.fee_cents), 1500 - 333 * 3);
  await assertLedgerConsistent(assert);
});

test('agents earn their share of the house fee from referred players', async () => {
  const agent = await createUser(50, { isAgent: true, agentRate: 25 });
  const a = await createUser(1, { main: 5000, referredBy: agent.id });
  const b = await createUser(2, { main: 5000 });
  const engine = manualEngine(EASY_ROOM, recorder());
  await engine.start();
  await engine.selectCard(a, 1);
  await engine.selectCard(b, 2);
  await engine.run(() => engine.closeSelection());
  await playToEnd(engine);
  const round = await feeOf(engine.round.id);
  // a staked half the pot, so the agent gets 25% of half the fee.
  const expected = Math.floor((Number(round.fee_cents) * 500 * 25) / (1000 * 100));
  assert.equal((await balances(agent.id)).main, expected);
  await assertLedgerConsistent(assert);
});

test('restart recovery refunds rounds that were left open', async () => {
  const a = await createUser(1, { main: 5000, bonus: 200 });
  const b = await createUser(2, { main: 5000 });
  const engine = manualEngine(EASY_ROOM, recorder());
  await engine.start();
  await engine.selectCard(a, 1);
  await engine.selectCard(b, 2);
  await engine.run(() => engine.closeSelection());
  await engine.run(() => engine.callNext());
  engine.stop(); // simulate a crash mid-game

  const manager = new GameManager({ emitter: recorder().emitter, log: quietLog });
  assert.equal(await manager.recoverInterruptedRounds(), 1);
  assert.deepEqual(await balances(a.id), { main: 5000, bonus: 200 });
  assert.deepEqual(await balances(b.id), { main: 5000, bonus: 0 });
  const round = await feeOf(engine.round.id);
  assert.equal(round.status, 'cancelled');
  assert.equal(round.cancel_reason, 'server_restart');
  await assertLedgerConsistent(assert);
});

test('the draw order is fixed before selection and matches the published commitment', async () => {
  const a = await createUser(1, { main: 5000 });
  const b = await createUser(2, { main: 5000 });
  const rec = recorder();
  const engine = manualEngine(EASY_ROOM, rec, { seedFn: () => 'a'.repeat(64) });
  await engine.start();
  const published = rec.of('room_state')[0].data.round.seedHash;
  await engine.selectCard(a, 1);
  await engine.selectCard(b, 2);
  await engine.run(() => engine.closeSelection());
  await playToEnd(engine);
  const fairness = require('../server/game/fairness');
  const round = await feeOf(engine.round.id);
  assert.equal(fairness.commitment(round.seed), published);
  const order = fairness.drawOrder(round.seed, round.id);
  assert.deepEqual(round.called, order.slice(0, round.called.length));
});

test('purchases run in parallel: one owner per cartela, limits hold, closing waits for them', async () => {
  const rec = recorder();
  const engine = manualEngine(EASY_ROOM, rec);
  await engine.start();
  const players = [];
  for (let i = 0; i < 30; i++) players.push(await createUser(100 + i, { main: 2000 }));
  const poor = await createUser(200, { main: 100 });

  // 30 players race for cartelas 1-10 (three each), one player tries six cartelas at once, and a
  // player without enough money tries too. Selection closes while all of it is in flight.
  const greedy = players[0];
  const attempts = [
    ...players.map((p, i) => engine.selectCard(p, (i % 10) + 1)),
    ...[20, 21, 22, 23, 24, 25].map(card => engine.selectCard(greedy, card)),
    engine.selectCard(poor, 30)
  ];
  const closing = (async () => {
    engine.round.selectingEndsAt = Date.now() - 1;
    await engine.run(() => engine.closeSelection());
  })();
  const results = await Promise.allSettled(attempts);
  await closing;

  const ok = results.filter(r => r.status === 'fulfilled').length;
  const codes = results.filter(r => r.status === 'rejected').map(r => r.reason.code);
  assert.equal(engine.round.status, 'playing');
  // Cartelas 1-10: exactly one owner each. Greedy: at most 4 (one of them may be cartela 1).
  const { rows } = await db.query(`SELECT card_id, COUNT(*)::int AS n FROM bets WHERE round_id = $1 AND status <> 'refunded' GROUP BY card_id`, [engine.round.id]);
  assert.ok(rows.every(r => r.n === 1), 'no cartela was sold twice');
  const greedyCards = [...engine.round.cards.values()].filter(e => e.userId === greedy.id).length;
  assert.ok(greedyCards <= 4, `greedy got ${greedyCards}`);
  assert.equal(engine.round.cards.size, rows.length, 'memory and database agree');
  assert.ok([...engine.round.cards.values()].every(e => e.betId && !e.pending));
  assert.equal(ok, rows.length);
  assert.ok(codes.includes('INSUFFICIENT_FUNDS') && codes.includes('TAKEN') && codes.includes('MAX_CARDS'), codes.join(','));
  const { rows: [r] } = await db.query('SELECT card_count FROM rounds WHERE id = $1', [engine.round.id]);
  assert.equal(r.card_count, rows.length, 'the round started with exactly the cartelas that were paid for');
  await assertLedgerConsistent(assert);
  engine.stop();
});
