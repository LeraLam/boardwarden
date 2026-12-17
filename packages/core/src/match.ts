import { canonical } from './canonical.js';
import type { GameDefinition, Seat, Viewer } from './contract.js';
import { BoardwardenError } from './errors.js';
import { seedRng } from './rng.js';

/**
 * What a match is created from: everything needed, with the game's name and
 * version, to replay it from scratch.
 *
 * @typeParam O - Game options; `undefined` when the game has none.
 */
export interface MatchInit<O> {
  /** Opaque seed string, 32 hexadecimal characters (see `seedRng`). */
  readonly seed: string;
  /** Number of seats, an integer within the game's `seats` bounds. */
  readonly seats: number;
  /** The options, already validated by the game's `parseOptions`. */
  readonly options: O;
}

/**
 * One action that its author can still take back.
 *
 * Server-side only, like the {@link Match} that holds it: `before` is a full
 * state, hidden information included.
 *
 * @typeParam S - Game state.
 * @typeParam A - Game action.
 */
export interface ProvisionalEntry<S, A> {
  /** The seat that played the action. */
  readonly seat: Seat;
  /** The action played: the matching item of `legalActions`, not the object the caller sent. */
  readonly action: A;
  /** The state just before the action, restored if it is undone. */
  readonly before: S;
}

/**
 * A game in progress: its starting parameters, current state, number of
 * actions and undos applied so far, and the actions that can still be undone.
 *
 * A `Match` is immutable: `play` and `undo` return a new one.
 *
 * Server-side only: never send a `Match` to a client. It holds the seed
 * (`init.seed`, which never leaves the server), the hidden parts of the state
 * and the states before provisional actions. Send each client
 * {@link viewOf} instead.
 *
 * @typeParam S - Game state.
 * @typeParam A - Game action.
 * @typeParam O - Game options.
 */
export interface Match<S, A, O> {
  /** The parameters the match was started with. */
  readonly init: MatchInit<O>;
  /** The current state, including provisional actions. */
  readonly state: S;
  /** Number of actions and undos applied since the start; `0` right after `startMatch`. */
  readonly version: number;
  /**
   * The author's undoable actions since the last point of no return, oldest
   * first. They are all by the same seat, the only seat awaited while they
   * exist (see {@link play}).
   */
  readonly provisional: readonly ProvisionalEntry<S, A>[];
}

/**
 * Starts a match: checks the seats and the seed, then builds the initial
 * state with the game's `setup`.
 *
 * The result is at version 0 with no provisional action.
 *
 * @param game - The game.
 * @param init - Seed, number of seats and validated options.
 * @returns The new match.
 * @throws {BoardwardenError} `invalid_seats` if `init.seats` is not an integer within `game.seats`; `invalid_seed` if the seed is not valid for `seedRng`.
 */
export function startMatch<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  init: MatchInit<O>,
): Match<S, A, O> {
  const { min, max } = game.seats;
  if (!Number.isInteger(init.seats) || init.seats < min || init.seats > max) {
    throw new BoardwardenError(
      'invalid_seats',
      `Cannot start "${game.name}" with ${String(init.seats)} seats: it supports ${String(min)} to ${String(max)}.`,
      `Pass an integer between ${String(min)} and ${String(max)} as init.seats.`,
    );
  }
  seedRng(init.seed);
  const state = game.setup({ seed: init.seed, seats: init.seats, options: init.options });
  return { init, state, version: 0, provisional: [] };
}

/** Whether `seat` is a valid seat of this match and the game awaits it in `state`. */
export function isAwaited<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  match: Match<S, A, O>,
  state: S,
  seat: Seat,
): boolean {
  if (!Number.isInteger(seat) || seat < 0 || seat >= match.init.seats) return false;
  return game.awaiting(state).some((expectation) => expectation.seat === seat);
}

/** Whether `seat` is awaited in `state` and no other seat is. */
function isSoleAwaited<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  state: S,
  seat: Seat,
): boolean {
  const awaited = game.awaiting(state);
  return awaited.length > 0 && awaited.every((expectation) => expectation.seat === seat);
}

/**
 * Plays one action for a seat and returns the new match.
 *
 * Checks, in this order: the game is not over, the seat is awaited, the
 * action equals (key order ignored) one of `legalActions(state, seat)`. The
 * matching legal action, not the object received, is what `apply` gets and
 * what is recorded.
 *
 * The action becomes provisional, and is appended to `provisional` with the
 * state before it, when all of these hold: the game's `isUndoable` returns
 * `true` for it, the game is not over after it, and its author is then the
 * only awaited seat. Otherwise the action is a point of no return and
 * `provisional` is emptied. So while provisional actions exist nobody but
 * their author can play: no action is ever applied to a situation that its
 * author has not seen.
 *
 * The version increases by 1. The received match is never modified.
 *
 * @param game - The game.
 * @param match - The match to play on.
 * @param seat - The seat that plays; any value is accepted, an invalid seat is simply not awaited.
 * @param action - The action.
 * @returns The new match.
 * @throws {BoardwardenError} `game_over`, `not_awaited` or `illegal_action`.
 */
