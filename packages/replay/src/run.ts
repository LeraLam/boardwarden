import { resolve } from 'node:path';
import { rebuild, viewOf, type JournalEntry, type Viewer } from '@boardwarden/core';
import {
  checkPlaythrough,
  recordPlaythrough,
  type PlaythroughEntry,
  type PlaythroughReport,
} from '@boardwarden/core/testing';
import type { LogEntry, StoredMatch } from '@boardwarden/server';
import { jsonlStorage } from '@boardwarden/store-jsonl';
import { PROGRAM, USAGE, parseCommand, type Command } from './cli.js';
import { definitionFor, loadGame, messageOf, type AnyGame } from './load-game.js';

/** Where the command writes, and the folder its paths are relative to. */
export interface ReplayIo {
  /** Receives what goes to the standard output, whole lines. */
  stdout(text: string): void;
  /** Receives what goes to the standard error, whole lines. */
  stderr(text: string): void;
  /** The folder that the paths of modules and of the store are relative to. */
  cwd: string;
}

/** Exit code: success. */
const OK = 0;
/** Exit code: `compare` found a difference. */
const DIFFERENT = 1;
/** Exit code: usage or reading error. */
const FAILED = 2;

const HIDDEN_STATE = `${PROGRAM}: this output shows the hidden state of the match; never show it to a player.\n`;

/** `text` on one line: line breaks and the spaces around them become one space. */
function oneLine(text: string): string {
  return text.replace(/\s*[\r\n]+\s*/g, ' ').trim();
}

/** `text` with every occurrence of `seed`, in any case, replaced by `[seed]`. */
function withoutSeed(text: string, seed: string | null): string {
  if (seed === null || seed === '') return text;
  const escaped = seed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(escaped, 'gi'), '[seed]');
}

/** `value` as indented JSON, refused when it contains `seed`, in any case. */
function json(value: unknown, seed: string): string {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  if (text.toLowerCase().includes(seed.toLowerCase())) {
    throw new Error('the output would contain the seed of the match; nothing was written');
  }
  return text;
}

/** The journal entries of `stored`: every line but the `end` line, without `auto`. */
function entriesOf(stored: StoredMatch): JournalEntry<unknown>[] {
  return stored.lines.flatMap((line): JournalEntry<unknown>[] => {
    switch (line.t) {
      case 'action':
        return [{ t: 'action', seat: line.seat, action: line.action, version: line.version }];
      case 'end':
        return [];
      default:
        return [line];
    }
  });
}

/** The JSON of `show`: the match at version `at` (the last one for `null`). */
function show(
  id: string,
  stored: StoredMatch,
  definition: AnyGame,
  at: number | null,
): Record<string, unknown> {
  const entries = entriesOf(stored);
  const last = entries.at(-1)?.version ?? 0;
  const version = at ?? last;
  if (version > last) {
    throw new Error(
      `match ${id} has no version ${String(version)}: its last version is ${String(last)}`,
    );
  }
  const { header, seed } = stored;
  const match = rebuild(definition, header, seed, entries.slice(0, version));
  const viewers: Viewer[] = [
    ...Array.from({ length: header.seats }, (_, seat) => seat),
    'spectator',
  ];
  return {
    match: id,
    game: header.game,
    gameVersion: header.gameVersion,
    version: match.version,
    state: match.state,
    views: Object.fromEntries(
      viewers.map((viewer) => [String(viewer), viewOf(definition, match, viewer)]),
    ),
    awaiting: definition.awaiting(match.state),
    result: definition.result(match.state),
  };
}

/**
 * The report of `compare`: a reference playthrough recorded with `definition`, which recorded
 * the journal, checked with `against`.
 */
