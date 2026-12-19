'use strict';

require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const { CARDS, CARD_IDS, letterFor, completedLines, claimStatus, normalizePatterns } = require('../server/game/bingo');
const fairness = require('../server/game/fairness');
const { verifyInitData, signInitData } = require('../server/telegramAuth');
const session = require('../server/session');
const { parseTelebirrSms, extractTxnId, toCents } = require('../server/sms');
const { DEFAULTS } = require('../server/settings');
const { calculateCommissionPercent } = require('../server/game/commission');

const ALL = { rows: true, columns: true, diagonals: true, corners: true };

test('all 150 cartelas are valid B-I-N-G-O cards', () => {
  assert.equal(CARD_IDS.length, 150);
  assert.deepEqual(CARD_IDS, Array.from({ length: 150 }, (_, i) => i + 1));
  const ranges = [[1, 15], [16, 30], [31, 45], [46, 60], [61, 75]];
  for (const [id, card] of CARDS) {
    const seen = new Set();
    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 5; c++) {
        const v = card[r][c];
        if (r === 2 && c === 2) { assert.equal(v, 0, `card ${id} centre must be free`); continue; }
        assert.ok(v >= ranges[c][0] && v <= ranges[c][1], `card ${id} [${r}][${c}]=${v} out of column range`);
        seen.add(v);
      }
    }
    assert.equal(seen.size, 24, `card ${id} has duplicate numbers`);
  }
});

test('letters', () => {
  assert.equal(letterFor(1), 'B');
  assert.equal(letterFor(15), 'B');
  assert.equal(letterFor(16), 'I');
  assert.equal(letterFor(45), 'N');
  assert.equal(letterFor(60), 'G');
  assert.equal(letterFor(75), 'O');
});

test('winning patterns respect room settings', () => {
  const card = CARDS.get(1); // [[15,22,37,56,65],[2,27,41,52,68],[7,17,F,57,67],[14,18,36,59,73],[11,24,38,58,63]]
  const row0 = new Set(card[0]);
  assert.equal(completedLines(card, row0, ALL).length, 1);
  assert.equal(completedLines(card, row0, { ...ALL, rows: false }).length, 0);

  const middleRow = new Set(card[2].filter(Boolean)); // free centre counts
  assert.equal(completedLines(card, middleRow, ALL)[0].type, 'row');

  const corners = new Set([card[0][0], card[0][4], card[4][0], card[4][4]]);
  assert.equal(completedLines(card, corners, ALL)[0].type, 'corners');
  assert.equal(completedLines(card, corners, { ...ALL, corners: false }).length, 0);

  const diagonal = new Set([card[0][0], card[1][1], card[3][3], card[4][4]]);
  assert.equal(completedLines(card, diagonal, ALL)[0].type, 'diagonal');

  const column = new Set(card.map(row => row[1]));
  assert.equal(completedLines(card, column, ALL)[0].type, 'column');
});

test('claimStatus distinguishes on-time, late and false claims', () => {
  const card = CARDS.get(1);
  const row = card[0];
  const called = new Set(row);
  const last = row[4];
  assert.equal(claimStatus(card, called, last, ALL).status, 'fresh');
  // Another number called after the line was complete: the claim is now late.
  const later = new Set([...row, 1]);
  assert.equal(claimStatus(card, later, 1, ALL).status, 'late');
  assert.equal(claimStatus(card, new Set(row.slice(0, 4)), row[3], ALL).status, 'none');
});

test('normalizePatterns refuses an empty pattern set', () => {
  assert.throws(() => normalizePatterns({ rows: false, columns: false, diagonals: false, corners: false }));
  assert.deepEqual(normalizePatterns({}), { rows: true, columns: true, diagonals: true, corners: false });
});

test('fair draw: commitment, determinism, permutation', () => {
  const seed = fairness.newSeed();
  assert.match(seed, /^[0-9a-f]{64}$/);
  assert.equal(fairness.commitment(seed), crypto.createHash('sha256').update(seed).digest('hex'));
  const a = fairness.drawOrder(seed, 42);
  assert.deepEqual(a, fairness.drawOrder(seed, 42), 'same seed and round give the same order');
  assert.notDeepEqual(a, fairness.drawOrder(seed, 43), 'round id changes the order');
  assert.deepEqual([...a].sort((x, y) => x - y), Array.from({ length: 75 }, (_, i) => i + 1));
});

