import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { JournalEntry } from '@boardwarden/core';
import type { StoredMatch } from '@boardwarden/server';
import { simulateMatch } from '@boardwarden/server/testing';
import { jsonlStorage } from '@boardwarden/store-jsonl';
import { expect } from 'vitest';
import { secrets } from '../../server/test/fixtures/secrets.js';
import { run } from '../src/index.js';

/** The seed of the simulated match: no output of the command may contain it. */
export const SEED = '00112233445566778899aabbccddeeff';

/** The folder of the game modules, given to the command as its current folder. */
export const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));

const dirs: string[] = [];

/** A new empty folder under the system temporary folder, removed by {@link removeTempDirs}. */
export async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'boardwarden-replay-'));
  dirs.push(dir);
  return dir;
}

/** Removes every folder made by {@link tempDir}. */
export async function removeTempDirs(): Promise<void> {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
}

/** A match of `secrets` stored in a JSONL folder. */
export interface Simulated {
  /** The folder of the storage. */
  dir: string;
  /** The id of the match. */
  id: string;
  /** The match as stored. */
  stored: StoredMatch;
  /** Its journal entries: every line but the `end` line. */
  entries: JournalEntry<unknown>[];
}

/** Plays a whole 3-seat match of `secrets` with seed {@link SEED}, stored in a new folder. */
export async function simulated(): Promise<Simulated> {
  const dir = await tempDir();
  const storage = jsonlStorage({ dir });
  const report = await simulateMatch(secrets, { seats: 3, seed: SEED, storage });
  const [room] = await storage.listRooms();
  const id = room?.match;
  if (id === undefined || id === null) throw new Error('the simulated room has no match');
  const entries = report.match.lines.filter((line) => line.t !== 'end') as JournalEntry<unknown>[];
  return { dir, id, stored: report.match, entries };
}

/** What the command wrote, and its exit code. */
export interface Outcome {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Runs the command with `argv`, from the {@link FIXTURES} folder, and checks that neither of its
 * outputs contains {@link SEED}, whatever happened.
 */
export async function replay(...argv: string[]): Promise<Outcome> {
  let stdout = '';
  let stderr = '';
  const code = await run(argv, {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    cwd: FIXTURES,
  });
  expect(stdout.toLowerCase()).not.toContain(SEED);
  expect(stderr.toLowerCase()).not.toContain(SEED);
  return { code, stdout, stderr };
}

/** One error line of the command, as written on its standard error. */
export const ERROR_LINE = /^boardwarden-replay: [^\n]+\n$/;
