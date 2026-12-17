import { describe, expect, it } from 'vitest';
import { BoardwardenError } from '../src/errors.js';
import { canUndo, play, startMatch, undo, viewOf } from '../src/match.js';
import type { Match } from '../src/match.js';
import { race } from './fixtures/race.js';
import type { RaceAction, RaceOptions, RaceState } from './fixtures/race.js';

const SEED = '0123456789abcdef0123456789abcdef';
const OTHER_SEED = 'fedcba9876543210fedcba9876543210';
type M = Match<RaceState, RaceAction, RaceOptions>;

function fresh(seats = 2, seed = SEED, target = 12): M {
  return startMatch(race, { seed, seats, options: { target } });
}

/** The same match with a hand-made state, to set up a precise situation. */
function withState(match: M, changes: Partial<RaceState>): M {
  return { ...match, state: { ...match.state, ...changes } };
}

/** Plays the game's default action for the first awaited seat until the game is over. */
function playDefaults(start: M): M {
  let match = start;
  for (let guard = 0; guard < 500; guard++) {
    const [awaited] = race.awaiting(match.state);
    if (awaited === undefined) return match;
    match = play(race, match, awaited.seat, race.defaultAction(match.state, awaited.seat));
  }
  throw new Error('the game did not end');
}

describe('setup', () => {
  it('is deterministic for a given seed and deals 3 hidden cards per seat', () => {
    const a = fresh(3);
    const b = fresh(3);
    expect(a.state).toEqual(b.state);
    expect(a.state.hands.map((hand) => hand.length)).toEqual([3, 3, 3]);
    expect(a.state.deck).toHaveLength(31);
    expect(a.state.scores).toEqual([0, 0, 0]);
    expect(a.state.active).toBe(0);
    expect(a.state.pending).toBeNull();
    expect(a.state.end).toBeNull();
    expect(a.state.target).toBe(12);
    expect(fresh(3, OTHER_SEED).state).not.toEqual(a.state);
  });

  it('holds four cards of each value from 1 to 10 in total', () => {
    const { deck, hands } = fresh(4).state;
    const all = [...deck, ...hands.flat()].sort((x, y) => x - y);
    expect(all).toEqual(Array.from({ length: 40 }, (_, i) => Math.floor(i / 4) + 1));
  });
});

describe('parseOptions', () => {
  it('defaults to a target of 12', () => {
    expect(race.parseOptions?.(undefined, 2)).toEqual({ target: 12 });
  });

  it('accepts an integer target from 5 to 30', () => {
    expect(race.parseOptions?.({ target: 5 }, 2)).toEqual({ target: 5 });
    expect(race.parseOptions?.({ target: 30 }, 4)).toEqual({ target: 30 });
  });

  it('rejects anything else with invalid_options and a hint', () => {
    const bad = [
      { target: 4 },
      { target: 31 },
      { target: 7.5 },
      { target: '12' },
      {},
      null,
      12,
      [],
    ];
    for (const raw of bad) {
      try {
        race.parseOptions?.(raw, 2);
        expect.unreachable('parseOptions should throw');
      } catch (error) {
        expect(error).toBeInstanceOf(BoardwardenError);
        expect((error as BoardwardenError).code).toBe('invalid_options');
        expect((error as BoardwardenError).hint).not.toBe('');
      }
    }
  });
});

describe('legalActions', () => {
  it('offers one play per distinct card, draw and end to the active seat only', () => {
    const m = withState(fresh(), {
      hands: [
        [3, 3, 7],
        [1, 2, 4],
      ],
    });
    expect(race.legalActions(m.state, 0)).toEqual([
      { type: 'play', card: 3 },
      { type: 'play', card: 7 },
      { type: 'draw' },
      { type: 'end' },
    ]);
    expect(race.legalActions(m.state, 1)).toEqual([]);
  });

  it('offers no draw when the deck is empty', () => {
    const m = withState(fresh(), { deck: [], hands: [[3], [1]] });
    expect(race.legalActions(m.state, 0)).toEqual([{ type: 'play', card: 3 }, { type: 'end' }]);
  });
});

