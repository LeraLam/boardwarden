import { defineGame } from '../../src/contract.js';
import type { Expectation, Outcome, Seat, Viewer } from '../../src/contract.js';
import { BoardwardenError } from '../../src/errors.js';
import { deriveSeed, seedRng, shuffle } from '../../src/rng.js';
import type { RngState } from '../../src/rng.js';

/** Options of `race`: the score a seat must reach to win. */
export interface RaceOptions {
  readonly target: number;
}

/** A seat that must give a card to another seat after a 10 was played. */
export interface RacePending {
  /** The seat that gives (the one after the active seat). */
  readonly from: Seat;
  /** The seat that receives (the active seat, who plays on afterwards). */
  readonly to: Seat;
}

/**
 * State of `race`: pure JSON, and everything a seat must not see is in it
 * (the other hands, the deck and the generator state).
 */
export interface RaceState {
  readonly seats: number;
  readonly target: number;
  /** The face-down deck. The TOP is the END of the array: `draw` takes the last card. */
  readonly deck: readonly number[];
  /** One hand per seat, sorted ascending. */
  readonly hands: readonly (readonly number[])[];
  readonly scores: readonly number[];
  /** The seat whose turn it is (kept while another seat is asked to give). */
  readonly active: Seat;
  /** The interruption in progress, or `null`. */
  readonly pending: RacePending | null;
  /** Why the game ended, or `null` while it runs. */
  readonly end: 'target' | 'deck' | null;
  /** State of the core generator, kept here so that replays are exact. */
  readonly rng: RngState;
}

/**
 * An action of `race`: play a card (adds its value to the score), draw then
 * end the turn, end the turn, or give a card when asked (`null` with an empty hand).
 */
export type RaceAction =
  | { readonly type: 'play'; readonly card: number }
  | { readonly type: 'draw' }
  | { readonly type: 'end' }
  | { readonly type: 'give'; readonly card: number | null };

/** What a viewer sees of `race`: its own hand, the sizes of the others, and the public facts. */
export interface RaceView {
  /** The viewer's own hand, or `null` for the spectator. */
  readonly hand: readonly number[] | null;
  /** Number of cards in each seat's hand. */
  readonly handSizes: readonly number[];
  /** Number of cards left in the deck. */
  readonly deckSize: number;
  readonly scores: readonly number[];
  readonly active: Seat;
  readonly pending: RacePending | null;
}

const DEFAULT_TARGET = 12;
const MIN_TARGET = 5;
const MAX_TARGET = 30;
const HAND_SIZE = 3;
/** Playing this card makes the next seat give a card. */
const GIVE_CARD = 10;

/** Four copies of each value from 1 to 10. */
function newDeck(): number[] {
  return Array.from({ length: 40 }, (_, i) => Math.floor(i / 4) + 1);
}

function sortedUnique(hand: readonly number[]): number[] {
  return [...new Set(hand)].sort((a, b) => a - b);
}

/** A copy of `hand` without one copy of `card`. */
function without(hand: readonly number[], card: number): number[] {
  const index = hand.indexOf(card);
  return hand.filter((_, i) => i !== index);
}

function withCard(hand: readonly number[], card: number): number[] {
  return [...hand, card].sort((a, b) => a - b);
}

/** A copy of `list` with the item at `index` replaced. */
function replaceAt<T>(list: readonly T[], index: number, value: T): T[] {
  return list.map((item, i) => (i === index ? value : item));
}

function invalidOptions(problem: string): never {
  throw new BoardwardenError(
    'invalid_options',
    `Invalid options for "race": ${problem}.`,
    `Pass nothing for the default, or { target: n } with n a whole number from ${String(MIN_TARGET)} to ${String(MAX_TARGET)}.`,
  );
}

/** Ends the turn: the game is over if the deck is empty, otherwise the next seat plays. */
function endTurn(state: RaceState): RaceState {
  if (state.deck.length === 0) return { ...state, end: 'deck' };
  return { ...state, active: (state.active + 1) % state.seats };
}

/**
 * A reference game with hidden information, used to test the core.
 *
 * 2 to 4 seats share a deck of 40 cards (1 to 10, four of each) and start
 * with 3 hidden cards. On its turn the active seat plays cards (each adds its
 * value to its score), then draws a card or ends the turn. Playing a 10 makes
 * the next seat give one of its cards to the active seat. The game ends as
 * soon as a score reaches the target, or when a turn ends on an empty deck.
 *
 * Playing a card other than 10 is undoable; a 10 is not, because it hands the
 * move to another seat.
 */
