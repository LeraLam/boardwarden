import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JOURNAL_FORMAT, RNG_VERSION, type JournalHeader } from '@boardwarden/core';
import type { EntryLine, RoomRecord } from '@boardwarden/server';

export const header: JournalHeader<unknown> = {
  format: JOURNAL_FORMAT,
  game: 'duel',
  gameVersion: '1',
  rngVersion: RNG_VERSION,
  seats: 2,
  options: { rounds: 3 },
  startedAt: '2026-12-03T10:00:00.000Z',
};

export function room(id: string): RoomRecord {
  return {
    id,
    game: 'duel',
    createdAt: 1000,
    lastActivity: 2000,
    owner: 'hash-0',
    phase: 'lobby',
    host: 0,
    seats: [{ tokenHash: 'hash-0', left: false }],
    options: null,
    proposal: null,
    match: null,
    matchNo: 0,
    rematch: [],
    ending: null,
  };
}

export const action = (version: number, pick: unknown = version): EntryLine => ({
  t: 'action',
  seat: 0,
  action: { pick },
  version,
});

/** A JSON line as the storage writes it. */
export const jsonLine = (value: unknown): string => `${JSON.stringify(value)}\n`;

const dirs: string[] = [];

/** A new empty folder under the system temporary folder, removed by {@link removeTempDirs}. */
export async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'boardwarden-jsonl-'));
  dirs.push(dir);
  return dir;
}

/** Removes every folder made by {@link tempDir}. */
export async function removeTempDirs(): Promise<void> {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
}
