import type { JournalEntry, JournalHeader, Seat } from '@boardwarden/core';
import type { EndOutcome } from './protocol.js';

/** Why the server played a `defaultAction` on behalf of a seat. */
export type AutoReason = 'timeout' | 'absent' | 'left';

/**
 * One line of a stored journal that comes from the core's journal.
 *
 * Only an `action` line may carry `auto`, which marks a `defaultAction`
 * played by the server; `rebuild` ignores it.
 */
export type EntryLine =
  // TypeDoc takes the comments of `t` from these type literals.
  | Extract<
      JournalEntry<unknown>,
      {
        /** Entry kind: a provisional action taken back, or an administrative rollback. */
        readonly t: 'undo' | 'rollback';
      }
    >
  | (Extract<
      JournalEntry<unknown>,
      {
        /** Entry kind: an action played. */
        readonly t: 'action';
      }
    > & {
      /** Set when the server played this action for the seat. */
      readonly auto?: AutoReason;
    });

/** The last line of a finished match: how it ended. */
export interface EndLine {
  /** Line kind: the end of the match. */
  readonly t: 'end';
  /** The match version at the end (the version of the last journal line). */
  readonly version: number;
  /** How the match ended. */
  readonly outcome: EndOutcome;
  /** When it ended, as an ISO 8601 string. */
  readonly endedAt: string;
}

/** A line of a stored journal, after the header. */
export type JournalLine = EntryLine | EndLine;

/** What the runtime keeps about a room between two restarts. */
export interface RoomRecord {
  /** The room id. */
  id: string;
  /** The name of the game played in the room. */
  game: string;
  /** When the room was created, in milliseconds since the epoch. */
  createdAt: number;
  /** When the room last did something, in milliseconds since the epoch. */
  lastActivity: number;
  /** Hash of the token of the creator of the room. */
  owner: string;
  /** Where the room is: before, during or after a match. */
  phase: 'lobby' | 'playing' | 'over';
  /** The seat that leads the room. */
  host: Seat;
  /** The seats, indexed by seat number. */
  seats: {
    /** The hash of the seat's token; the token itself is never stored. */
    tokenHash: string;
    /** Whether the seat left the room for good. */
    left: boolean;
  }[];
  /** The options as chosen so far, not yet checked by the game. */
  options: unknown;
  /** The options proposed by a seat and the seats that accepted them. */
  proposal: {
    /** The proposal number. */
    n: number;
    /** The proposed options, not yet checked by the game. */
    options: unknown;
    /** The seat that proposed them. */
    by: Seat;
    /** The seats that accepted them. */
    accepted: Seat[];
  } | null;
  /** The id of the current or last match. */
  match: string | null;
  /** How many matches the room has played. */
  matchNo: number;
  /** The seats that asked for a rematch. */
  rematch: Seat[];
  /** How the last match ended. */
  ending: EndOutcome | null;
}

/** A match as stored: header, seed and every line written so far. */
export interface StoredMatch {
  /** The header of the journal. */
  header: JournalHeader<unknown>;
  /** The seed of the match. It never leaves the server. */
  seed: string;
  /** The lines written after the header, oldest first. */
  lines: JournalLine[];
}

/** Thrown by `appendLine` when the version of the journal is not the one expected. */
export class StaleAppendError extends Error {
  /** Creates the error for a match whose journal is not at the expected version. */
  constructor(matchId: string, expected: number, actual: number) {
    super(
      `stale append on match ${matchId}: expected version ${String(expected)}, found ${String(actual)}`,
    );
    this.name = 'StaleAppendError';
  }
}

/**
 * Where rooms and match journals are kept.
 *
 * Every method hands out and takes copies: changing an object after a call
 * never changes what is stored. What is stored must be JSON-serializable,
 * including the room and match `options` and every journal line: a storage may
 * keep it as JSON text.
 *
 * The version condition of `appendLine` is guaranteed for successive runtimes
 * on one storage (the old one stops before the new one writes, as in a graceful
 * redeploy). Several runtimes writing at the same time to one storage are not
 * supported.
 */
export interface Storage {
  /** Stores a room, replacing the one with the same id. */
  saveRoom(room: RoomRecord): Promise<void>;
  /** Removes a room. A room that does not exist is not an error. */
  deleteRoom(id: string): Promise<void>;
  /**
   * Lists every stored room. A room the storage cannot read should be skipped and logged, not make
   * the whole list fail: `start()` rejects when this does, and the server does not start.
   */
  listRooms(): Promise<RoomRecord[]>;
  /** Starts the journal of a match. Rejects if the id already exists. */
  createMatch(id: string, header: JournalHeader<unknown>, seed: string): Promise<void>;
  /**
   * Appends a line to a journal.
   *
   * `expected` is the version of the last line written (`0` right after the
   * header). If the journal is no longer at version `expected`, `appendLine` rejects with
   * {@link StaleAppendError} and writes nothing. It also rejects when the match
   * is unknown or already has an `end` line.
   *
   * The storage does not check that `line.version` is `expected + 1` (or
   * `expected` for an `end` line): the runtime does.
   */
  appendLine(id: string, line: JournalLine, expected: number): Promise<void>;
  /** Reads a match, or `null` if there is none with this id. */
  readMatch(id: string): Promise<StoredMatch | null>;
}