function compare(
  id: string,
  stored: StoredMatch,
  definition: AnyGame,
  against: AnyGame,
): PlaythroughReport {
  const entries = entriesOf(stored);
  const trail = entries.map((entry): PlaythroughEntry<unknown> => {
    switch (entry.t) {
      case 'action':
        return { seat: entry.seat, action: entry.action };
      case 'undo':
        return { seat: entry.seat, undo: true };
      case 'rollback':
        throw new Error(
          `match ${id} has a rollback line: a reference playthrough replays only actions and undos`,
        );
    }
  });
  const { header, seed } = stored;
  // Checks the header and every line against the definition before recording.
  rebuild(definition, header, seed, entries);
  const playthrough = recordPlaythrough(definition, {
    seed,
    seats: header.seats,
    options: header.options,
    trail,
  });
  return checkPlaythrough(against, playthrough);
}

/**
 * Reads match `id` from the JSONL storage in `store`, and keeps its seed in `secret`. The storage
 * log entries (a truncated cut line) are warnings on `stderr`.
 */
async function readStored(
  store: string,
  id: string,
  io: ReplayIo,
  secret: { seed: string | null },
): Promise<StoredMatch> {
  const storage = jsonlStorage({
    dir: resolve(io.cwd, store),
    log: (entry: LogEntry) => {
      const detail = entry.error === undefined ? '' : `: ${messageOf(entry.error)}`;
      io.stderr(`${PROGRAM}: warning: ${entry.event}${oneLine(detail)}
`);
    },
  });
  const stored = await storage.readMatch(id);
  if (stored === null) throw new Error(`match ${id} is not in the store`);
  secret.seed = stored.seed;
  return stored;
}

/** Runs `command`, other than `help`, and writes its JSON; returns its exit code. */
async function execute(
  command: Exclude<Command, { name: 'help' }>,
  io: ReplayIo,
  secret: { seed: string | null },
): Promise<number> {
  // Every module is loaded before the storage is read.
  const games = await Promise.all(command.games.map((module) => loadGame(module, io.cwd)));
  if (command.name === 'show') {
    const stored = await readStored(command.store, command.match, io, secret);
    const definition = definitionFor(games, stored.header);
    const text = json(show(command.match, stored, definition, command.at), stored.seed);
    io.stderr(HIDDEN_STATE);
    io.stdout(text);
    return OK;
  }
  const against = await loadGame(command.against, io.cwd);
  const stored = await readStored(command.store, command.match, io, secret);
  const report = compare(command.match, stored, definitionFor(games, stored.header), against);
  io.stdout(json(report, stored.seed));
  return report.ok ? OK : DIFFERENT;
}

/**
 * Runs `boardwarden-replay` (see `--help`): an administrator tool that reads a match kept by
 * `@boardwarden/store-jsonl`.
 *
 * - `show` replays the journal up to a version and writes, in JSON, the full state, every view,
 *   who is awaited and the result. A line on `stderr` recalls that the state is hidden.
 * - `compare` records a reference playthrough of the match with the definition that recorded
 *   it, checks it with another definition, and writes the report of `checkPlaythrough` in JSON.
 *
 * No output contains the seed of the match: a JSON output that would contain it is not written,
 * and an error message shows `[seed]` instead. An error is one line on `stderr`, without stack.
 *
 * Reading a journal whose last line is cut truncates it (see `jsonlStorage`): do not run it on
 * the folder of a running server.
 *
 * @param argv - The arguments, without the program name, such as `process.argv.slice(2)`.
 * @param io - Where to write, and the folder that paths are relative to.
 * @returns The exit code: 0 success, 1 `compare` found a difference, 2 usage or reading error.
 */
export async function run(argv: readonly string[], io: ReplayIo): Promise<number> {
  // The seed, once read: every error message is cleaned of it.
  const secret: { seed: string | null } = { seed: null };
  try {
    const command = parseCommand(argv);
    if (command.name === 'help') {
      io.stdout(USAGE);
      return OK;
    }
    return await execute(command, io, secret);
  } catch (error) {
    io.stderr(`${PROGRAM}: ${withoutSeed(oneLine(messageOf(error)), secret.seed)}\n`);
    return FAILED;
  }
}