describe('a 10', () => {
  const tenInHand = (): M =>
    withState(fresh(), {
      hands: [
        [1, 2, 10],
        [4, 4, 6],
      ],
    });

  it('makes the next seat the only awaited one, asked to give', () => {
    const m = play(race, tenInHand(), 0, { type: 'play', card: 10 });
    expect(race.awaiting(m.state)).toEqual([{ seat: 1, kind: 'give' }]);
    expect(race.legalActions(m.state, 1)).toEqual([
      { type: 'give', card: 4 },
      { type: 'give', card: 6 },
    ]);
    expect(race.legalActions(m.state, 0)).toEqual([]);
    expect(m.state.scores).toEqual([10, 0]);
  });

  it('is not undoable', () => {
    const m = play(race, tenInHand(), 0, { type: 'play', card: 10 });
    expect(canUndo(m, 0)).toBe(false);
    expect(m.provisional).toEqual([]);
  });

  it('moves the given card to the active seat, who plays again', () => {
    let m = play(race, tenInHand(), 0, { type: 'play', card: 10 });
    m = play(race, m, 1, { type: 'give', card: 6 });
    expect(m.state.hands).toEqual([
      [1, 2, 6],
      [4, 4],
    ]);
    expect(m.state.pending).toBeNull();
    expect(race.awaiting(m.state)).toEqual([{ seat: 0, kind: 'play' }]);
  });

  it('accepts a null give from an empty hand, and defaults to the smallest card', () => {
    const m = play(race, tenInHand(), 0, { type: 'play', card: 10 });
    expect(race.defaultAction(m.state, 1)).toEqual({ type: 'give', card: 4 });
    const emptied = withState(tenInHand(), { hands: [[10], []] });
    const empty = play(race, emptied, 0, { type: 'play', card: 10 });
    expect(race.legalActions(empty.state, 1)).toEqual([{ type: 'give', card: null }]);
    expect(race.defaultAction(empty.state, 1)).toEqual({ type: 'give', card: null });
    const after = play(race, empty, 1, { type: 'give', card: null });
    expect(after.state.hands).toEqual([[], []]);
    expect(after.state.active).toBe(0);
  });

  it('ends the game at once when it brings a score to the target, with no give', () => {
    const m = play(race, withState(tenInHand(), { scores: [2, 0] }), 0, { type: 'play', card: 10 });
    expect(m.state.pending).toBeNull();
    expect(m.state.end).toBe('target');
    expect(race.awaiting(m.state)).toEqual([]);
    expect(race.result(m.state)).toEqual({ status: 'over', ranking: [[0], [1]], reason: 'target' });
  });
});

describe('a turn', () => {
  it('draws the top card (the end of the deck) then hands over', () => {
    const m = play(race, withState(fresh(3), { deck: [9, 8, 5] }), 0, { type: 'draw' });
    expect(m.state.hands[0]).toContain(5);
    expect(m.state.deck).toEqual([9, 8]);
    expect(m.state.active).toBe(1);
  });

  it('refuses draw when the deck is empty', () => {
    const m = withState(fresh(), { deck: [] });
    expect(race.legalActions(m.state, 0)).not.toContainEqual({ type: 'draw' });
    expect(() => play(race, m, 0, { type: 'draw' })).toThrow(BoardwardenError);
    expect(race.defaultAction(m.state, 0)).toEqual({ type: 'end' });
  });

  it('plays several cards in one turn, each one undoable', () => {
    let m = withState(fresh(), {
      hands: [
        [1, 2, 3],
        [4, 5, 6],
      ],
    });
    m = play(race, play(race, m, 0, { type: 'play', card: 1 }), 0, { type: 'play', card: 2 });
    expect(m.state.scores).toEqual([3, 0]);
    expect(canUndo(m, 0)).toBe(true);
    m = undo(race, m, 0);
    expect(m.state.scores).toEqual([1, 0]);
    expect(m.state.hands[0]).toEqual([2, 3]);
  });

  it('ends the game when a turn ends on an empty deck', () => {
    const m = play(race, withState(fresh(), { deck: [] }), 0, { type: 'end' });
    expect(m.state.end).toBe('deck');
    expect(race.result(m.state)).toMatchObject({ status: 'over', reason: 'deck' });
    expect(race.awaiting(m.state)).toEqual([]);
    expect(race.legalActions(m.state, 0)).toEqual([]);
  });

  it('ends the game when the last card of the deck is drawn', () => {
    const m = play(race, withState(fresh(), { deck: [2] }), 0, { type: 'draw' });
    expect(m.state.end).toBe('deck');
  });

  it('ends by reason deck when a 3-seat game is played by default actions only', () => {
    const m = playDefaults(fresh(3));
    expect(race.result(m.state)).toMatchObject({ status: 'over', reason: 'deck' });
  });
});

describe('result', () => {
  it('is playing at the start', () => {
    expect(race.result(fresh().state)).toEqual({ status: 'playing' });
  });

  it('ranks by score, descending, ties grouped', () => {
    const state: RaceState = { ...fresh(3).state, scores: [4, 4, 9], end: 'deck' };
    expect(race.result(state)).toEqual({ status: 'over', ranking: [[2], [0, 1]], reason: 'deck' });
  });
});

