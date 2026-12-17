import { defineGame, nextInt, seedRng, type RngState, type Seat } from '@boardwarden/core';

/** The last square of the board: the first seat to land on it exactly wins. */
export const FINISH = 63;

/** Squares where the same move is played again (6 is the bridge, which takes precedence). */
export const GEESE: readonly number[] = [9, 14, 18, 23, 27, 32, 36, 41, 45, 50, 54, 59];

/** The bridge: landing on square 6 sends the seat to square 12. */
export const BRIDGE = { from: 6, to: 12 } as const;

/** The inn: the seat that lands here skips its next turn. */
export const INN = 19;

/** The well: the seat stays here until another seat lands on the square. */
export const WELL = 31;

/** The prison: the seat stays here until another seat lands on the square. */
export const PRISON = 52;

/** The maze: landing on square 42 sends the seat back to square 30. */
export const MAZE = { from: 42, to: 30 } as const;

/** Death: landing on square 58 sends the seat back to the start. */
export const DEATH = 58;

/** What happened while a move was resolved, in order, for display and animation. */
export type MoveEvent =
  'goose' | 'bridge' | 'inn' | 'well' | 'prison' | 'freed' | 'maze' | 'death' | 'bounce' | 'finish';

/** A summary of the last move. */
export interface LastMove {
  /** The seat that moved. */
  readonly seat: Seat;
  /** The die it rolled, from 1 to 6. */
  readonly die: number;
  /** The square it started from. */
  readonly from: number;
  /** The square it ended on. */
  readonly to: number;
  /** The special squares met on the way, in order. */
  readonly events: readonly MoveEvent[];
}

/** The state of a match, including the generator that rolls the die. */
export interface State {
  /** The square of each seat, from 0 (start) to 63. */
  readonly positions: readonly number[];
  /** Whether each seat is held in the well or the prison. */
  readonly stuck: readonly boolean[];
  /** Turns each seat still has to skip (the inn). */
  readonly skips: readonly number[];
  /** The seat whose turn it is. */
  readonly active: Seat;
  /** The seat that reached square 63, or `null`. */
  readonly winner: Seat | null;
  /** The last move, or `null` before the first roll. */
  readonly last: LastMove | null;
  /** The generator that rolls the die. */
  readonly rng: RngState;
}

/** What a seat sees: everything, except the generator. The game has no hidden information. */
export type View = Omit<State, 'rng'>;

/** Roll the die. This is the only action. */
export interface Action {
  /** The kind of action. */
  readonly type: 'roll';
}

/**
 * Builds the initial state: every seat on square 0, seat 0 to play.
 *
 * @param seed - The match seed, 32 hexadecimal characters.
 * @param seats - The number of seats.
 * @returns The initial state.
 */
export function setupState(seed: string, seats: number): State {
  return {
    positions: Array.from({ length: seats }, () => 0),
    stuck: Array.from({ length: seats }, () => false),
    skips: Array.from({ length: seats }, () => 0),
    active: 0,
    winner: null,
    last: null,
    rng: seedRng(seed),
  };
}

/** Where a seat ends up after a die, with what it met on the way; a pure walk over the board. */
function walk(
  start: number,
  die: number,
): { readonly square: number; readonly events: MoveEvent[] } {
  const events: MoveEvent[] = [];
  let square = start;
  for (;;) {
    let target = square + die;
    if (target > FINISH) {
      target = FINISH - (target - FINISH);
      events.push('bounce');
    }
    square = target;
    if (square === FINISH) {
      events.push('finish');
      return { square, events };
    }
    if (square === BRIDGE.from) {
      events.push('bridge');
      return { square: BRIDGE.to, events };
    }
    if (square === MAZE.from) {
      events.push('maze');
      return { square: MAZE.to, events };
    }
    if (square === DEATH) {
      events.push('death');
      return { square: 0, events };
    }
    if (!GEESE.includes(square)) return { square, events };
    events.push('goose');
  }
}

/** The next seat to play after `from`: not held, and not skipping (a skip is spent when passed). */
function nextSeat(from: Seat, stuck: readonly boolean[], skips: number[]): Seat {
  const seats = stuck.length;
  let seat = from;
  for (;;) {
    seat = (seat + 1) % seats;
    if (stuck[seat] === true) continue;
    const skip = skips[seat] ?? 0;
    if (skip > 0) {
      skips[seat] = skip - 1;
      continue;
    }
    return seat;
  }
}

/**
 * Plays the active seat's turn with a given die: moves it, resolves the
 * squares it meets, then passes the turn. Pure; the generator is untouched.
 *
 * A seat that would be the last one free cannot be held by the well or the
 * prison, so the game never deadlocks.
 *
 * @param state - The state before the roll, with no winner.
 * @param die - The die, from 1 to 6.
 * @returns The state after the move.
 */
export function rollDie(state: State, die: number): State {
  const seat = state.active;
  const from = state.positions[seat] ?? 0;
  const { square, events } = walk(from, die);
  const positions = state.positions.map((p, i) => (i === seat ? square : p));
  const stuck = state.stuck.slice();
  const skips = state.skips.slice();
  const last = (): LastMove => ({ seat, die, from, to: square, events });

  if (square === FINISH) {
    return { ...state, positions, winner: seat, last: last() };
  }
  if (square === INN) {
    skips[seat] = 1;
    events.push('inn');
  }
  if (square === WELL || square === PRISON) {
    const holder = positions.findIndex((p, i) => i !== seat && p === square && stuck[i] === true);
    if (holder >= 0) {
      stuck[holder] = false;
      events.push('freed');
    }
    if (stuck.filter(Boolean).length + 1 < stuck.length) {
      stuck[seat] = true;
      events.push(square === WELL ? 'well' : 'prison');
    }
  }
  return { ...state, positions, stuck, skips, active: nextSeat(seat, stuck, skips), last: last() };
}

/** Seats grouped by position, best first; the winner alone in front. */
function ranking(state: State): Seat[][] {
  const others = state.positions.map((_, seat) => seat).filter((seat) => seat !== state.winner);
  const groups: Seat[][] = [];
  const squares = [...new Set(others.map((seat) => state.positions[seat] ?? 0))].sort(
    (a, b) => b - a,
  );
  for (const square of squares) groups.push(others.filter((s) => state.positions[s] === square));
  return state.winner === null ? groups : [[state.winner], ...groups];
}

/** The Game of the Goose for two to four seats: 63 squares, one die, one action. */
export const game = defineGame<State, Action, View>({
  name: 'game-of-the-goose',
  version: '1.0.0',
  seats: { min: 2, max: 4 },
  setup: ({ seed, seats }) => setupState(seed, seats),
  awaiting: (state) => (state.winner === null ? [{ seat: state.active, kind: 'roll' }] : []),
  legalActions: (state, seat) =>
    state.winner === null && seat === state.active ? [{ type: 'roll' }] : [],
  apply: (state) => {
    const [value, rng] = nextInt(state.rng, 6);
    return { ...rollDie(state, value + 1), rng };
  },
  defaultAction: () => ({ type: 'roll' }),
  viewFor: (state) => {
    const { positions, stuck, skips, active, winner, last } = state;
    return {
      positions: positions.slice(),
      stuck: stuck.slice(),
      skips: skips.slice(),
      active,
      winner,
      last: last === null ? null : { ...last, events: last.events.slice() },
    };
  },
  result: (state) =>
    state.winner === null
      ? { status: 'playing' }
      : { status: 'over', ranking: ranking(state), reason: 'reached square 63' },
  rngOf: (state) => [state.rng],
});
