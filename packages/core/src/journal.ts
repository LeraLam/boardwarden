import { canonical } from './canonical.js';
import type { GameDefinition, Seat } from './contract.js';
import { BoardwardenError } from './errors.js';
import { play, startMatch, undo } from './match.js';
import type { Match, MatchInit } from './match.js';
import { RNG_VERSION } from './rng.js';

/**
 * The only journal format this version understands. A journal header carries
 * it so that a future, incompatible line format can be told apart and refused.
 */
export const JOURNAL_FORMAT = 1;

/**
 * The first record of a journal: what a reader needs, besides the seed, to
 * check that it can replay the lines that follow.
 *
 * The seed is deliberately absent. It is a secret of the match (it determines
 * hidden information such as shuffles), so it is stored apart and handed to
 * {@link rebuild} separately. Leaving it out does not make a journal safe to
 * share: its entries hold hidden information too (see {@link JournalEntry}).
 *
 * @typeParam O - Game options; `undefined` when the game has none.
 */
export interface JournalHeader<O> {
  /** Line format, always {@link JOURNAL_FORMAT}. */
  readonly format: typeof JOURNAL_FORMAT;
  /** Name of the game (`game.name`). */
  readonly game: string;
  /** Version of the game rules (`game.version`) the journal was recorded with. */
  readonly gameVersion: string;
  /** Version of the random generator (`RNG_VERSION`) the journal was recorded with. */
  readonly rngVersion: number;
  /** Number of seats of the match. */
  readonly seats: number;
  /** The options the match was started with. */
  readonly options: O;
  /** When the match started, as an ISO 8601 string chosen by the caller (the core has no clock). */
  readonly startedAt: string;
}

/**
 * One line of a journal, recorded after the header, oldest first.
 *
 * `version` is the {@link Match} version obtained after the line, so versions
 * run 1, 2, 3... with no gap. History is only ever appended to: an `undo` or a
 * `rollback` is a new line that moves the match back, never an edit or removal
 * of earlier lines.
 *
 * - `action`: `seat` played `action` (replayed with `play`).
 * - `undo`: `seat` took back its last provisional action (replayed with `undo`).
 * - `rollback`: an administrative return to the state and version `to`,
 *   which must have been reached earlier in the same journal (version 0 is the
 *   initial state). Provisional actions are cleared and the version is the
 *   previous one plus 1. The actions that were provisional at version `to`
 *   stay in the restored state and become permanent, even those that were
 *   undone later in the journal: a rollback is a server tool for an
 *   administrator, not an undo.
 *
 * Server-side only: entries carry hidden actions (a card given to another
 * seat, for example) and provisional actions that other seats must not see,
 * so never send a journal to a client while the match runs. Whether it is
 * published for replay once the match is over is the game's decision.
 *
 * @typeParam A - Game action.
 */
export type JournalEntry<A> =
  | {
      /** Entry kind: an action played. */
      readonly t: 'action';
      /** The seat that played. */
      readonly seat: Seat;
      /** The action played. */
      readonly action: A;
      /** The match version after this entry. */
      readonly version: number;
    }
  | {
      /** Entry kind: a provisional action taken back. */
      readonly t: 'undo';
      /** The seat that took its action back. */
      readonly seat: Seat;
      /** The match version after this entry. */
      readonly version: number;
    }
  | {
      /** Entry kind: an administrative return to an earlier version. */
      readonly t: 'rollback';
      /** The earlier version to return to. */
      readonly to: number;
      /** The match version after this entry. */
      readonly version: number;
    };

/**
 * Builds the header of a journal for a match about to start.
 *
 * Copies the format, the game's name and version, `RNG_VERSION`, the seats and
 * options of `init`, and `startedAt`. The seed of `init` is not copied: keep it
 * elsewhere and give it back to {@link rebuild}.
 *
 * @param game - The game being played.
 * @param init - The parameters the match is started with.
 * @param startedAt - Start time as an ISO 8601 string.
 * @returns The header.
 */
export function journalHeader<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  init: MatchInit<O>,
  startedAt: string,
): JournalHeader<O> {
  return {
    format: JOURNAL_FORMAT,
    game: game.name,
    gameVersion: game.version,
    rngVersion: RNG_VERSION,
    seats: init.seats,
    options: init.options,
    startedAt,
  };
}

/**
 * A `journal_mismatch` error whose hint names `where`. Shared with the
 * playthrough checks of the verification kit; not part of the public API.
 */
export function mismatch(message: string, where: string, advice: string): BoardwardenError {
  return new BoardwardenError('journal_mismatch', message, `${where}: ${advice}`);
}