test('fair draw: first ball is roughly uniform', () => {
  const counts = new Array(76).fill(0);
  const runs = 15000;
  for (let i = 0; i < runs; i++) counts[fairness.drawOrder(`seed-${i}`, 1)[0]]++;
  const expected = runs / 75;
  for (let n = 1; n <= 75; n++) {
    assert.ok(counts[n] > expected * 0.6 && counts[n] < expected * 1.4, `ball ${n} first ${counts[n]} times`);
  }
});

test('Telegram initData: valid, tampered, expired', () => {
  const token = process.env.BOT_TOKEN;
  const now = Math.floor(Date.now() / 1000);
  const initData = signInitData({
    query_id: 'AAA', user: { id: 777, first_name: 'Abebe' }, auth_date: now, signature: 'abc', start_param: 'REF1234'
  }, token);
  const ok = verifyInitData(initData, token, 3600, now);
  assert.equal(ok.user.id, 777);
  assert.equal(ok.startParam, 'REF1234');

  const tampered = initData.replace('Abebe', 'Hacker');
  assert.throws(() => verifyInitData(tampered, token, 3600, now), /signature/);
  assert.throws(() => verifyInitData(initData, 'other:token', 3600, now), /signature/);
  assert.throws(() => verifyInitData(initData, token, 3600, now + 7200), /expired/);
  assert.throws(() => verifyInitData('', token, 3600, now), /Missing/);
});

test('session tokens: round trip, tamper, expiry', () => {
  const token = session.sign({ uid: 5 });
  assert.equal(session.verify(token).uid, 5);
  const [body, mac] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ uid: 6, exp: 9999999999 })).toString('base64url');
  assert.equal(session.verify(`${forged}.${mac}`), null);
  assert.equal(session.verify(`${body}.x${mac}`), null);
  assert.equal(session.verify(session.sign({ uid: 5 }, -10)), null);
  assert.equal(session.verify(undefined), null);
});

test('Telebirr SMS parsing (sample wording, confirm against a real SMS)', () => {
  const sms = 'Dear Customer, You have received ETB 1,250.00 from Abebe Kebede(2519****1234) on 19/12/2026 18:20:11. ' +
    'Your transaction number is CLJ7ABC12X. Your current E-Money Account balance is ETB 5,000.00.';
  const parsed = parseTelebirrSms(sms, DEFAULTS);
  assert.deepEqual(parsed, { received: true, amountCents: 125000, txnId: 'CLJ7ABC12X', payerDigits: '1234' });

  const sent = 'You have transferred ETB 50.00 to Kebede. Your transaction number is CLJ7ABC99Z.';
  assert.equal(parseTelebirrSms(sent, DEFAULTS).received, false);

  assert.equal(extractTxnId('clj7abc12x', DEFAULTS), 'CLJ7ABC12X');
  assert.equal(extractTxnId(sms, DEFAULTS), 'CLJ7ABC12X');
  assert.equal(extractTxnId('paid ref CLJ7ABC12X thanks', DEFAULTS), 'CLJ7ABC12X');
  assert.equal(extractTxnId('hello', DEFAULTS), null);
  assert.equal(toCents('1,250.50'), 125050);
});

test('commission module from the desktop app still works', () => {
  assert.equal(calculateCommissionPercent({ mode: 'manual', manualPercent: 20 }, 7), 20);
  assert.equal(calculateCommissionPercent('A', 2), 0);
  assert.equal(calculateCommissionPercent('A', 20), 25);
  assert.equal(calculateCommissionPercent({ mode: 'auto', auto: { baseCartelas: 1, basePercent: 10, incrementPercent: 1 } }, 5), 14);
});

test('phone numbers: Ethiopian forms normalize, bad local numbers are refused', () => {
  const { normalizePhone } = require('../server/services/users');
  for (const p of ['0911000200', '+251911000200', '251 911 000 200', '911000200']) {
    assert.equal(normalizePhone(p), '+251911000200', p);
  }
  assert.equal(normalizePhone('0711000200'), '+251711000200');
  assert.equal(normalizePhone('09110002001'), null);   // one digit too many
  assert.equal(normalizePhone('0811000200'), null);    // not a mobile prefix
  assert.equal(normalizePhone('25191100020'), null);   // too short
  assert.equal(normalizePhone('447700900123'), '+447700900123'); // diaspora number kept
  assert.equal(normalizePhone(''), null);
});
