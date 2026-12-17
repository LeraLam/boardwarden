import { defineGame, deriveSeed, nextInt, seedRng } from '@boardwarden/core';
import type { RngState } from '@boardwarden/core';
import { assertGame, checkGame } from '@boardwarden/core/testing';
import { expect, it } from 'vitest';

// Each seat in turn rolls a die and moves that many squares; the first to reach square 20 wins.
interface State {
  /** The generator: pure JSON, kept in the state, never shown in a view. */
  readonly rng: RngState;
  readonly squares: readonly number[];
  readonly active: number;
  readonly lastRoll: number | null;
  readonly winner: number | null;
}
interface Action {
  readonly type: 'roll';
}
type View = Omit<State, 'rng'>;

const GOAL = 20;

const game = defineGame<State, Action, View>({
  name: 'dice-race',
  version: '1.0.0',
  seats: { min: 2, max: 4 },
  setup: (ctx) => ({
    rng: seedRng(ctx.seed),
    squares: Array.from({ length: ctx.seats }, () => 0),
    active: 0,
    lastRoll: null,
    winner: null,
  }),
  awaiting: (state) => (state.winner === null ? [{ seat: state.active, kind: 'roll' }] : []),
  legalActions: (state, seat) =>
    state.winner === null && seat === state.active ? [{ type: 'roll' }] : [],
  apply: (state, seat) => {
    const [draw, rng] = nextInt(state.rng, 6); // 0 to 5
    const roll = draw + 1;
    const squares = state.squares.map((square, i) => (i === seat ? square + roll : square));
    return {
      rng,
      squares,
      active: (seat + 1) % squares.length,
      lastRoll: roll,
      winner: (squares[seat] ?? 0) >= GOAL ? seat : null,
    };
  },
  defaultAction: () => ({ type: 'roll' }),
  // Everything but the generator: whoever knew it could predict every roll.
  viewFor: (state) => ({
    squares: state.squares,
    active: state.active,
    lastRoll: state.lastRoll,
    winner: state.winner,
  }),
  result: (state) =>
    state.winner === null
      ? { status: 'playing' }
      : {
          status: 'over',
          ranking: [
            [state.winner],
            state.squares.flatMap((_, seat) => (seat === state.winner ? [] : [seat])),
          ],
          reason: 'goal',
        },
  // The only hidden information is the future rolls: replace the generator.
  scramble: (state, _viewer, seed) => ({ ...state, rng: seedRng(deriveSeed(seed, 'rng')) }),
  // Draws nothing: returns the generators kept in the state, for the kit's `generator` check.
  rngOf: (state) => [state.rng],
});

it('keeps the game contract', () => {
  assertGame(game);
});

it('lets the kit check its generator', () => {
  expect(checkGame(game).skipped).not.toContain('generator');
});

it('keeps its generator in the state, and draws from it', () => {
  const state = game.setup({
    seed: '00112233445566778899aabbccddeeff',
    seats: 2,
    options: undefined,
  });
  expect(game.rngOf?.(state)).toEqual([state.rng]);
  expect(game.apply(state, 0, { type: 'roll' }).rng).not.toEqual(state.rng);
});
