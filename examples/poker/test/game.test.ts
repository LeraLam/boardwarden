import {
  journalHeader,
  play,
  randomAction,
  rebuild,
  seedRng,
  startMatch,
  viewOf,
  deriveSeed,
} from '@boardwarden/core';
import type { JournalEntry, Match, Seat, Viewer } from '@boardwarden/core';
import { assertGame } from '@boardwarden/core/testing';
import { describe, expect, it } from 'vitest';
import { game, type Action, type State, type View } from '../src/game.js';
import { parseHand } from './cards.js';

const SEED = '00112233445566778899aabbccddeeff';

/** A fresh state with the hands replaced, so the outcome of a showdown is known in advance. */
function rig(...hands: string[]): State {
  const state = game.setup({ seed: SEED, seats: hands.length, options: undefined });
  return { ...state, hands: hands.map(parseHand) };
}

type Move = readonly [Seat, Action['type']];

/** Plays moves in order, checking each is legal for its seat. */
function playMoves(start: State, moves: readonly Move[]): State {
  return moves.reduce((state, [seat, type]) => {
    const action = game.legalActions(state, seat).find((a) => a.type === type);
    if (action === undefined) throw new Error(`${type} is not legal for seat ${String(seat)}`);
    return game.apply(state, seat, action);
  }, start);
}

const STRONG = 'AC AD AH 4S 2C';
const MIDDLE = 'KC KD 9H 4S 2C';
const WEAK = '2C 5D 7H 9S JC';

describe('contract', () => {
  it('keeps the game contract', () => {
    assertGame(game);
  });

  it('is played by 2 to 6 seats', () => {
    expect(game.seats).toEqual({ min: 2, max: 6 });
  });
});

describe('setup', () => {
  it.each([2, 3, 4, 5, 6])('deals five distinct cards to each of %i seats', (seats) => {
    const state = game.setup({ seed: SEED, seats, options: undefined });
    expect(state.hands).toHaveLength(seats);
    const all = state.hands.flat().map((card) => `${String(card.rank)}${card.suit}`);
    expect(state.hands.every((hand) => hand.length === 5)).toBe(true);
    expect(new Set(all).size).toBe(5 * seats);
  });

  it('gives each seat 10 chips minus a 1-chip ante, and puts the antes in the pot', () => {
    const state = game.setup({ seed: SEED, seats: 4, options: undefined });
    expect(state.chips).toEqual([9, 9, 9, 9]);
    expect(state.pot).toBe(4);
    expect(state.bets).toEqual([0, 0, 0, 0]);
    expect(state.folded).toEqual([false, false, false, false]);
  });

  it('deals the same cards for the same seed and other cards for another seed', () => {
    const a = game.setup({ seed: SEED, seats: 3, options: undefined });
    const b = game.setup({ seed: SEED, seats: 3, options: undefined });
    const c = game.setup({
      seed: 'ffeeddccbbaa99887766554433221100',
      seats: 3,
      options: undefined,
    });
    expect(b.hands).toEqual(a.hands);
    expect(c.hands).not.toEqual(a.hands);
  });

  it('does not deal sorted hands: the deck is shuffled', () => {
    const state = game.setup({ seed: SEED, seats: 2, options: undefined });
    expect(state.hands[0]).not.toEqual([
      { rank: 2, suit: 'C' },
      { rank: 3, suit: 'C' },
      { rank: 4, suit: 'C' },
      { rank: 5, suit: 'C' },
      { rank: 6, suit: 'C' },
    ]);
  });
});

