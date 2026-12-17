import { defineGame } from '@boardwarden/core';
import type { Outcome, Seat } from '@boardwarden/core';

/** A number a seat can pick. */
export type DuelPick = 1 | 2 | 3;

/** State of `duel`: the pick of each seat, `null` until it has picked. */
export interface DuelState {
  readonly picks: readonly (DuelPick | null)[];
}

/** The only action of `duel`: pick a number. */
export interface DuelAction {
  readonly pick: DuelPick;
}

/** What a viewer sees: nothing until both seats have picked, then both picks. */
export type DuelView = 'hidden' | { readonly picks: readonly (DuelPick | null)[] };

const PICKS: readonly DuelPick[] = [1, 2, 3];

const bothPicked = (state: DuelState): boolean => state.picks.every((pick) => pick !== null);

/**
 * A two-seat test game where both seats are awaited together: each picks 1, 2 or 3 without
 * seeing the other's pick, and the higher pick wins (a tie is shared). Nothing is undoable.
 */
export const duel = defineGame<DuelState, DuelAction, DuelView>({
  name: 'duel',
  version: '1.0.0',
  seats: { min: 2, max: 2 },
  setup: ({ seats }) => ({ picks: Array.from({ length: seats }, () => null) }),
  awaiting: (state) =>
    state.picks.flatMap((pick, seat) => (pick === null ? [{ seat, kind: 'pick' }] : [])),
  legalActions: (state, seat) =>
    state.picks[seat] === null ? PICKS.map((pick) => ({ pick })) : [],
  apply: (state, seat, action) => ({
    picks: state.picks.map((pick, i) => (i === seat ? action.pick : pick)),
  }),
  defaultAction: () => ({ pick: 1 }),
  viewFor: (state) => (bothPicked(state) ? { picks: state.picks } : 'hidden'),
  result: (state): Outcome => {
    const [a, b] = state.picks;
    if (a === null || b === null || a === undefined || b === undefined) {
      return { status: 'playing' };
    }
    const ranking: Seat[][] = a === b ? [[0, 1]] : a > b ? [[0], [1]] : [[1], [0]];
    return { status: 'over', ranking, reason: a === b ? 'tie' : 'higher' };
  },
});
