/**
 * Machine-readable reason of a {@link BoardwardenError}.
 *
 * - `invalid_seed`: a seed is not 32 hexadecimal characters, or yields the all-zero generator state.
 * - `invalid_bound`: `nextInt` received a bound that is not an integer in `[1, 2**32]`.
 * - `invalid_game`: a game definition is malformed or missing a required part.
 * - `invalid_seats`: the number of seats is not allowed by the game, or a viewer passed to `viewOf` is neither a seat of the match nor `'spectator'`.
 * - `invalid_options`: the game options are rejected by the game, or a setting of `checkGame` (`runs`, `maxSteps`) or `recordPlaythrough` (`maxSteps`) is invalid.
 * - `not_awaited`: an action comes from a seat that is not awaited, or from an unknown seat.
 * - `illegal_action`: the action is not among the legal actions of the seat.
 * - `nothing_to_undo`: an undo is requested but there is no undoable action for that seat.
 * - `game_over`: an action is played after the game is over. (An undo after the end raises `nothing_to_undo`: the action that ends the game is never provisional.)
 * - `journal_mismatch`: a recorded journal does not replay (version gap, bad rollback, impossible undo), or a playthrough is for another game, format or RNG version, or is malformed (no steps, a step without entry).
 * - `nondeterminism`: replaying the same inputs gave different results, or game code called `Math.random`, `Date.now` or `performance.now` under the guards of `checkGame`.
 * - `check_failed`: a game-contract check failed (`assertGame`), a playthrough no longer replays identically (`assertPlaythrough`), or `checkGame` cannot install its guards in this runtime.
 */
export type ErrorCode =
  | 'invalid_seed'
  | 'invalid_bound'
  | 'invalid_game'
  | 'invalid_seats'
  | 'invalid_options'
  | 'not_awaited'
  | 'illegal_action'
  | 'nothing_to_undo'
  | 'game_over'
  | 'journal_mismatch'
  | 'nondeterminism'
  | 'check_failed';

/**
 * Error raised by every `@boardwarden/core` function that rejects its input.
 *
 * `message` is the given message, a newline, then `Hint: <hint>`, so the
 * hint is visible in any stack trace or log line.
 */
export class BoardwardenError extends Error {
  /** Machine-readable reason, stable across versions. */
  readonly code: ErrorCode;
  /** What to do instead, in one sentence. */
  readonly hint: string;

  /**
   * @param code - Machine-readable reason.
   * @param message - What went wrong.
   * @param hint - What to do instead.
   */
  constructor(code: ErrorCode, message: string, hint: string) {
    super(`${message}\nHint: ${hint}`);
    this.name = 'BoardwardenError';
    this.code = code;
    this.hint = hint;
  }
}