/** Checks the header against the game and this library; throws `journal_mismatch` naming the field. */
function checkHeader<S, A, V, O>(game: GameDefinition<S, A, V, O>, header: JournalHeader<O>): void {
  const advice = 'replay this journal with the game and library versions that recorded it.';
  if ((header.format as number) !== JOURNAL_FORMAT) {
    throw mismatch(
      `Unknown journal format ${String(header.format)}; expected ${String(JOURNAL_FORMAT)}.`,
      'header.format',
      'use a library version that reads this format.',
    );
  }
  if (header.game !== game.name) {
    throw mismatch(
      `Journal is for game "${header.game}", not "${game.name}".`,
      'header.game',
      'pass the game definition the journal was recorded with.',
    );
  }
  if (header.gameVersion !== game.version) {
    throw mismatch(
      `Journal was recorded with "${game.name}" version ${header.gameVersion}, not ${game.version}.`,
      'header.gameVersion',
      advice,
    );
  }
  if (header.rngVersion !== RNG_VERSION) {
    throw mismatch(
      `Journal was recorded with RNG version ${String(header.rngVersion)}, not ${String(RNG_VERSION)}.`,
      'header.rngVersion',
      advice,
    );
  }
  const { min, max } = game.seats;
  if (!Number.isInteger(header.seats) || header.seats < min || header.seats > max) {
    throw mismatch(
      `Journal has ${String(header.seats)} seats; "${game.name}" supports ${String(min)} to ${String(max)}.`,
      'header.seats',
      'the header is damaged or belongs to another game.',
    );
  }
}

/**
 * Rebuilds a match by replaying a journal from its start.
 *
 * Checks the header first (`format`, `game`, `gameVersion`, `rngVersion`, and
 * `seats` within the game's bounds), starts the match from the header's seats
 * and options and the given seed, then applies each entry in order. Every
 * entry's `version` must be the previous version plus 1. `action` and `undo`
 * lines go through `play` and `undo`, so the referee judges them exactly as it
 * did live. A `rollback` restores the match of an earlier version of this same
 * journal, clears its provisional actions and takes the version to the
 * previous one plus 1; replay then continues normally.
 *
 * The seed is never part of the header: the caller supplies it, and an invalid
 * one raises `invalid_seed`, not `journal_mismatch`.
 *
 * Runs on the server only: the journal and the rebuilt match both hold hidden
 * information (see {@link JournalEntry} and {@link Match}).
 *
 * @param game - The game the journal was recorded with.
 * @param header - The journal header.
 * @param seed - The match seed, stored apart from the journal.
 * @param entries - The journal lines, oldest first.
 * @returns The match after the last entry (the initial match for no entries).
 * @throws {BoardwardenError} `journal_mismatch` if the header does not fit the game or library, a version does not follow, an entry has an unknown kind, a rollback targets a version never reached, or the referee refuses a line. The hint names the header field or the faulty line as a 0-based entry index such as `entry 3`; for a refused line the message keeps the original error code and message. `invalid_seed` if `seed` is not valid.
 */
export function rebuild<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  header: JournalHeader<O>,
  seed: string,
  entries: readonly JournalEntry<A>[],
): Match<S, A, O> {
  checkHeader(game, header);
  let current = startMatch(game, { seed, seats: header.seats, options: header.options });
  const reached = new Map<number, Match<S, A, O>>([[current.version, current]]);

  entries.forEach((entry, index) => {
    const where = `entry ${String(index)}`;
    if (entry.version !== current.version + 1) {
      throw mismatch(
        `Journal ${where} has version ${String(entry.version)} but ${String(current.version + 1)} was expected.`,
        where,
        'the journal has a gap or a repeated line; versions must run 1, 2, 3... without a gap.',
      );
    }
    try {
      switch (entry.t) {
        case 'action':
          current = play(game, current, entry.seat, entry.action);
          break;
        case 'undo':
          current = undo(game, current, entry.seat);
          break;
        case 'rollback': {
          const target = reached.get(entry.to);
          if (target === undefined) {
            throw mismatch(
              `Journal ${where} rolls back to version ${String(entry.to)}, which was never reached.`,
              where,
              'a rollback must target a version already reached earlier in the journal (0 is the start).',
            );
          }
          current = { ...target, provisional: [], version: current.version + 1 };
          break;
        }
        default:
          // Unreachable for a well-typed entry, but a journal is read back from storage.
          throw mismatch(
            `Journal ${where} has an unknown kind ${canonical((entry as { readonly t: unknown }).t)}.`,
            where,
            'the kind of an entry (its "t" field) must be "action", "undo" or "rollback".',
          );
      }
    } catch (error) {
      if (error instanceof BoardwardenError && error.code !== 'journal_mismatch') {
        throw mismatch(
          `Journal ${where} was refused (${error.code}): ${error.message.replace(/\nHint:[\s\S]*$/, '')}`,
          where,
          'the journal does not replay; it was recorded with other rules or has been altered.',
        );
      }
      throw error;
    }
    reached.set(current.version, current);
  });
  return current;
}
