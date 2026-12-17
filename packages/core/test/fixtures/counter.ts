import { defineGame } from '../../src/contract.js';
import type { Seat } from '../../src/contract.js';

/** State of the counter game: pure JSON. */
export interface CounterState {
  readonly total: number;
  readonly active: Seat;
  readonly seats: number;
  /** The seat that reached the target, or `null` while the game runs. */
  readonly winner: Seat | null;
}

/** Add 1 or 2 to the total (undoable), or pass the turn (not undoable). */
export type CounterAction = { readonly type: 'add'; readonly n: 1 | 2 } | { readonly type: 'pass' };

const TARGET = 10;

/**
 * A tiny reference game for the tests: each seat in turn adds 1 or 2 to a
 * shared total, or passes. The seat that brings the total to 10 or more wins.
 * Adding is undoable (it reveals nothing), passing is not (it hands over the turn).
 */
export const counter = defineGame<CounterState, CounterAction, CounterState>({
  name: 'counter',
  version: '1.0.0',
  seats: { min: 2, max: 3 },
  setup: ({ seats }) => ({ total: 0, active: 0, seats, winner: null }),
  awaiting: (state) => (state.winner === null ? [{ seat: state.active, kind: 'play' }] : []),
  legalActions: (state, seat) =>
    state.winner === null && seat === state.active
      ? [{ type: 'add', n: 1 }, { type: 'add', n: 2 }, { type: 'pass' }]
      : [],
  apply: (state, seat, action) => {
    if (action.type === 'pass') return { ...state, active: (seat + 1) % state.seats };
    const total = state.total + action.n;
    return { ...state, total, winner: total >= TARGET ? seat : null };
  },
  defaultAction: () => ({ type: 'add', n: 1 }),
  viewFor: (state) => state,
  result: (state) =>
    state.winner === null
      ? { status: 'playing' }
      : {
          status: 'over',
          ranking: [
            [state.winner],
            Array.from({ length: state.seats }, (_, seat) => seat).filter(
              (seat) => seat !== state.winner,
            ),
          ],
          reason: 'target',
        },
  isUndoable: (_before, _seat, action) => action.type === 'add',
});
