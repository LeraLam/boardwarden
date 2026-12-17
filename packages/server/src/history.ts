import { canonical, viewOf } from '@boardwarden/core';
import type { GameDefinition, JournalHeader, Match, Viewer } from '@boardwarden/core';
import type { RoomConfig } from './config.js';
import { entriesOf, readJournal, replay } from './journal-replay.js';
import type { ServerMessage } from './protocol.js';
import { fail, type Member, type Room } from './room.js';
import type { LogEntry } from './runtime.js';
import type { Storage, StoredMatch } from './storage.js';

/** A `history` message: one page of a viewer's history. */
export type HistoryMessage<V> = Extract<ServerMessage<V>, { type: 'history' }>;

/**
 * One page of `viewer`'s history of the match `stored`, played with `game`: the views
 * a viewer connected from the start of the match would have received, each with the version of
 * its `state`, without the repeats (a `state` whose `view` is the one before, when only
 * `awaiting`, `legal` or `canUndo` changed, adds no entry). The journal is replayed version by
 * version, and each view is computed by `viewOf`, as the live `state` computes it (`stateFor`),
 * and nothing else of the `state`, to spare game code. A view is part of what decides that a
 * `state` is shown: a view changes only with a `state` shown at that version, so each entry
 * carries a version that `viewer` was shown, and none that the match moved without showing it a
 * change.
 *
 * The `end` line adds nothing: a match that ends by its own result ends with the `state` of its
 * last action, and a match stopped by the runtime with the last `state` played, since stopping
 * sends only `room`.
 *
 * @param game - The definition that recorded the journal (`header.gameVersion`).
 * @param stored - The match, as stored.
 * @param viewer - A seat of the match, or `'spectator'`.
 * @param provisional - Who sees the provisional actions.
 * @param from - The page holds the entries of a version greater than `from`.
 * @param max - The most entries in the page.
 * @returns The page; its `next` is the `from` of the next page, or `null` on the last one.
 * @throws When the game throws, or the journal does not replay.
 */
export function historyFor<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  stored: StoredMatch,
  viewer: Viewer,
  provisional: RoomConfig['provisional'],
  from: number,
  max: number,
): HistoryMessage<V> {
  const header = stored.header as JournalHeader<O>;
  const entries: { version: number; view: V }[] = [];
  let last: string | null = null;
  let reached = from;
  for (const match of replay(game, header, stored.seed, entriesOf<A>(stored))) {
    const { version } = match;
    const view = viewOf(game, match, viewer, provisional);
    const key = canonical(view);
    if (key === last) continue;
    last = key;
    if (version <= from) continue;
    if (entries.length === max) return { type: 'history', entries, next: reached };
    entries.push({ version, view });
    reached = version;
  }
  return { type: 'history', entries, next: null };
}

/** What the history needs from the runtime. */
export interface HistoryContext<S, A, V, O> {
  /** The game of the runtime. */
  readonly game: GameDefinition<S, A, V, O>;
  /** Earlier versions of the game, to replay the journals they recorded. */
  readonly previousVersions: readonly GameDefinition<S, A, V, O>[];
  /** The room settings of the game. */
  readonly config: Readonly<RoomConfig>;
  /** Where the match journals are kept. */
  readonly storage: Storage;
  /** The most entries in one page. */
  readonly maxEntries: number;
  /** Receives the log entries. */
  readonly log: (entry: LogEntry) => void;
}

/**
 * Creates the history of the rooms of a runtime. It keeps nothing: each request reads
 * the journal of the room's current or last match and replays it (see {@link historyFor}), so a
 * history is the same after a restart.
 *
 * @returns Sends `member` the page of `viewer`'s history after version `from`, of at most
 * `maxEntries` entries. Refusals: `not_playing` in the lobby, or in a room that has played no
 * match; `unavailable` (logged as `history_failed`) when the journal cannot be read or replayed,
 * or no definition matches its game version. Run it on the room's queue, so that the page agrees
 * with the `state` messages sent before it.
 */
export function createHistory<S, A, V, O, M extends Member>(
  context: HistoryContext<S, A, V, O>,
): (
  room: Room<M, Match<S, A, O>, GameDefinition<S, A, V, O>>,
  member: M,
  viewer: Viewer,
  from: number,
) => Promise<void> {
  const { game, config, storage, maxEntries, log } = context;

  /** The page, or why there is none. */
  async function page(id: string, viewer: Viewer, from: number): Promise<HistoryMessage<V>> {
    const { stored, definition } = await readJournal(storage, game, context.previousVersions, id);
    return historyFor(definition, stored, viewer, config.provisional, from, maxEntries);
  }

  return async function send(room, member, viewer, from): Promise<void> {
    const { phase, match: id } = room.record;
    if (phase === 'lobby' || id === null) {
      fail(member, 'not_playing');
      return;
    }
    let message: HistoryMessage<V>;
    try {
      message = await page(id, viewer, from);
    } catch (error) {
      log({ level: 'error', event: 'history_failed', room: room.record.id, error });
      fail(member, 'unavailable');
      return;
    }
    member.send(message);
  };
}