describe('betting round', () => {
  it('awaits seat 0 first, then the seats in order', () => {
    const state = rig(STRONG, MIDDLE, WEAK);
    expect(game.awaiting(state)).toEqual([{ seat: 0, kind: 'act' }]);
    const after = playMoves(state, [[0, 'check']]);
    expect(game.awaiting(after)).toEqual([{ seat: 1, kind: 'act' }]);
  });

  it('offers check or bet when there is nothing to call, to the awaited seat only', () => {
    const state = rig(STRONG, MIDDLE);
    expect(game.legalActions(state, 0)).toEqual([{ type: 'check' }, { type: 'bet' }]);
    expect(game.legalActions(state, 1)).toEqual([]);
  });

  it('offers call or fold, and no second bet, once a bet is made', () => {
    const state = playMoves(rig(STRONG, MIDDLE, WEAK), [[0, 'bet']]);
    expect(game.legalActions(state, 1)).toEqual([{ type: 'call' }, { type: 'fold' }]);
    expect(state.chips[0]).toBe(8);
    expect(state.pot).toBe(4);
    expect(state.bets).toEqual([1, 0, 0]);
  });

  it('charges a call and pays the pot, bets included, to the winner', () => {
    const state = playMoves(rig(STRONG, MIDDLE), [
      [0, 'bet'],
      [1, 'call'],
    ]);
    // The call costs 1 chip; the hand then ends, and seat 0 (the best hand) takes the pot of 4.
    expect(state.settled).toEqual({ winners: [0], showdown: true, pot: 4 });
    expect(state.chips).toEqual([12, 8]);
  });

  it('keeps the round open for a seat that checked before a later bet', () => {
    let state = playMoves(rig(STRONG, MIDDLE, WEAK), [
      [0, 'check'],
      [1, 'bet'],
    ]);
    expect(game.awaiting(state)).toEqual([{ seat: 2, kind: 'act' }]);
    state = playMoves(state, [[2, 'call']]);
    expect(game.awaiting(state)).toEqual([{ seat: 0, kind: 'act' }]);
    expect(game.legalActions(state, 0)).toEqual([{ type: 'call' }, { type: 'fold' }]);
    expect(game.result(state).status).toBe('playing');
  });

  it('skips a folded seat when the round continues', () => {
    const state = playMoves(rig(STRONG, MIDDLE, WEAK), [
      [0, 'bet'],
      [1, 'fold'],
    ]);
    expect(game.awaiting(state)).toEqual([{ seat: 2, kind: 'act' }]);
  });

  it('plays check for a seat that can check and fold for a seat that must call', () => {
    const state = rig(STRONG, MIDDLE);
    expect(game.defaultAction(state, 0)).toEqual({ type: 'check' });
    expect(game.defaultAction(playMoves(state, [[0, 'bet']]), 1)).toEqual({ type: 'fold' });
  });
});

