'use strict';

const RAW_CARDS = require('./cards.json');

const LETTERS = ['B', 'I', 'N', 'G', 'O'];
const FREE = 0; // the free centre square is stored as 0

/** cards: Map<cardId, number[5][5]> with 0 for the free centre. */
const CARDS = new Map(
  RAW_CARDS.map(({ id, card }) => [id, card.map(row => row.map(v => (v === 'F' ? FREE : Number(v))))])
);
const CARD_IDS = [...CARDS.keys()].sort((a, b) => a - b);

function letterFor(number) {
  return LETTERS[Math.min(4, Math.floor((number - 1) / 15))];
}

function getCard(cardId) {
  return CARDS.get(Number(cardId)) || null;
}

/** All lines allowed by the room's patterns, as lists of [row, col]. */
function linesFor(patterns) {
  const lines = [];
  if (patterns.rows) for (let r = 0; r < 5; r++) lines.push({ type: 'row', cells: [0, 1, 2, 3, 4].map(c => [r, c]) });
  if (patterns.columns) for (let c = 0; c < 5; c++) lines.push({ type: 'column', cells: [0, 1, 2, 3, 4].map(r => [r, c]) });
  if (patterns.diagonals) {
    lines.push({ type: 'diagonal', cells: [0, 1, 2, 3, 4].map(i => [i, i]) });
    lines.push({ type: 'diagonal', cells: [0, 1, 2, 3, 4].map(i => [i, 4 - i]) });
  }
  if (patterns.corners) lines.push({ type: 'corners', cells: [[0, 0], [0, 4], [4, 0], [4, 4]] });
  return lines;
}

/**
 * Returns the completed lines on a card for a set of called numbers.
 * @param {number[][]} card
 * @param {Set<number>} called
 */
function completedLines(card, called, patterns) {
  const isMarked = (r, c) => card[r][c] === FREE || called.has(card[r][c]);
  return linesFor(patterns).filter(line => line.cells.every(([r, c]) => isMarked(r, c)));
}

/**
 * Evaluates a card right after `lastNumber` was called.
 *  - 'none'  : no completed line
 *  - 'fresh' : a line is complete and at least one complete line uses lastNumber (claim is on time)
 *  - 'late'  : lines are complete but none of them uses lastNumber (the player missed the moment)
 */
function claimStatus(card, called, lastNumber, patterns) {
  const lines = completedLines(card, called, patterns);
  if (!lines.length) return { status: 'none', lines };
  const fresh = lines.filter(line => line.cells.some(([r, c]) => card[r][c] === lastNumber));
  if (fresh.length) return { status: 'fresh', lines: fresh };
  return { status: 'late', lines };
}

function normalizePatterns(input) {
  const p = input || {};
  const patterns = {
    rows: p.rows !== false,
    columns: p.columns !== false,
    diagonals: p.diagonals !== false,
    corners: p.corners === true
  };
  if (!patterns.rows && !patterns.columns && !patterns.diagonals && !patterns.corners) {
    throw new Error('Enable at least one winning pattern.');
  }
  return patterns;
}

module.exports = { CARDS, CARD_IDS, LETTERS, FREE, letterFor, getCard, linesFor, completedLines, claimStatus, normalizePatterns };
