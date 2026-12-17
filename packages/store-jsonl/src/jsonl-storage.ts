import {
  link,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  truncate,
  writeFile,
  type FileHandle,
} from 'node:fs/promises';
import { join } from 'node:path';
import type { JournalHeader } from '@boardwarden/core';
import {
  StaleAppendError,
  type JournalLine,
  type LogEntry,
  type RoomRecord,
  type Storage,
  type StoredMatch,
} from '@boardwarden/server';

/** The settings of {@link jsonlStorage}. */
export interface JsonlStorageOptions {
  /** The folder that holds `rooms/` and `matches/`. It is created on the first write. */
  dir: string;
  /**
   * Receives the log entries; by default, `error` entries are written with `console.error`. A
   * `log` that throws is ignored.
   */
  log?: (entry: LogEntry) => void;
}

/** The only ids turned into file names: anything else is refused before any disk access. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** A room file; `.tmp` files left by a crash during `saveRoom` do not match. */
const ROOM_FILE = /^([A-Za-z0-9_-]{1,64})\.json$/;
const NEWLINE = 0x0a;
/** How many bytes are read at a time, backwards, to find the last line of a journal. */
const TAIL_CHUNK = 65_536;

/** Where the last complete line of a file sits. */
interface Tail {
  /** The size of the file, in bytes. */
  size: number;
  /** The offset just after the last `\n`; `0` when there is none. */
  end: number;
  /** The offset where the last complete line starts; `0` for the header. */
  start: number;
  /** The last complete line, without its `\n`. */
  text: string;
}

