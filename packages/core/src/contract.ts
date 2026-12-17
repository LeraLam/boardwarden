import { BoardwardenError } from './errors.js';
import type { RngState } from './rng.js';

/** A seat number: an integer in `[0, seats - 1]`, fixed for the whole game. */
export type Seat = number;

/**
 * Whoever a view is built for: a seat, or `'spectator'` for someone who
 * plays no seat and sees only public information.
 */
export type Viewer = Seat | 'spectator';

/** One thing the game is waiting for: a seat, and the kind of request. */
export interface Expectation {
  /** The seat that must play. */
  readonly seat: Seat;
  /** The kind of request (for example `'play'` or `'discard'`), meaningful to the game and its interface. */
  readonly kind: string;
}

/**
 * Where a game stands: still running, or over with a ranking.
 *
 * `ranking` lists groups of seats from best to worst; seats that tie share
 * one group, so `[[2], [0, 1]]` means seat 2 won and seats 0 and 1 tied
 * for second place.
 */
export type Outcome =
  | {
      /** The match is still running. */
      readonly status: 'playing';
    }
  | {
      /** The match has ended. */
      readonly status: 'over';
      /** Groups of seats from best to worst; tied seats share a group. */
      readonly ranking: readonly (readonly Seat[])[];
      /** Why the match ended, for display and logs. */
      readonly reason: string;
    };

/** What `setup` receives to build the initial state. */
export interface SetupContext<O> {
  /** Opaque string supplied by the server; the only source of randomness (feed it to `seedRng`). */
  readonly seed: string;
  /** Number of seats in this game, within the game's `seats` bounds. */
  readonly seats: number;
  /** The options, already validated by `parseOptions` (or `undefined` when the game has none). */
  readonly options: O;
}

/**
 * A board game, as a plain object of pure functions over a JSON state.
 *
 * The server-side runtime only calls these functions; a game never does I/O.
 *
 * Rules every game follows:
 *
 * - **The state `S` is pure JSON**: objects, arrays, strings, finite numbers,
 *   booleans and `null`. No class instance, `Map`, `Set`, function or `Date`.
 * - **Randomness goes through the core generator** (`seedRng`, `nextInt`,
 *   `shuffle`), whose state lives inside the game state. Never use
 *   `Math.random` or a clock.
 * - **Functions are pure and deterministic**: the same inputs always give the
 *   same output, so a game replays exactly from its journal.
 *
 * @typeParam S - Game state (pure JSON).
 * @typeParam A - An action a seat can play (pure JSON).
 * @typeParam V - What a viewer is allowed to see (pure JSON).
 * @typeParam O - Game options; `undefined` when the game has none.
 */
