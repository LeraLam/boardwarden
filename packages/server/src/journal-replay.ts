import { play, rebuild, startMatch, undo } from '@boardwarden/core';
import type { GameDefinition, JournalEntry, JournalHeader, Match } from '@boardwarden/core';
import type { EntryLine, Storage, StoredMatch } from './storage.js';

/**
 * The matches that `entries` go through, one per version from the start: those `rebuild` goes
 * through. Call it on a journal that `rebuild` accepts. Runs game code.
 */
export function* replay<S, A, V, O>(
  definition: GameDefinition<S, A, V, O>,
  header: JournalHeader<O>,
  seed: string,
  entries: readonly JournalEntry<A>[],
): Generator<Match<S, A, O>> {
  let match = startMatch(definition, { seed, seats: header.seats, options: header.options });
  yield match;
  for (const [index, entry] of entries.entries()) {
    switch (entry.t) {
      case 'action':
        match = play(definition, match, entry.seat, entry.action);
        break;
      case 'undo':
        match = undo(definition, match, entry.seat);
        break;
      case 'rollback':
        // Rare (an admin tool): the core alone knows how a rollback restores a version.
        match = rebuild(definition, header, seed, entries.slice(0, index + 1));
        break;
    }
    yield match;
  }
}

/** The journal entries of `stored`: every line but the `end` line. */
export function entriesOf<A>(stored: StoredMatch): JournalEntry<A>[] {
  return stored.lines.filter((line): line is EntryLine => line.t !== 'end') as JournalEntry<A>[];
}

/**
 * The definition that recorded a journal: the one whose `version` is `gameVersion`, among `game`
 * and `previousVersions`, or `undefined` when there is none. A match is replayed with the version
 * that recorded it.
 */
export function definitionFor<D extends { readonly version: string }>(
  game: D,
  previousVersions: readonly D[],
  gameVersion: string,
): D | undefined {
  return [game, ...previousVersions].find((definition) => definition.version === gameVersion);
}

/**
 * Reads the journal of match `id`, and the definition that recorded it.
 *
 * @throws When the storage fails, when the match is not stored, or when no definition matches
 * its game version.
 */
export async function readJournal<S, A, V, O>(
  storage: Storage,
  game: GameDefinition<S, A, V, O>,
  previousVersions: readonly GameDefinition<S, A, V, O>[],
  id: string,
): Promise<{ stored: StoredMatch; definition: GameDefinition<S, A, V, O> }> {
  const stored = await storage.readMatch(id);
  if (stored === null) throw new Error(`Match ${id} is not in the storage.`);
  const { gameVersion } = stored.header;
  const definition = definitionFor(game, previousVersions, gameVersion);
  if (definition === undefined) {
    throw new Error(`No definition of "${game.name}" version ${gameVersion} to replay ${id}.`);
  }
  return { stored, definition };
}
