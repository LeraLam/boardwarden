import { BoardwardenError } from '@boardwarden/core';

/** A card rank: 2 to 10, then 11 (jack), 12 (queen), 13 (king) and 14 (ace). */
export type Rank = 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14;

/** A suit: clubs, diamonds, hearts or spades. */
export type Suit = 'C' | 'D' | 'H' | 'S';

/** A playing card. Plain JSON, so it can live in a game state. */
export interface Card {
  /** The rank, from 2 to 14 (the ace). */
  readonly rank: Rank;
  /** The suit. */
  readonly suit: Suit;
}

/** The names of the hand categories, from the weakest (index 0) to the strongest (index 8). */
export const CATEGORY_NAMES = [
  'high card',
  'pair',
  'two pair',
  'three of a kind',
  'straight',
  'flush',
  'full house',
  'four of a kind',
  'straight flush',
] as const;

/** A hand's strength. Two ranks are compared by their `score`: the higher wins, equal scores tie. */
export interface HandRank {
  /** The category, from 0 (high card) to 8 (straight flush). */
  readonly category: number;
  /** The name of the category, for display. */
  readonly name: (typeof CATEGORY_NAMES)[number];
  /** A number that orders every hand: category first, then the tie-breaking ranks. Suits never count. */
  readonly score: number;
}

const SUITS: readonly Suit[] = ['C', 'D', 'H', 'S'];
const RANKS: readonly Rank[] = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
/** Ranks are 2 to 14, so base 15 keeps each tie-breaking rank in its own digit. */
const BASE = 15;

/**
 * Builds a fresh deck of 52 cards, in a fixed order (to be shuffled by the caller).
 *
 * @returns The 52 distinct cards.
 */
export function createDeck(): Card[] {
  return SUITS.flatMap((suit) => RANKS.map((rank) => ({ rank, suit })));
}

/**
 * Ranks a five-card hand. The order of the cards does not matter.
 *
 * Categories, weakest first: high card, pair, two pair, three of a kind,
 * straight (the ace counts low in A-2-3-4-5, the lowest straight), flush,
 * full house, four of a kind, straight flush. Inside a category, the tie is
 * broken by the ranks that make the hand (the quad before its kicker, the high
 * pair before the low pair before the kicker, and so on).
 *
 * @param cards - Exactly five cards.
 * @returns The strength of the hand, comparable by `score`.
 * @throws {BoardwardenError} `invalid_options` if `cards` does not hold exactly five cards.
 */
export function rankHand(cards: readonly Card[]): HandRank {
  if (cards.length !== 5) {
    throw new BoardwardenError(
      'invalid_options',
      `A hand has exactly 5 cards, got ${String(cards.length)}.`,
      'Pass exactly five cards to rankHand.',
    );
  }
  const counts = new Map<number, number>();
  for (const { rank } of cards) counts.set(rank, (counts.get(rank) ?? 0) + 1);
  // Ranks grouped by how many cards share them, then by rank: the order that breaks ties.
  const ordered = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const ranks = ordered.map(([rank]) => rank);
  const shape = ordered.map(([, count]) => count).join('');
  const flush = cards.every((card) => card.suit === cards[0]?.suit);
  const high = ranks[0] ?? 0;
  const wheel = shape === '11111' && high === 14 && ranks[1] === 5;
  const straight = shape === '11111' && (high - (ranks[4] ?? 0) === 4 || wheel);
  // In the wheel the ace plays low, so the five is the high card.
  const tieBreak = wheel ? [5] : ranks;

  let category: number;
  if (straight && flush) category = 8;
  else if (shape === '41') category = 7;
  else if (shape === '32') category = 6;
  else if (flush) category = 5;
  else if (straight) category = 4;
  else if (shape === '311') category = 3;
  else if (shape === '221') category = 2;
  else if (shape === '2111') category = 1;
  else category = 0;

  let score = category;
  for (let i = 0; i < 5; i++) score = score * BASE + (tieBreak[i] ?? 0);
  return { category, name: CATEGORY_NAMES[category] ?? 'high card', score };
}

/**
 * Compares two five-card hands.
 *
 * @param a - First hand.
 * @param b - Second hand.
 * @returns A positive number if `a` is stronger, a negative number if `b` is, `0` on a tie.
 */
export function compareHands(a: readonly Card[], b: readonly Card[]): number {
  return rankHand(a).score - rankHand(b).score;
}
