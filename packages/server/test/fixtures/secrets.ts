import { defineGame, deriveSeed, seedRng, shuffle } from '@boardwarden/core';
import type { Outcome, RngState, Seat } from '@boardwarden/core';

/** State of `secrets`: every hand, whose turn it is, and the generator the hands were drawn with. */
export interface SecretsState {
  /** One hand of markers per seat, each `secret-<seat>-<n>`. */
  readonly hands: readonly (readonly string[])[];
  /** The seat that discards next. */
  readonly turn: Seat;
  /** The generator, after the hands were drawn. */
  readonly rng: RngState;
}

/** The only action of `secrets`: discard a marker of one's hand, face down. */
export interface SecretsAction {
  readonly discard: string;
}

/** What a viewer sees: its own hand (none for the spectator), the size of every hand, the turn. */
export interface SecretsView {
  readonly hand: readonly string[] | null;
  readonly sizes: readonly number[];
  readonly turn: Seat;
}

const HAND_SIZE = 3;
/** The markers are numbered from 0 to `NUMBERS - 1`. */
const NUMBERS = 100;

/** One hand per seat, `sizes[seat]` markers long, numbers drawn from `rng` without repeat. */
function deal(rng: RngState, sizes: readonly number[]): readonly [string[][], RngState] {
  const [numbers, next] = shuffle(
    rng,
    Array.from({ length: NUMBERS }, (_, n) => n),
  );
  let taken = 0;
  const hands = sizes.map((size, seat) =>
    numbers.slice(taken, (taken += size)).map((n) => `secret-${String(seat)}-${String(n)}`),
  );
  return [hands, next];
}

const isOver = (state: SecretsState): boolean => state.hands.every((hand) => hand.length === 0);

/**
 * A three-seat test game where every seat holds secrets: each seat is dealt three markers
 * `secret-<seat>-<n>`, drawn with the core generator, and sees only its own hand and the size of
 * the others. In turn, each seat discards one of its markers face down; the match ends, a tie,
 * once every hand is empty. Nothing is undoable.
 */
export const secrets = defineGame<SecretsState, SecretsAction, SecretsView>({
  name: 'secrets',
  version: '1.0.0',
  seats: { min: 3, max: 3 },
  setup: ({ seed, seats }) => {
    const [hands, rng] = deal(
      seedRng(seed),
      Array.from({ length: seats }, () => HAND_SIZE),
    );
    return { hands, turn: 0, rng };
  },
  awaiting: (state) => (isOver(state) ? [] : [{ seat: state.turn, kind: 'discard' }]),
  legalActions: (state, seat) =>
    seat === state.turn ? (state.hands[seat] ?? []).map((discard) => ({ discard })) : [],
  apply: (state, seat, action) => {
    const hands = state.hands.map((hand, i) =>
      i === seat ? hand.filter((marker) => marker !== action.discard) : hand,
    );
    // The next seat that still holds a marker, the seat itself last.
    const next = Array.from({ length: hands.length }, (_, i) => (seat + 1 + i) % hands.length).find(
      (other) => (hands[other]?.length ?? 0) > 0,
    );
    return { ...state, hands, turn: next ?? seat };
  },
  defaultAction: (state, seat) => ({ discard: state.hands[seat]?.[0] ?? '' }),
  viewFor: (state, viewer) => ({
    hand: viewer === 'spectator' ? null : (state.hands[viewer] ?? []),
    sizes: state.hands.map((hand) => hand.length),
    turn: state.turn,
  }),
  result: (state): Outcome =>
    isOver(state)
      ? { status: 'over', ranking: [state.hands.map((_, seat) => seat)], reason: 'empty' }
      : { status: 'playing' },
  rngOf: (state) => [state.rng],
  scramble: (state, viewer, seed) => {
    // Deal new markers to every hand the viewer cannot see, with the same sizes.
    const [dealt] = deal(
      seedRng(seed),
      state.hands.map((hand) => hand.length),
    );
    const hands = state.hands.map((hand, seat) => (seat === viewer ? hand : (dealt[seat] ?? [])));
    return { ...state, hands, rng: seedRng(deriveSeed(seed, 'rng')) };
  },
});