describe('showdown', () => {
  it('goes to showdown when everyone checks, and the best hand takes the pot', () => {
    const state = playMoves(rig(MIDDLE, STRONG, WEAK), [
      [0, 'check'],
      [1, 'check'],
      [2, 'check'],
    ]);
    expect(state.settled).toEqual({ winners: [1], showdown: true, pot: 3 });
    expect(state.chips).toEqual([9, 12, 9]);
    expect(game.awaiting(state)).toEqual([]);
    expect(game.result(state)).toEqual({
      status: 'over',
      ranking: [[1], [0, 2]],
      reason: 'showdown',
    });
  });

  it('pays the bets to the winner after calls', () => {
    const state = playMoves(rig(WEAK, STRONG, MIDDLE), [
      [0, 'bet'],
      [1, 'call'],
      [2, 'call'],
    ]);
    expect(state.chips).toEqual([8, 8 + 6, 8]);
    expect(game.result(state)).toEqual({
      status: 'over',
      ranking: [[1], [0, 2]],
      reason: 'showdown',
    });
  });

  it('does not count a folded seat even if its hand is the best', () => {
    const state = playMoves(rig(MIDDLE, STRONG, WEAK), [
      [0, 'check'],
      [1, 'bet'],
      [2, 'fold'],
      [0, 'call'],
    ]);
    expect(state.settled?.winners).toEqual([1]);
    const folded = playMoves(rig(MIDDLE, STRONG, WEAK), [
      [0, 'bet'],
      [1, 'fold'],
      [2, 'call'],
    ]);
    expect(folded.settled).toEqual({ winners: [0], showdown: true, pot: 5 });
  });

  it('shares the pot on a tie', () => {
    // These rigged hands share cards between seats (seats 0 and 3 both hold the king of
    // diamonds, the nine of hearts...). No real deal can do that; it is deliberate, to get
    // equal hands without having to build suit-only variations for three seats.
    const state = playMoves(rig('AC KD 9H 4S 2C', 'AD KH 9S 4C 2D', WEAK, 'AH KD 9H 4S 2C'), [
      [0, 'check'],
      [1, 'check'],
      [2, 'check'],
      [3, 'check'],
    ]);
    // Seats 0, 1 and 3 hold the same ranks; the pot of 4 is split 3 ways: 1 each, 1 left to seat 0.
    expect(state.settled?.winners).toEqual([0, 1, 3]);
    expect(state.chips).toEqual([9 + 2, 9 + 1, 9, 9 + 1]);
    expect(game.result(state)).toEqual({
      status: 'over',
      ranking: [[0, 1, 3], [2]],
      reason: 'showdown',
    });
  });

  it('shares a rank among tied winners even when the pot cannot be split evenly', () => {
    // Pot of 5 between seats 0 and 2: 2 each, the odd chip goes to seat 0, so seat 0 holds more
    // chips than seat 2; the rank is still shared. Seat 1 folded behind them.
    const state = playMoves(rig('AC KD 9H 4S 2C', MIDDLE, 'AD KH 9S 4C 2D'), [
      [0, 'bet'],
      [1, 'fold'],
      [2, 'call'],
    ]);
    expect(state.settled).toEqual({ winners: [0, 2], showdown: true, pot: 5 });
    expect(state.chips).toEqual([8 + 3, 9, 8 + 2]);
    expect(game.result(state)).toEqual({
      status: 'over',
      ranking: [[0, 2], [1]],
      reason: 'showdown',
    });
  });

  it('splits an even pot evenly on a tie', () => {
    const state = playMoves(rig('AC KD 9H 4S 2C', 'AD KH 9S 4C 2D'), [
      [0, 'check'],
      [1, 'check'],
    ]);
    expect(state.chips).toEqual([10, 10]);
    expect(game.result(state)).toEqual({ status: 'over', ranking: [[0, 1]], reason: 'showdown' });
  });

  it('breaks a tie of category by kickers', () => {
    const state = playMoves(rig('2C 2D AH KS QC', '2H 2S AD KC JC'), [
      [0, 'check'],
      [1, 'check'],
    ]);
    expect(state.settled?.winners).toEqual([0]);
  });
});

describe('folds', () => {
  it('gives the pot to the last seat in play, without a showdown', () => {
    const state = playMoves(rig(WEAK, STRONG, MIDDLE), [
      [0, 'bet'],
      [1, 'fold'],
      [2, 'fold'],
    ]);
    expect(state.settled).toEqual({ winners: [0], showdown: false, pot: 4 });
    expect(state.chips).toEqual([8 + 4, 9, 9]);
    expect(game.result(state)).toEqual({ status: 'over', ranking: [[0], [1, 2]], reason: 'fold' });
    expect(game.awaiting(state)).toEqual([]);
    expect(game.legalActions(state, 0)).toEqual([]);
  });

  it('ends the hand at once when the second to last seat folds', () => {
    const state = playMoves(rig(WEAK, STRONG), [
      [0, 'bet'],
      [1, 'fold'],
    ]);
    expect(state.settled?.showdown).toBe(false);
    expect(state.chips).toEqual([11, 9]);
  });
});

describe('result', () => {
  it('is playing before the end', () => {
    expect(game.result(rig(STRONG, MIDDLE))).toEqual({ status: 'playing' });
  });
});