function checkId(id: string): string {
  if (!SAFE_ID.test(id)) throw new Error('invalid storage id');
  return id;
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${what} is not JSON`, { cause: error });
  }
}

function parseHeader(text: string, id: string): JournalHeader<unknown> {
  const value = parseJson(text, `match ${id}: header`);
  if (!isRecord(value)) throw new Error(`match ${id}: header is not an object`);
  return value as unknown as JournalHeader<unknown>;
}

const PHASES: readonly unknown[] = ['lobby', 'playing', 'over'];

/**
 * Parses the file of room `id`. Only the shape the runtime relies on first is checked: an object
 * whose `id` is the file's, with a known `phase` and a list of `seats`.
 */
function parseRoom(text: string, id: string): RoomRecord {
  const value = parseJson(text, `room ${id}`);
  if (
    !isRecord(value) ||
    value.id !== id ||
    !PHASES.includes(value.phase) ||
    !Array.isArray(value.seats)
  ) {
    throw new Error(`room ${id} is not a room of this file`);
  }
  return value as unknown as RoomRecord;
}

/** Parses a line of a journal; `what` names it in errors. */
function parseLine(text: string, what: string): JournalLine {
  const value = parseJson(text, what);
  if (!isRecord(value) || typeof value.t !== 'string' || typeof value.version !== 'number') {
    throw new Error(`${what} is not a journal line`);
  }
  return value as unknown as JournalLine;
}

/** Reads a file backwards from its end until its last complete line is found. */
async function readTail(handle: FileHandle): Promise<Tail> {
  const { size } = await handle.stat();
  let tail = Buffer.alloc(0);
  let base = size;
  for (;;) {
    const last = tail.lastIndexOf(NEWLINE);
    const previous = last > 0 ? tail.lastIndexOf(NEWLINE, last - 1) : -1;
    if (base === 0 || previous >= 0) {
      if (last < 0) return { size, end: 0, start: 0, text: '' };
      return {
        size,
        end: base + last + 1,
        start: base + previous + 1,
        text: tail.toString('utf8', previous + 1, last),
      };
    }
    const length = Math.min(TAIL_CHUNK, base);
    base -= length;
    const chunk = Buffer.alloc(length);
    await handle.read(chunk, 0, length, base);
    tail = Buffer.concat([chunk, tail]);
  }
}

/** Whether a journal file exists with at least its complete header line. */
async function hasHeader(file: string): Promise<boolean> {
  let handle: FileHandle;
  try {
    handle = await open(file, 'r');
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
  try {
    return (await readTail(handle)).end > 0;
  } finally {
    await handle.close();
  }
}

function defaultLog(entry: LogEntry): void {
  if (entry.level === 'error') console.error(entry);
}

/**
 * A storage in plain files under one folder:
 *
 * - `rooms/<id>.json`: a room, written to `<id>.json.tmp` then renamed over the old file;
 * - `matches/<id>.jsonl`: the journal of a match, its header on the first line, then one line
 *   per {@link JournalLine}, each ending with `\n`;
 * - `matches/<id>.seed`: the seed of the match, created once (flag `wx`) with mode `0o600`.
 *   It is never written in the journal.
 *
 * The journal alone tells whether a match exists. `createMatch` writes the seed, then the header
 * to `<id>.jsonl.tmp`, which it links to `<id>.jsonl`: the journal appears whole or not at all. It
 * refuses an id whose journal has a complete header line, and otherwise first removes what a
 * creation cut by a crash may have left (a seed, a journal without a complete header, a
 * temporary header).
 *
 * Room and match ids must match `/^[A-Za-z0-9_-]{1,64}$/`; any other id is refused before any
 * disk access, so a file name never leaves the folder.
 *
 * The operations on one match run one at a time in an instance. Before each line it writes,
 * `appendLine` reads the last line of the file again (no version is kept in memory), so a second
 * instance on the same folder, started after the first one stopped, rejects a line the first one
 * already wrote with {@link StaleAppendError}. Several instances writing to one folder at the same
 * time are not supported.
 *
 * A crash during a write can leave a cut last line (no `\n`). When an access finds a journal in
 * that state, which in practice is the first access after the restart, it truncates the file just
 * after its last `\n` and logs `truncated_line`. Any other unreadable line makes `readMatch` reject.
 *
 * A room file that cannot be read, or does not hold the room its name says (an object with that
 * `id`, a known `phase` and a list of `seats`), is skipped by `listRooms` and logged as
 * `room_unreadable` with its id; the file is left on disk for inspection. One bad file costs its
 * room, and the runtime still starts.
 *
 * Nothing is flushed with `fsync`: a write survives a crash of the process, not necessarily a crash
 * of the machine.
 *
 * @param options - The folder, and where the log entries go.
 * @returns The storage.
 */
export function jsonlStorage(options: JsonlStorageOptions): Storage {
  const roomsDir = join(options.dir, 'rooms');
  const matchesDir = join(options.dir, 'matches');
  const hostLog = options.log ?? defaultLog;
  /** The host's `log`, which never throws: a failing logger loses its entry, never a write. */
  const log = (entry: LogEntry): void => {
    try {
      hostLog(entry);
    } catch {
      // The entry is lost; the storage goes on.
    }
  };
  const queues = new Map<string, Promise<void>>();

  const roomFile = (id: string): string => join(roomsDir, `${id}.json`);
  const journalFile = (id: string): string => join(matchesDir, `${id}.jsonl`);
  const seedFile = (id: string): string => join(matchesDir, `${id}.seed`);

  /** Runs `task` after every earlier task of the same key has settled. */
  function serial<T>(key: string, task: () => Promise<T>): Promise<T> {
    const run = (queues.get(key) ?? Promise.resolve()).then(task);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    queues.set(key, settled);
    void settled.then(() => {
      if (queues.get(key) === settled) queues.delete(key);
    });
    return run;
  }

  function reportCut(id: string, removed: number): void {
    log({
      level: 'error',
      event: 'truncated_line',
      error: new Error(
        `match ${id}: removed ${String(removed)} bytes after the last complete line`,
      ),
    });
  }

  return {
    async saveRoom(room) {
      const id = checkId(room.id);
      const text = JSON.stringify(room);
      await serial(`room:${id}`, async () => {
        await mkdir(roomsDir, { recursive: true });
        const file = roomFile(id);
        await writeFile(`${file}.tmp`, text);
        await rename(`${file}.tmp`, file);
      });
    },

    async deleteRoom(id) {
      checkId(id);
      await serial(`room:${id}`, () => rm(roomFile(id), { force: true }));
    },

    async listRooms() {
      let names: string[];
      try {
        names = await readdir(roomsDir);
      } catch (error) {
        if (isNotFound(error)) return [];
        throw error;
      }
      const ids = names.flatMap((name) => ROOM_FILE.exec(name)?.slice(1, 2) ?? []).sort();
      const read = await Promise.all(
        ids.map(async (id) => {
          try {
            return { id, record: parseRoom(await readFile(roomFile(id), 'utf8'), id) };
          } catch (error) {
            return { id, error };
          }
        }),
      );
      // One bad file costs its room, not the others: it is left on disk for inspection.
      return read.flatMap((file) => {
        if ('record' in file) return [file.record];
        log({ level: 'error', event: 'room_unreadable', room: file.id, error: file.error });
        return [];
      });
    },

    async createMatch(id, header, seed) {
      checkId(id);
      const text = `${JSON.stringify(header)}\n`;
      await serial(`match:${id}`, async () => {
        const journal = journalFile(id);
        const temporary = `${journal}.tmp`;
        if (await hasHeader(journal)) throw new Error(`match ${id} already exists`);
        await mkdir(matchesDir, { recursive: true });
        // What a creation cut by a crash may have left: a seed, a headerless journal, a temporary header.
        await Promise.all(
          [seedFile(id), journal, temporary].map((file) => rm(file, { force: true })),
        );
        await writeFile(seedFile(id), seed, { flag: 'wx', mode: 0o600 });
        await writeFile(temporary, text, { flag: 'wx' });
        // The journal appears with its whole header or not at all; `link` never replaces a file.
        await link(temporary, journal);
        await rm(temporary);
      });
    },

    async appendLine(id, line, expected) {
      checkId(id);
      const data = Buffer.from(`${JSON.stringify(line)}\n`);
      await serial(`match:${id}`, async () => {
        const handle = await open(journalFile(id), 'r+');
        try {
          const tail = await readTail(handle);
          if (tail.size > tail.end) {
            await handle.truncate(tail.end);
            reportCut(id, tail.size - tail.end);
          }
          if (tail.end === 0) throw new Error(`match ${id} has no header`);
          let actual = 0;
          if (tail.start > 0) {
            const last = parseLine(tail.text, `match ${id}: last line`);
            if (last.t === 'end') throw new Error(`match ${id} has ended`);
            actual = last.version;
          }
          if (actual !== expected) throw new StaleAppendError(id, expected, actual);
          let written = 0;
          while (written < data.length) {
            const { bytesWritten } = await handle.write(
              data,
              written,
              data.length - written,
              tail.end + written,
            );
            written += bytesWritten;
          }
        } finally {
          await handle.close();
        }
      });
    },

    async readMatch(id) {
      checkId(id);
      return serial(`match:${id}`, async (): Promise<StoredMatch | null> => {
        const file = journalFile(id);
        let data: Buffer;
        try {
          data = await readFile(file);
        } catch (error) {
          if (isNotFound(error)) return null;
          throw error;
        }
        const end = data.lastIndexOf(NEWLINE) + 1;
        if (end < data.length) {
          await truncate(file, end);
          reportCut(id, data.length - end);
        }
        const rows = data.toString('utf8', 0, end).split('\n');
        rows.pop();
        const [first, ...rest] = rows;
        if (first === undefined) throw new Error(`match ${id} has no header`);
        const header = parseHeader(first, id);
        const lines = rest.map((row, i) => parseLine(row, `match ${id}: line ${String(i + 2)}`));
        const seed = await readFile(seedFile(id), 'utf8');
        return { header, seed, lines };
      });
    },
  };
}
