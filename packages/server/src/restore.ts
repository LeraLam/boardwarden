import { rebuild } from '@boardwarden/core';
import type { GameDefinition, JournalHeader, Match, Outcome } from '@boardwarden/core';
import type { Clock } from './clock.js';
import type { RoomConfig } from './config.js';
import { definitionFor, entriesOf, replay } from './journal-replay.js';
import { publish, statesOf } from './match-flow.js';
import type { EndOutcome } from './protocol.js';
import type { Member, Room } from './room.js';
import type { LogEntry, RestoreReport } from './runtime.js';
import type { Storage, StoredMatch } from './storage.js';

/** Why `start()` stopped a match instead of restoring it. */
export type RestoreStopReason = RestoreReport['stopped'][number]['reason'];

/**
 * What became of a stored room:
 * - `kept`: in the lobby or over, it is taken back as it is;
 * - `restored`: its match is being played again;
 * - `ended`: its match had ended, but the room was not stored after it: it is over now;
 * - `{ stopped }`: its match could not be restored, and was stopped.
 */
export type Restored = 'kept' | 'restored' | 'ended' | { readonly stopped: RestoreStopReason };

/** What the restore needs from the runtime. */
export interface RestoreContext<S, A, V, O> {
  /** The game of the runtime. */
  readonly game: GameDefinition<S, A, V, O>;
  /** Earlier versions of the game, to restore the matches they started. */
  readonly previousVersions: readonly GameDefinition<S, A, V, O>[];
  /** The room settings of the game. */
  readonly config: Readonly<RoomConfig>;
  /** Where the rooms and match journals are kept. */
  readonly storage: Storage;
  /** The clock. */
  readonly clock: Clock;
  /** Receives the log entries. */
  readonly log: (entry: LogEntry) => void;
}

/**
 * Creates the restore of the rooms of a runtime, for `start()`. A room in
 * the lobby or over is kept as it is. A room playing a match has its journal read, and replayed
 * with the definition whose `version` is the journal's `gameVersion`, among the game and its
 * previous versions:
 * - the match is played again with that definition, until its end (a rematch is played with the
 *   game); it counts as active now (`lastActivity`); every viewer keeps the version it was last
 *   shown, found by replaying what each was shown at each version;
 * - a journal that already ends with an `end` line makes the room `over` with that outcome,
 *   without replay; a match that replays to its end gets its missing `end` line, then the room is
 *   `over`;
 * - without that definition (`game_version_unavailable`), or when the journal cannot be read or
 *   does not replay (`journal_unreadable`), the match is stopped: an `end` line
 *   `stopped / reason` is written, the room is `over`, and the failure is logged
 *   (`match_not_restored`).
 * A write that fails (an end line, the room) is logged, and changes nothing else: the room is
 * over in memory all the same. A room still stored `playing` is stopped or ended again by the
 * next restart.
 *
 * @returns The restore of one room, which never throws; run it on the room's queue, before the
 * room has any connection.
 */
export function createRestore<S, A, V, O, M extends Member>(
  context: RestoreContext<S, A, V, O>,
): (room: Room<M, Match<S, A, O>, GameDefinition<S, A, V, O>>) => Promise<Restored> {
  const { game, config, storage, clock, log } = context;
  type LiveRoom = Room<M, Match<S, A, O>, GameDefinition<S, A, V, O>>;

  /** Writes the end line of match `id` at `version`; a failure is logged. */
  async function writeEnd(
    room: LiveRoom,
    id: string,
    version: number,
    outcome: EndOutcome,
  ): Promise<void> {
    const endedAt = new Date(clock.now()).toISOString();
    try {
      await storage.appendLine(id, { t: 'end', version, outcome, endedAt }, version);
    } catch (error) {
      log({ level: 'error', event: 'append_line_failed', room: room.record.id, error });
    }
  }

  /** Makes the room `over` with `outcome`, and stores it; a failure is logged. */
  async function conclude(room: LiveRoom, outcome: EndOutcome): Promise<void> {
    room.record = { ...room.record, lastActivity: clock.now(), phase: 'over', ending: outcome };
    try {
      await storage.saveRoom(room.record);
    } catch (error) {
      log({ level: 'error', event: 'save_room_failed', room: room.record.id, error });
    }
  }

  /** Stops the match `id` of `room`, whose journal is at `version`, for `reason`. */
  async function stop(
    room: LiveRoom,
    id: string | null,
    version: number,
    reason: RestoreStopReason,
    error: unknown,
  ): Promise<Restored> {
    log({ level: 'error', event: 'match_not_restored', room: room.record.id, error });
    const outcome: EndOutcome = { status: 'stopped', reason };
    // Without a readable journal, its version is a guess: the storage refuses a wrong one.
    if (id !== null) await writeEnd(room, id, version, outcome);
    await conclude(room, outcome);
    return { stopped: reason };
  }

  return async function restore(room: LiveRoom): Promise<Restored> {
    if (room.record.phase !== 'playing') return 'kept';
    const id = room.record.match;
    if (id === null) {
      return stop(room, null, 0, 'journal_unreadable', new Error('No match is named.'));
    }
    let stored: StoredMatch | null;
    try {
      stored = await storage.readMatch(id);
    } catch (error) {
      return stop(room, id, 0, 'journal_unreadable', error);
    }
    if (stored === null) {
      const missing = new Error(`Match ${id} is not in the storage.`);
      return stop(room, id, 0, 'journal_unreadable', missing);
    }
    const last = stored.lines.at(-1);
    const version = last?.version ?? 0;
    if (last?.t === 'end') {
      await conclude(room, last.outcome);
      return 'ended';
    }
    const { gameVersion } = stored.header;
    const definition = definitionFor(game, context.previousVersions, gameVersion);
    if (definition === undefined) {
      const missing = new Error(`No definition of "${game.name}" version ${gameVersion}.`);
      return stop(room, id, version, 'game_version_unavailable', missing);
    }
    const header = stored.header as JournalHeader<O>;
    const entries = entriesOf<A>(stored);
    let outcome: Outcome;
    try {
      const match = rebuild(definition, header, stored.seed, entries);
      // No one is connected: this only records what each viewer was shown, version by version.
      for (const step of replay(definition, header, stored.seed, entries)) {
        publish(room, statesOf(definition, step, config.provisional));
      }
      outcome = definition.result(match.state);
      room.match = match;
      room.definition = definition;
    } catch (failure) {
      room.shown.clear();
      return stop(room, id, version, 'journal_unreadable', failure);
    }
    if (outcome.status === 'over') {
      await writeEnd(room, id, version, outcome);
      await conclude(room, outcome);
      return 'ended';
    }
    room.record.lastActivity = clock.now();
    return 'restored';
  };
}
