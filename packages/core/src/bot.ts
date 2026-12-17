import type { GameDefinition, Seat } from './contract.js';
import { BoardwardenError } from './errors.js';
import { isAwaited } from './match.js';
import type { Match } from './match.js';
import { nextInt } from './rng.js';
import type { RngState } from './rng.js';

/**
 * What {@link randomAction} returns: the chosen action and the generator to use next.
 *
 * @typeParam A - Game action.
 */
export interface RandomPick<A> {
  /** The chosen action, an item of the seat's `legalActions`. */
  readonly action: A;
  /** The generator state after the draw; pass it to the next call. */
  readonly rng: RngState;
}

/**
 * Picks a legal action for a seat at random, from a generator you hold.
 *
 * Meant for stand-in clients: fake players in tests and simulations, or a
 * seat whose player left. It sees nothing more than what any client could
 * learn: the seat's own `legalActions`, so it never reads hidden state, never
 * calls `apply` and never touches `match.init.seed`. The generator is yours:
 * create it with `seedRng` from a seed that is not the match seed, and thread
 * the returned one into the next call. Same generator, same match, same seat:
 * same action.
 *
 * Checks, in the order `play` does: the game is not over, the seat is awaited.
 * A seat that is awaited but has no legal action is refused with
 * `not_awaited` too, with a message that blames `legalActions`; nothing is
 * drawn then. The received generator and match are never modified.
 *
 * @param game - The game.
 * @param match - The match to pick an action for.
 * @param seat - The seat that plays; any value is accepted, an invalid seat is simply not awaited.
 * @param rng - The generator to draw from.
 * @returns The chosen action (an item of `legalActions`) and the next generator state.
 * @throws {BoardwardenError} `game_over`; `not_awaited` if the seat is not awaited, or is awaited but `legalActions` returns no action for it.
 */
export function randomAction<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  match: Match<S, A, O>,
  seat: Seat,
  rng: RngState,
): RandomPick<A> {
  const { state } = match;
  if (game.result(state).status === 'over') {
    throw new BoardwardenError(
      'game_over',
      `Cannot pick an action: the game "${game.name}" is over.`,
      'Read the final ranking with game.result(state) instead of asking for more actions.',
    );
  }
  if (!isAwaited(game, match, state, seat)) {
    throw new BoardwardenError(
      'not_awaited',
      `Seat ${String(seat)} is not awaited.`,
      'Ask for an action only for a seat listed by game.awaiting(state).',
    );
  }
  const legal = game.legalActions(state, seat);
  if (legal.length === 0) {
    throw new BoardwardenError(
      'not_awaited',
      `Seat ${String(seat)} is awaited but legalActions(state, ${String(seat)}) returns no action, so it cannot play.`,
      'Fix legalActions so that an awaited seat always has an action (a pass, for example), or awaiting so that it does not list a seat that cannot play.',
    );
  }
  const [index, next] = nextInt(rng, legal.length);
  // index < legal.length, so the item exists; it may itself be undefined if the game says so.
  return { action: legal[index] as A, rng: next };
}
