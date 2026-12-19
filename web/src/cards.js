import raw from '@cards';

export const LETTERS = ['B', 'I', 'N', 'G', 'O'];

/** Map<cardId, number[5][5]> with 0 as the free centre (same as the server). */
export const CARDS = new Map(raw.map(({ id, card }) => [id, card.map(row => row.map(v => (v === 'F' ? 0 : Number(v))))]));
export const CARD_IDS = [...CARDS.keys()].sort((a, b) => a - b);

export const letterFor = n => LETTERS[Math.min(4, Math.floor((n - 1) / 15))];
