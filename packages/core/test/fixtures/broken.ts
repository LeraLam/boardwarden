import { defineGame } from '../../src/contract.js';
import type { Seat } from '../../src/contract.js';
import { nextInt, shuffle } from '../../src/rng.js';
import type { RngState } from '../../src/rng.js';
import { race } from './race.js';
import type { RaceAction, RaceState } from './race.js';

// Variants of `race`, each with exactly one defect, used to show that the
// verification kit names the right failure. Every other function is race's own.

/** Four copies of each value from 1 to 10, as in race. */
function fullDeck(): number[] {
  return Array.from({ length: 40 }, (_, i) => Math.floor(i / 4) + 1);
}

/** Defect: `apply` writes into the state it receives. Expected failure: `purity`. */
export const mutatingApply = defineGame({
  ...race,
  apply: (state, seat, action) => {
    const next = race.apply(state, seat, action);
    (state as { active: Seat }).active = next.active;
    return next;
  },
});

/** Defect: `setup` picks the first seat with `Math.random`. Expected failure: `purity`. */
export const randomSetup = defineGame({
  ...race,
  setup: (ctx) => ({ ...race.setup(ctx), active: Math.floor(Math.random() * ctx.seats) }),
});

/** Defect: `viewFor` shows every hand to every viewer. Expected failure: `non_interference`. */
export const leakyView = defineGame({
  ...race,
  viewFor: (state, viewer) => {
    const view = { ...race.viewFor(state, viewer), hands: state.hands };
    return view;
  },
});

/**
 * Defect: the view carries a `Date` made from the hidden top card of the deck.
 * A canonical comparison reads a `Date` as `{}`, but `JSON.stringify` writes
 * its value, so the card would reach the client. Expected failure: `non_interference`.
 */
export const dateView = defineGame({
  ...race,
  viewFor: (state, viewer) => {
    const view = {
      ...race.viewFor(state, viewer),
      stamp: new Date((state.deck.at(-1) ?? 0) * 1000),
    };
    return view;
  },
});

/**
 * Defect: while the deck is not empty, `legalActions` offers `end` only when
 * the next seat holds a 10, so the active seat learns about a hidden hand.
 * Expected failure: `non_interference`.
 */
export const leakyLegal = defineGame({
  ...race,
  legalActions: (state, seat): readonly RaceAction[] => {
    const legal = race.legalActions(state, seat);
    const next = state.hands[(seat + 1) % state.seats] ?? [];
    if (state.pending !== null || state.deck.length === 0 || next.includes(10)) return legal;
    return legal.filter((action) => action.type !== 'end');
  },
});

/**
 * Defect: the kind of request of an awaited seat tells whether the seat after
 * it holds a 10. Expected failure: `non_interference`.
 */
export const leakyAwaiting = defineGame({
  ...race,
  awaiting: (state) =>
    race.awaiting(state).map((expectation) => {
      const next = state.hands[(expectation.seat + 1) % state.seats] ?? [];
      return next.includes(10) ? { ...expectation, kind: `${expectation.kind}-wary` } : expectation;
    }),
});

/**
 * Defect: `isUndoable` also accepts `draw`, which reveals a hidden card to its
 * author. Expected failure: `undo_reveals_nothing`.
 */
export const undoableDraw = defineGame({
  ...race,
  isUndoable: (before, seat, action, after) =>
    action.type === 'draw' || race.isUndoable?.(before, seat, action, after) === true,
});

/**
 * Defect: a card played (declared undoable) also advances the generator, which
 * the author cannot see: the hidden draw changes nothing in its view.
 * Expected failure: `generator` (`undo_reveals_nothing` does not see it).
 */
export const undoableSilentDraw = defineGame({
  ...race,
  apply: (state, seat, action) => {
    const next = race.apply(state, seat, action);
    if (action.type !== 'play') return next;
    const [, rng] = nextInt(next.rng, 2);
    return { ...next, rng };
  },
});

/** Defect: `scramble` keeps the generator of the state. Expected failure: `generator`. */
export const scrambleKeepsRng = defineGame({
  ...race,
  scramble: (state, viewer, seed) =>
    ({ ...race.scramble?.(state, viewer, seed), rng: state.rng }) as RaceState,
});

/**
 * Defect: `rngOf` returns `generators`, which is not a list of valid generator
 * states. Expected failure: `generator`.
 */
export function badRngOf(generators: unknown) {
  return defineGame({ ...race, rngOf: () => generators as readonly RngState[] });
}

/** Defect: `defaultAction` returns a card nobody holds. Expected failure: `default_action`. */
export const illegalDefault = defineGame({
  ...race,
  defaultAction: (): RaceAction => ({ type: 'play', card: 99 }),
});

/** Defect: `setup` stores a `Map` in the state. Expected failure: `json`. */
export const mapState = defineGame({
  ...race,
  setup: (ctx) => {
    const state = { ...race.setup(ctx), seen: new Map<Seat, number>() };
    return state;
  },
});

/**
 * Defect: the deck is refilled with a fresh shuffled deck before its last card
 * is drawn, so a game where nobody reaches the target never ends.
 * Expected failure: `default_terminates`.
 */
export const endless = defineGame({
  ...race,
  apply: (state, seat, action) => {
    if (action.type !== 'draw' || state.deck.length !== 1) return race.apply(state, seat, action);
    const [refill, rng] = shuffle(state.rng, fullDeck());
    const refilled: RaceState = { ...state, deck: [...refill, ...state.deck], rng };
    return race.apply(refilled, seat, action);
  },
});

/** Defect: `legalActions` offers `end` to seats that are not awaited. Expected failure: `idle_seats`. */
export const busyIdle = defineGame({
  ...race,
  legalActions: (state, seat): readonly RaceAction[] => {
    const legal = race.legalActions(state, seat);
    return legal.length === 0 && state.end === null ? [{ type: 'end' }] : legal;
  },
});
