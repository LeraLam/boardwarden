import { defineGame } from '@boardwarden/core';

interface State {
  readonly total: number;
  readonly active: number;
  readonly winner: number | null;
}
type Action = { readonly type: 'add'; readonly n: 1 | 2 };

// Two seats add 1 or 2 to a shared total; whoever reaches 10 wins.
export const game = defineGame<State, Action, State>({
  name: 'race-to-ten',
  version: '1.0.0',
  seats: { min: 2, max: 2 },
  setup: () => ({ total: 0, active: 0, winner: null }),
  awaiting: (state) => (state.winner === null ? [{ seat: state.active, kind: 'play' }] : []),
  legalActions: (state, seat) =>
    state.winner === null && seat === state.active
      ? [
          { type: 'add', n: 1 },
          { type: 'add', n: 2 },
        ]
      : [],
  apply: (state, seat, action) => {
    const total = state.total + action.n;
    return { total, active: (seat + 1) % 2, winner: total >= 10 ? seat : null };
  },
  defaultAction: () => ({ type: 'add', n: 1 }),
  viewFor: (state) => state,
  result: (state) =>
    state.winner === null
      ? { status: 'playing' }
      : { status: 'over', ranking: [[state.winner], [1 - state.winner]], reason: 'target' },
});