export interface GameDefinition<S, A, V, O = undefined> {
  /** Unique, non-empty identifier of the game, for example `'tic-tac-toe'`. */
  readonly name: string;
  /** Non-empty version of the rules. A game in progress is replayed with the version that started it. */
  readonly version: string;
  /** Allowed number of seats; both bounds are integers with `1 <= min <= max`. */
  readonly seats: {
    /** Fewest seats the game can be played with. */
    readonly min: number;
    /** Most seats the game can be played with. */
    readonly max: number;
  };
  /**
   * Optional. Validates and normalises the raw options received from the
   * outside (a lobby form, a request), given the chosen number of seats.
   * Throws a `BoardwardenError` with code `invalid_options` to reject them.
   *
   * @param raw - Untrusted value, any JSON.
   * @param seats - Number of seats of the game being created.
   * @returns Options ready to be passed to `setup`.
   */
  parseOptions?(raw: unknown, seats: number): O;
  /**
   * Builds the initial state. Seed the generator from `ctx.seed` and store
   * its state in the returned game state.
   *
   * @param ctx - Seed, number of seats and validated options.
   * @returns The initial state.
   */
  setup(ctx: SetupContext<O>): S;
  /**
   * Lists the seats the game is waiting for, each with the kind of request.
   * May return several seats (a defender during an attacker's turn); their
   * actions are then taken in order of reception.
   * Must be empty when the game is over.
   *
   * @param state - Current state.
   * @returns The awaited seats; empty when the game is over.
   */
  awaiting(state: S): readonly Expectation[];
  /**
   * Lists every action `seat` may play now. It is exhaustive: an action
   * absent from this list is refused, and there is no separate `isLegal`.
   * A choice with too many combinations is split into elementary actions
   * (for example "place one ship on sector X", repeated, then "finish").
   *
   * @param state - Current state.
   * @param seat - The seat asking.
   * @returns The legal actions; empty when `seat` is not awaited.
   */
  legalActions(state: S, seat: Seat): readonly A[];
  /**
   * Plays `action` for `seat` and returns the new state. Never mutates
   * `state`. May assume the action is legal: the runtime has checked it
   * against `legalActions`.
   *
   * @param state - Current state, left untouched.
   * @param seat - The seat that plays.
   * @param action - A legal action of that seat.
   * @returns A new state.
   */
  apply(state: S, seat: Seat, action: A): S;
  /**
   * The action played in place of an absent or timed-out seat. Always
   * legal, and repeatedly applying it must eventually end the game.
   *
   * @param state - Current state.
   * @param seat - An awaited seat.
   * @returns One of `legalActions(state, seat)`.
   */
  defaultAction(state: S, seat: Seat): A;
  /**
   * Everything `viewer` is allowed to see, and nothing more. This is the
   * only source of what reaches a client: hidden information (other hands,
   * deck order, generator state) must not appear in it. A view may carry
   * events (such as "drew 2 cards") for animation.
   *
   * @param state - Current state.
   * @param viewer - A seat, or `'spectator'`.
   * @returns The view for that viewer.
   */
  viewFor(state: S, viewer: Viewer): V;
  /**
   * Tells whether the game is still running or over; when over, gives the
   * ranking and the reason.
   *
   * @param state - Current state.
   * @returns The outcome.
   */
  result(state: S): Outcome;
  /**
   * Optional. Tells whether an action just applied can be undone by its
   * author. Without it, no action is undoable.
   *
   * Returning `true` is necessary, not sufficient: the referee keeps an
   * action provisional (undoable) only when, in addition, the game is not
   * over after it and its author is then the only awaited seat. An action
   * that passes the turn is therefore never undoable, whatever this returns.
   *
   * Never declare undoable an action that draws at random or reveals hidden
   * information to its author. The verification kit (`undo_reveals_nothing`
   * in `@boardwarden/core/testing`) checks every action declared undoable:
   * it must also be legal on a state where everything hidden from its author
   * is scrambled, and give the author the same view there. A random draw that
   * the author cannot see is not detected by that check; it is detected when
   * the game provides `rngOf` (the `generator` check: an undoable action must
   * leave every generator unchanged). See the limits of `checkGame`.
   *
   * @param before - State before the action.
   * @param seat - The author.
   * @param action - The action applied.
   * @param after - State after the action.
   * @returns `true` if the author may undo it.
   */
  isUndoable?(before: S, seat: Seat, action: A, after: S): boolean;
  /**
   * Optional. Returns a state where everything `viewer` cannot see is
   * randomised, AND where the generator state stored in the game state is
   * replaced, so that future draws are hidden from everyone. Public parts
   * are kept as they are.
   *
   * Required for a game with hidden information, so the leak checks and the
   * undo check of the verification kit can run: they compare what `viewer`
   * sees on the real state and on the scrambled one.
   *
   * @param state - Current state, left untouched.
   * @param viewer - The viewer whose knowledge is kept.
   * @param seed - Seed to draw the randomisation from (not the game's own).
   * @returns A scrambled state.
   */
  scramble?(state: S, viewer: Viewer, seed: string): S;
  /**
   * Optional. Returns every generator stored in the state, as a list (empty
   * if the state holds none). It lets the verification kit see that an
   * action drew at random (the `generator` check of
   * `@boardwarden/core/testing`).
   *
   * @param state - Current state, left untouched.
   * @returns All the generators stored in `state`.
   */
  rngOf?(state: S): readonly RngState[];
}

