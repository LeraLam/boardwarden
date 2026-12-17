import { BoardwardenError } from '@boardwarden/core';
import { describe, expect, it } from 'vitest';
import { CATEGORY_NAMES, compareHands, createDeck, rankHand } from '../src/hands.js';
import { parseHand } from './cards.js';

/** Ranks a hand written like `'AS KS QS JS TS'` and returns its category name. */
const nameOf = (text: string): string => rankHand(parseHand(text)).name;

describe('rankHand: categories', () => {
  const table: readonly (readonly [string, string])[] = [
    ['2C 5D 7H 9S JC', 'high card'],
    ['AC KD 9H 4S 2C', 'high card'],
    ['2C 2D 7H 9S JC', 'pair'],
    ['2C 2D 7H 7S JC', 'two pair'],
    ['9C 9D 9H 4S JC', 'three of a kind'],
    ['5C 6D 7H 8S 9C', 'straight'],
    ['TC JD QH KS AC', 'straight'],
    ['AC 2D 3H 4S 5C', 'straight'],
    ['2C 5C 7C 9C JC', 'flush'],
    ['3C 3D 3H 8S 8C', 'full house'],
    ['KC KD KH KS 2C', 'four of a kind'],
    ['5H 6H 7H 8H 9H', 'straight flush'],
    ['AH 2H 3H 4H 5H', 'straight flush'],
    ['TS JS QS KS AS', 'straight flush'],
  ];

  it.each(table)('%s is %s', (text, name) => {
    expect(nameOf(text)).toBe(name);
  });

  it('numbers the categories from high card (0) to straight flush (8)', () => {
    expect(CATEGORY_NAMES).toHaveLength(9);
    expect(rankHand(parseHand('2C 5D 7H 9S JC')).category).toBe(0);
    expect(rankHand(parseHand('TS JS QS KS AS')).category).toBe(8);
  });

  it('does not treat a wrap-around as a straight', () => {
    expect(nameOf('QC KD AH 2S 3C')).toBe('high card');
  });

  it('does not depend on the order of the cards', () => {
    expect(rankHand(parseHand('9C 3D 9H 3S 9D'))).toEqual(rankHand(parseHand('3S 9D 9C 3D 9H')));
  });
});

describe('rankHand: order between and inside categories', () => {
  /** Each row lists hands from strongest to weakest, each strictly stronger than the next. */
  const ladders: readonly (readonly [string, readonly string[]])[] = [
    [
      'every category beats the one below',
      [
        'TH JH QH KH AH',
        '2C 2D 2H 2S 3C',
        '3C 3D 3H 8S 8C',
        '2C 5C 7C 9C JC',
        '5C 6D 7H 8S 9C',
        '9C 9D 9H 4S JC',
        '2C 2D 7H 7S JC',
        'AC AD 7H 4S 2C',
        'AC KD QH JS 9C',
      ],
    ],
    [
      'high card goes by kickers',
      ['AC KD 9H 4S 3C', 'AC KD 9H 4S 2C', 'AC KD 8H 7S 6C', 'KC QD JH TS 8C'],
    ],
    [
      'pair: the pair, then the kickers',
      ['3C 3D AH KS QC', '2C 2D AH KS QC', '2C 2D AH KS JC', '2C 2D AH QS JC'],
    ],
    [
      'two pair: high pair, low pair, kicker',
      ['KC KD 3H 3S 2C', 'QC QD JH JS AC', 'QC QD JH JS KC', 'QC QD TH TS AC'],
    ],
    ['three of a kind: the triple', ['9C 9D 9H 2S 3C', '8C 8D 8H AS KC']],
    [
      'straight: the high card, the wheel is lowest',
      ['TC JD QH KS AC', '6C 7D 8H 9S TC', '2C 3D 4H 5S 6C', 'AC 2D 3H 4S 5C'],
    ],
    ['flush goes by kickers', ['AC KC 9C 4C 3C', 'AC KC 9C 4C 2C', 'KC QC JC 9C 8C']],
    [
      'full house: the triple first, then the pair',
      ['4C 4D 4H 2S 2C', '3C 3D 3H AS AC', '3C 3D 3H KS KC'],
    ],
    [
      'four of a kind: the quad, then the kicker',
      ['5C 5D 5H 5S AC', '5C 5D 5H 5S KC', '4C 4D 4H 4S AC'],
    ],
    [
      'straight flush: the high card, the wheel is lowest',
      ['9H TH JH QH KH', '5H 6H 7H 8H 9H', 'AH 2H 3H 4H 5H'],
    ],
  ];

  it.each(ladders)('%s', (_label, hands) => {
    for (let i = 0; i + 1 < hands.length; i++) {
      const stronger = parseHand(hands[i] ?? '');
      const weaker = parseHand(hands[i + 1] ?? '');
      expect(
        compareHands(stronger, weaker),
        `${hands[i] ?? ''} vs ${hands[i + 1] ?? ''}`,
      ).toBeGreaterThan(0);
      expect(compareHands(weaker, stronger)).toBeLessThan(0);
    }
  });

  it('ties hands that differ only by suit', () => {
    expect(compareHands(parseHand('AC KD 9H 4S 2C'), parseHand('AD KH 9S 4C 2D'))).toBe(0);
    expect(compareHands(parseHand('5C 6D 7H 8S 9C'), parseHand('5H 6S 7C 8D 9H'))).toBe(0);
  });
});

describe('rankHand: input checks', () => {
  it('refuses anything but five cards', () => {
    for (const text of ['AC KD QH JS', 'AC KD QH JS TC 9C']) {
      expect(() => rankHand(parseHand(text))).toThrow(BoardwardenError);
      expect(() => rankHand(parseHand(text))).toThrow(
        expect.objectContaining({ code: 'invalid_options' }) as Error,
      );
    }
  });
});

describe('createDeck and parseHand', () => {
  it('builds 52 distinct cards', () => {
    const deck = createDeck();
    expect(deck).toHaveLength(52);
    expect(new Set(deck.map((card) => `${String(card.rank)}${card.suit}`)).size).toBe(52);
  });

  it('parses ranks 2 to 9, T, J, Q, K, A and the four suits', () => {
    expect(parseHand('2C TD JH QS KC AD')).toEqual([
      { rank: 2, suit: 'C' },
      { rank: 10, suit: 'D' },
      { rank: 11, suit: 'H' },
      { rank: 12, suit: 'S' },
      { rank: 13, suit: 'C' },
      { rank: 14, suit: 'D' },
    ]);
  });

  it('refuses a card it cannot read', () => {
    expect(() => parseHand('1C')).toThrow(RangeError);
    expect(() => parseHand('AX')).toThrow(RangeError);
  });
});