export const race = defineGame<RaceState, RaceAction, RaceView, RaceOptions>({
  name: 'race',
  version: '1.0.0',
  seats: { min: 2, max: 4 },

  parseOptions: (raw) => {
    if (raw === undefined) return { target: DEFAULT_TARGET };
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return invalidOptions('options must be an object');
    }
    const target = (raw as Record<string, unknown>).target;
    if (
      typeof target !== 'number' ||
      !Number.isInteger(target) ||
      target < MIN_TARGET ||
      target > MAX_TARGET
    ) {
      return invalidOptions('target must be a whole number from 5 to 30');
    }
    return { target };
  },

  setup: ({ seed, seats, options }) => {
    const [deck, rng] = shuffle(seedRng(seed), newDeck());
    const hands: number[][] = [];
    for (let seat = 0; seat < seats; seat++) {
      hands.push(deck.splice(deck.length - HAND_SIZE, HAND_SIZE).sort((a, b) => a - b));
    }
    return {
      seats,
      target: options.target,
      deck,
      hands,
      scores: Array.from({ length: seats }, () => 0),
      active: 0,
      pending: null,
      end: null,
      rng,
    };
  },

  awaiting: (state): readonly Expectation[] => {
    if (state.end !== null) return [];
    if (state.pending !== null) return [{ seat: state.pending.from, kind: 'give' }];
    return [{ seat: state.active, kind: 'play' }];
  },

  legalActions: (state, seat) => {
    if (state.end !== null) return [];
    const hand = state.hands[seat] ?? [];
    if (state.pending !== null) {
      if (seat !== state.pending.from) return [];
      if (hand.length === 0) return [{ type: 'give', card: null }];
      return sortedUnique(hand).map((card) => ({ type: 'give', card }));
    }
    if (seat !== state.active) return [];
    return [
      ...sortedUnique(hand).map((card): RaceAction => ({ type: 'play', card })),
      ...(state.deck.length > 0 ? [{ type: 'draw' } as const] : []),
      { type: 'end' },
    ];
  },

  apply: (state, seat, action) => {
    switch (action.type) {
      case 'play': {
        const scores = replaceAt(state.scores, seat, (state.scores[seat] ?? 0) + action.card);
        const played: RaceState = {
          ...state,
          hands: replaceAt(state.hands, seat, without(state.hands[seat] ?? [], action.card)),
          scores,
        };
        // The end of the game comes first: a 10 that reaches the target gives no `give`.
        if (scores[seat] !== undefined && scores[seat] >= state.target) {
          return { ...played, end: 'target' };
        }
        if (action.card === GIVE_CARD) {
          return { ...played, pending: { from: (seat + 1) % state.seats, to: seat } };
        }
        return played;
      }
      case 'draw': {
        const card = state.deck.at(-1);
        if (card === undefined) return state; // not legal: `draw` is offered only with a non-empty deck
        return endTurn({
          ...state,
          deck: state.deck.slice(0, -1),
          hands: replaceAt(state.hands, seat, withCard(state.hands[seat] ?? [], card)),
        });
      }
      case 'end':
        return endTurn(state);
      case 'give': {
        const to = state.pending?.to ?? state.active;
        const given = action.card;
        if (given === null) return { ...state, pending: null };
        const hands = state.hands.map((hand, i) => {
          if (i === seat) return without(hand, given);
          if (i === to) return withCard(hand, given);
          return hand;
        });
        return { ...state, hands, pending: null };
      }
    }
  },

  defaultAction: (state, seat) => {
    if (state.pending !== null) {
      const hand = state.hands[seat] ?? [];
      return { type: 'give', card: hand.length === 0 ? null : Math.min(...hand) };
    }
    return state.deck.length > 0 ? { type: 'draw' } : { type: 'end' };
  },

  viewFor: (state, viewer: Viewer): RaceView => ({
    hand: viewer === 'spectator' ? null : (state.hands[viewer] ?? []),
    handSizes: state.hands.map((hand) => hand.length),
    deckSize: state.deck.length,
    scores: state.scores,
    active: state.active,
    pending: state.pending,
  }),

  result: (state): Outcome => {
    if (state.end === null) return { status: 'playing' };
    const best = [...new Set(state.scores)].sort((a, b) => b - a);
    return {
      status: 'over',
      ranking: best.map((score) =>
        state.scores.flatMap((other, seat) => (other === score ? [seat] : [])),
      ),
      reason: state.end,
    };
  },

  isUndoable: (_before, _seat, action) => action.type === 'play' && action.card !== GIVE_CARD,

  rngOf: (state) => [state.rng],

  scramble: (state, viewer, seed) => {
    // Pool every card the viewer cannot see, shuffle it, and deal it back with the same sizes.
    const hidden = state.hands.flatMap((hand, seat) => (seat === viewer ? [] : hand));
    const [pool] = shuffle(seedRng(seed), [...hidden, ...state.deck]);
    let next = 0;
    const take = (count: number): number[] => pool.slice(next, (next += count));
    const hands = state.hands.map((hand, seat) =>
      seat === viewer ? hand : take(hand.length).sort((a, b) => a - b),
    );
    const deck = take(state.deck.length);
    return { ...state, hands, deck, rng: seedRng(deriveSeed(seed, 'rng')) };
  },
});
