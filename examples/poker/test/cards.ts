import type { Card, Rank, Suit } from '../src/hands.js';

const RANKS: Readonly<Record<string, Rank>> = {
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  T: 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14,
};
const SUITS: readonly string[] = ['C', 'D', 'H', 'S'];

/** Reads cards written like `'AS TD 2C'`: a rank (2-9, T, J, Q, K, A) then a suit (C, D, H, S). */
export function parseHand(text: string): Card[] {
  return text.split(' ').map((token) => {
    const rank = RANKS[token.charAt(0)];
    const suit = token.charAt(1);
    if (rank === undefined || token.length !== 2 || !SUITS.includes(suit)) {
      throw new RangeError(`Unreadable card: ${token}`);
    }
    return { rank, suit: suit as Suit };
  });
}