describe('viewFor', () => {
  it('shows a seat its own hand, and for the others only counts, bets, chips and folds', () => {
    const state = playMoves(rig(STRONG, MIDDLE, WEAK), [
      [0, 'bet'],
      [1, 'fold'],
    ]);
    const view = game.viewFor(state, 2);
    expect(view.hand).toEqual(parseHand(WEAK));
    expect(view.pot).toBe(4);
    expect(view.toAct).toBe(2);
    expect(view.winners).toBeNull();
    expect(view.players).toEqual([
      { seat: 0, cards: 5, bet: 1, chips: 8, folded: false, shown: null },
      { seat: 1, cards: 5, bet: 0, chips: 9, folded: true, shown: null },
      { seat: 2, cards: 5, bet: 0, chips: 9, folded: false, shown: null },
    ]);
  });

  it('shows a spectator no hand at all', () => {
    const view: View = game.viewFor(rig(STRONG, MIDDLE), 'spectator');
    expect(view.hand).toBeNull();
    expect(JSON.stringify(view)).not.toContain('"suit"');
  });

  it('reveals at showdown the hands of the seats still in play, and only those', () => {
    const state = playMoves(rig(STRONG, MIDDLE, WEAK), [
      [0, 'bet'],
      [1, 'call'],
      [2, 'fold'],
    ]);
    for (const viewer of [0, 1, 2, 'spectator'] as const) {
      const view = game.viewFor(state, viewer);
      expect(view.players[0]?.shown).toEqual(parseHand(STRONG));
      expect(view.players[1]?.shown).toEqual(parseHand(MIDDLE));
      expect(view.players[2]?.shown).toBeNull();
      expect(view.winners).toEqual([0]);
      expect(view.toAct).toBeNull();
    }
    expect(game.viewFor(state, 2).hand).toEqual(parseHand(WEAK));
    expect(game.viewFor(state, 0).hand).toEqual(parseHand(STRONG));
  });

  it('reveals nothing when everyone but one folds', () => {
    const state = playMoves(rig(STRONG, MIDDLE), [
      [0, 'bet'],
      [1, 'fold'],
    ]);
    const view = game.viewFor(state, 1);
    expect(view.players.every((player) => player.shown === null)).toBe(true);
    expect(view.winners).toEqual([0]);
    expect(JSON.stringify(view)).not.toContain(JSON.stringify(state.hands[0]?.[0]));
  });
});

describe('scramble', () => {
  it('keeps what the viewer sees and changes what it cannot see', () => {
    const state = rig(STRONG, MIDDLE, WEAK);
    const blurred = game.scramble?.(state, 0, 'aabbccddeeff00112233445566778899');
    expect(blurred).toBeDefined();
    if (blurred === undefined) return;
    expect(blurred.hands[0]).toEqual(state.hands[0]);
    expect(blurred.hands[1]).not.toEqual(state.hands[1]);
    expect(game.viewFor(blurred, 0)).toEqual(game.viewFor(state, 0));
  });

  it('keeps the hands revealed at showdown', () => {
    const state = playMoves(rig(STRONG, MIDDLE, WEAK), [
      [0, 'bet'],
      [1, 'call'],
      [2, 'fold'],
    ]);
    const blurred = game.scramble?.(state, 'spectator', 'aabbccddeeff00112233445566778899');
    expect(blurred?.hands[0]).toEqual(state.hands[0]);
    expect(blurred?.hands[1]).toEqual(state.hands[1]);
    expect(blurred?.hands[2]).not.toEqual(state.hands[2]);
  });
});

/** The text of every card in `hands`, as it would appear in a serialised view. */
const cardsOf = (hands: readonly (readonly unknown[])[]): string[] =>
  hands.flatMap((hand) => hand.map((card) => JSON.stringify(card)));

/** A card as a short key, such as `14S`. */
const keyOf = (card: { rank: number; suit: string }): string => `${String(card.rank)}${card.suit}`;