export function play<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  match: Match<S, A, O>,
  seat: Seat,
  action: A,
): Match<S, A, O> {
  const { state } = match;
  if (game.result(state).status === 'over') {
    throw new BoardwardenError(
      'game_over',
      `Cannot play: the game "${game.name}" is over.`,
      'Read the final ranking with game.result(state) instead of sending more actions.',
    );
  }
  if (!isAwaited(game, match, state, seat)) {
    throw new BoardwardenError(
      'not_awaited',
      `Seat ${String(seat)} is not awaited.`,
      'Play only for a seat listed by game.awaiting(state).',
    );
  }
  const wanted = canonical(action);
  const legal = game.legalActions(state, seat).find((candidate) => canonical(candidate) === wanted);
  if (legal === undefined) {
    throw new BoardwardenError(
      'illegal_action',
      `Seat ${String(seat)} cannot play this action.`,
      'Pick one of game.legalActions(state, seat).',
    );
  }
  const after = game.apply(state, seat, legal);
  const undoable =
    game.isUndoable?.(state, seat, legal, after) === true &&
    game.result(after).status === 'playing' &&
    isSoleAwaited(game, after, seat);
  return {
    init: match.init,
    state: after,
    version: match.version + 1,
    provisional: undoable ? [...match.provisional, { seat, action: legal, before: state }] : [],
  };
}

/**
 * Tells whether `seat` can currently undo: it is the author of at least one
 * provisional action. Any other value, including an invalid seat, gives `false`.
 *
 * @param match - The match.
 * @param seat - The seat asking.
 * @returns `true` if `undo(game, match, seat)` would succeed.
 */
export function canUndo<S, A, O>(match: Match<S, A, O>, seat: Seat): boolean {
  return match.provisional[0]?.seat === seat;
}

/**
 * Takes back the author's last provisional action: the state returns to what
 * it was just before it, and the action leaves `provisional`.
 *
 * The version increases by 1 (an undo is recorded, not erased). The received
 * match is never modified.
 *
 * @param game - The game (unused for the rollback itself; kept for symmetry with `play`).
 * @param match - The match.
 * @param seat - The seat asking to undo; an invalid seat is simply refused.
 * @returns The new match.
 * @throws {BoardwardenError} `nothing_to_undo` if there is no provisional action or `seat` is not its author.
 */
export function undo<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  match: Match<S, A, O>,
  seat: Seat,
): Match<S, A, O> {
  const last = match.provisional[match.provisional.length - 1];
  if (last === undefined || !canUndo(match, seat)) {
    throw new BoardwardenError(
      'nothing_to_undo',
      `Seat ${String(seat)} has nothing to undo in "${game.name}".`,
      'Offer undo only while canUndo(match, seat) is true.',
    );
  }
  return {
    init: match.init,
    state: last.before,
    version: match.version + 1,
    provisional: match.provisional.slice(0, -1),
  };
}

/**
 * The last state nobody can take back: the state before the first
 * provisional action, or the current state when there is none.
 *
 * @param match - The match.
 * @returns The committed state.
 */
export function committedState<S, A, O>(match: Match<S, A, O>): S {
  const [first] = match.provisional;
  return first === undefined ? match.state : first.before;
}

/**
 * What `viewer` sees of the match.
 *
 * With `'author-only'` (the default) provisional actions are visible only to
 * their author: the author sees `viewFor(state)`, every other seat and the
 * spectator see `viewFor(committedState(match))`, so an action that can be
 * undone never reaches anyone else. With `'everyone'` all viewers see
 * `viewFor(state)`. Without provisional actions both modes agree.
 *
 * @param game - The game.
 * @param match - The match.
 * @param viewer - A seat of the match (an integer from 0 to `seats - 1`), or `'spectator'`.
 * @param provisional - Who sees the provisional actions.
 * @returns The view for that viewer.
 * @throws {BoardwardenError} `invalid_seats` if `viewer` is neither a seat of the match nor `'spectator'`.
 */
export function viewOf<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  match: Match<S, A, O>,
  viewer: Viewer,
  provisional: 'author-only' | 'everyone' = 'author-only',
): V {
  const seats = match.init.seats;
  if (viewer !== 'spectator' && (!Number.isInteger(viewer) || viewer < 0 || viewer >= seats)) {
    throw new BoardwardenError(
      'invalid_seats',
      `Cannot build a view for ${String(viewer)}: it is neither a seat of this ${String(seats)}-seat match nor "spectator".`,
      `Pass a seat from 0 to ${String(seats - 1)}, or 'spectator' for someone who plays no seat.`,
    );
  }
  const sees = provisional === 'everyone' || (viewer !== 'spectator' && canUndo(match, viewer));
  return game.viewFor(sees ? match.state : committedState(match), viewer);
}