describe('viewFor', () => {
  it('shows a seat its own hand and only counts for the rest', () => {
    const m = withState(fresh(3), {
      hands: [
        [1, 2, 3],
        [4, 5, 6],
        [7, 8, 9],
      ],
      deck: [10, 10],
    });
    expect(race.viewFor(m.state, 1)).toEqual({
      hand: [4, 5, 6],
      handSizes: [3, 3, 3],
      deckSize: 2,
      scores: [0, 0, 0],
      active: 0,
      pending: null,
    });
  });

  it('holds no card of seat 0 in the view of seat 1', () => {
    const m = withState(fresh(), {
      hands: [
        [1, 2, 3],
        [4, 5, 6],
      ],
      deck: [7, 8, 9, 10],
    });
    const view = race.viewFor(m.state, 1);
    expect(view.hand).toEqual([4, 5, 6]);
    expect(Object.keys(view).sort()).toEqual([
      'active',
      'deckSize',
      'hand',
      'handSizes',
      'pending',
      'scores',
    ]);
  });

  it('shows the spectator no hand, and the pending interruption to everyone', () => {
    const start = withState(fresh(), {
      hands: [
        [1, 2, 10],
        [4, 5, 6],
      ],
    });
    const m = play(race, start, 0, { type: 'play', card: 10 });
    const view = race.viewFor(m.state, 'spectator');
    expect(view.hand).toBeNull();
    expect(view.pending).toEqual({ from: 1, to: 0 });
    expect(race.viewFor(m.state, 1).pending).toEqual({ from: 1, to: 0 });
  });

  it('hides a provisional play from the other seats in the match view', () => {
    const start = withState(fresh(), {
      hands: [
        [1, 2, 3],
        [4, 5, 6],
      ],
    });
    const m = play(race, start, 0, { type: 'play', card: 3 });
    expect(viewOf(race, m, 0).scores).toEqual([3, 0]);
    expect(viewOf(race, m, 1).scores).toEqual([0, 0]);
  });
});

describe('scramble', () => {
  const state = fresh(3).state;
  const cards = (s: RaceState): number[] => [...s.deck, ...s.hands.flat()].sort((x, y) => x - y);

  it('keeps the viewer hand, the public parts and every size', () => {
    const scrambled = race.scramble?.(state, 1, OTHER_SEED);
    expect(scrambled).toBeDefined();
    if (scrambled === undefined) return;
    expect(scrambled.hands[1]).toEqual(state.hands[1]);
    expect(scrambled.hands.map((hand) => hand.length)).toEqual(
      state.hands.map((hand) => hand.length),
    );
    expect(scrambled.deck).toHaveLength(state.deck.length);
    expect({ ...scrambled, hands: 0, deck: 0, rng: 0 }).toEqual({
      ...state,
      hands: 0,
      deck: 0,
      rng: 0,
    });
    expect(cards(scrambled)).toEqual(cards(state));
    expect(scrambled.hands[0]).not.toEqual(state.hands[0]);
  });

  it('replaces the generator state', () => {
    const scrambled = race.scramble?.(state, 0, OTHER_SEED);
    expect(scrambled?.rng).not.toEqual(state.rng);
  });

  it('scrambles every hand for the spectator', () => {
    const scrambled = race.scramble?.(state, 'spectator', OTHER_SEED);
    expect(scrambled?.hands).not.toEqual(state.hands);
    expect(scrambled?.hands.map((hand) => hand.length)).toEqual([3, 3, 3]);
  });

  it('leaves what the viewer sees unchanged, for every viewer', () => {
    for (const viewer of [0, 1, 2, 'spectator'] as const) {
      const scrambled = race.scramble?.(state, viewer, OTHER_SEED);
      expect(scrambled).toBeDefined();
      if (scrambled === undefined) return;
      expect(race.viewFor(scrambled, viewer)).toEqual(race.viewFor(state, viewer));
    }
  });

  it('does not mutate its input', () => {
    const before = JSON.stringify(state);
    race.scramble?.(state, 0, OTHER_SEED);
    expect(JSON.stringify(state)).toBe(before);
  });
});

describe('isUndoable', () => {
  it('is true for playing a card other than 10 and false for the rest', () => {
    const m = withState(fresh(), {
      hands: [
        [1, 2, 10],
        [4, 5, 6],
      ],
    });
    const undoable = (action: RaceAction): boolean | undefined =>
      race.isUndoable?.(m.state, 0, action, race.apply(m.state, 0, action));
    expect(undoable({ type: 'play', card: 1 })).toBe(true);
    expect(undoable({ type: 'play', card: 10 })).toBe(false);
    expect(undoable({ type: 'draw' })).toBe(false);
    expect(undoable({ type: 'end' })).toBe(false);
  });
});

describe('apply', () => {
  it('never mutates its input', () => {
    const m = withState(fresh(), {
      hands: [
        [1, 2, 3],
        [4, 5, 6],
      ],
    });
    const before = JSON.stringify(m.state);
    race.apply(m.state, 0, { type: 'play', card: 2 });
    race.apply(m.state, 0, { type: 'draw' });
    expect(JSON.stringify(m.state)).toBe(before);
  });
});