/** Whether a value has the shape of a card: a rank from 2 to 14 and a suit among C, D, H, S. */
function isCard(value: unknown): value is { rank: number; suit: string } {
  if (typeof value !== 'object' || value === null) return false;
  const { rank, suit } = value as { rank?: unknown; suit?: unknown };
  return (
    typeof rank === 'number' &&
    rank >= 2 &&
    rank <= 14 &&
    typeof suit === 'string' &&
    ['C', 'D', 'H', 'S'].includes(suit)
  );
}

/** Every card found anywhere in `value`, however deep. */
function findCards(value: unknown): string[] {
  if (isCard(value)) return [keyOf(value)];
  if (typeof value !== 'object' || value === null) return [];
  return Object.values(value).flatMap(findCards);
}

describe('no leak', () => {
  const seeds = [
    '00112233445566778899aabbccddeeff',
    '0f1e2d3c4b5a69788796a5b4c3d2e1f0',
    'a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5',
  ];

  it.each(seeds)('shows no hidden card, in any version, to any seat (seed %s)', (seed) => {
    for (let seats = 2; seats <= 6; seats++) {
      let match: Match<State, Action, undefined> = startMatch(game, {
        seed,
        seats,
        options: undefined,
      });
      let rng = seedRng(deriveSeed(seed, 'bot'));
      for (;;) {
        const { state } = match;
        const viewers: Viewer[] = ['spectator', ...Array.from({ length: seats }, (_, i) => i)];
        for (const viewer of viewers) {
          const view = viewOf(game, match, viewer);
          // The cards a viewer may see: its own hand, and the hands revealed at a showdown.
          const allowed = new Set(
            state.hands.flatMap((hand, owner) => {
              const revealed = state.settled?.showdown === true && state.folded[owner] === false;
              return viewer === owner || revealed ? hand.map(keyOf) : [];
            }),
          );
          for (const card of findCards(view)) expect(allowed).toContain(card);
        }
        if (game.result(state).status === 'over') break;
        const seat = game.awaiting(state)[0]?.seat ?? 0;
        const pick = randomAction(game, match, seat, rng);
        rng = pick.rng;
        match = play(game, match, seat, pick.action);
      }
      expect(game.result(match.state).status).toBe('over');
    }
  });

  it('finds every card of a view, however deep (guards the leak check itself)', () => {
    const state = rig(STRONG, MIDDLE);
    const found = findCards(game.viewFor(state, 0));
    expect(found.sort()).toEqual(parseHand(STRONG).map(keyOf).sort());
    expect(findCards(game.viewFor(state, 'spectator'))).toEqual([]);
  });

  it('shows the revealed hands to everybody once the showdown is over', () => {
    let match = startMatch(game, { seed: SEED, seats: 3, options: undefined });
    for (const [seat, type] of [
      [0, 'check'],
      [1, 'check'],
      [2, 'check'],
    ] as const) {
      match = play(game, match, seat, { type });
    }
    const text = JSON.stringify(viewOf(game, match, 'spectator'));
    for (const card of cardsOf(match.state.hands)) expect(text).toContain(card);
  });
});

describe('journal', () => {
  it('rebuilds the same state and version from the journal of a bot match', () => {
    for (let seats = 2; seats <= 6; seats++) {
      let match: Match<State, Action, undefined> = startMatch(game, {
        seed: SEED,
        seats,
        options: undefined,
      });
      let rng = seedRng(deriveSeed(SEED, 'bot'));
      const entries: JournalEntry<Action>[] = [];
      while (game.result(match.state).status === 'playing') {
        const seat = game.awaiting(match.state)[0]?.seat ?? 0;
        const pick = randomAction(game, match, seat, rng);
        rng = pick.rng;
        match = play(game, match, seat, pick.action);
        entries.push({ t: 'action', seat, action: pick.action, version: match.version });
      }
      const header = journalHeader(game, match.init, '2026-01-01T00:00:00.000Z');
      const rebuilt = rebuild(game, header, SEED, entries);
      expect(rebuilt.state).toEqual(match.state);
      expect(rebuilt.version).toBe(match.version);
    }
  });
});