/** Throws `invalid_game`; `field` is quoted in the hint so the faulty field is named exactly. */
function invalid(field: string, problem: string, fix: string): never {
  throw new BoardwardenError(
    'invalid_game',
    `Invalid game definition: ${field} ${problem}.`,
    `${fix} (field "${field}" of the object passed to defineGame).`,
  );
}

/** Checks one seat bound and returns it as a number. */
function checkBound(seats: Record<string, unknown>, bound: 'min' | 'max'): number {
  const value = seats[bound];
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return invalid(
      `seats.${bound}`,
      'must be an integer',
      `Set it to a whole number such as ${bound === 'min' ? '2' : '4'}`,
    );
  }
  return value;
}

const REQUIRED_FUNCTIONS = [
  'setup',
  'awaiting',
  'legalActions',
  'apply',
  'defaultAction',
  'viewFor',
  'result',
] as const;

const OPTIONAL_FUNCTIONS = ['parseOptions', 'isUndoable', 'scramble', 'rngOf'] as const;

/**
 * Validates a game definition and returns it frozen.
 *
 * Checks that `name` and `version` are non-empty strings, that `seats.min`
 * and `seats.max` are integers with `1 <= min <= max`, that the seven
 * required functions are present, and that `parseOptions`, `isUndoable`,
 * `scramble` and `rngOf`, when present, are functions.
 *
 * The result is a new frozen object built from exactly the contract's
 * fields (its `seats` is a frozen copy too), equal to a plain-object input;
 * the caller's object is not modified. The state and the functions
 * themselves are not frozen. Class instances work too (their prototype
 * methods are copied), but the runtime calls each function as a method of
 * the returned copy, so `this` is that frozen copy, not the instance: its
 * class fields and private members are not there. A game's functions must
 * not rely on `this`; prefer plain objects or arrow functions.
 *
 * @param definition - The game.
 * @returns The same game, frozen.
 * @throws {BoardwardenError} `invalid_game`, with a `hint` naming the faulty field.
 */
export function defineGame<S, A, V, O = undefined>(
  definition: GameDefinition<S, A, V, O>,
): GameDefinition<S, A, V, O> {
  const raw: unknown = definition;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    invalid(
      'definition',
      'must be an object',
      'Pass a game object such as { name, version, seats, setup, ... }',
    );
  }
  const source = raw as Record<string, unknown>;
  for (const field of ['name', 'version']) {
    const value = source[field];
    if (typeof value !== 'string' || value === '') {
      invalid(
        field,
        'must be a non-empty string',
        `Set it to a short non-empty string such as "my-game"`,
      );
    }
  }
  const seats = source.seats;
  if (typeof seats !== 'object' || seats === null) {
    invalid(
      'seats',
      'must be an object { min, max }',
      'Set it to an object such as { min: 2, max: 4 }',
    );
  }
  const bounds = seats as Record<string, unknown>;
  const min = checkBound(bounds, 'min');
  const max = checkBound(bounds, 'max');
  if (min < 1) invalid('seats.min', 'must be at least 1', 'Set it to 1 or more');
  if (min > max) {
    invalid(
      'seats.max',
      'must be greater than or equal to seats.min',
      'Raise it or lower seats.min',
    );
  }
  const result: Record<string, unknown> = {
    name: source.name,
    version: source.version,
    seats: Object.freeze({ min, max }),
  };
  for (const field of REQUIRED_FUNCTIONS) {
    if (typeof source[field] !== 'function') {
      invalid(
        field,
        'is required and must be a function',
        `Add a "${field}" function, see GameDefinition`,
      );
    }
    result[field] = source[field];
  }
  for (const field of OPTIONAL_FUNCTIONS) {
    const value = source[field];
    if (value === undefined) continue;
    if (typeof value !== 'function') {
      invalid(field, 'must be a function when present', 'Set it to a function or remove it');
    }
    result[field] = value;
  }
  return Object.freeze(result) as unknown as GameDefinition<S, A, V, O>;
}
