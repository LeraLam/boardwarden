import { journalHeader } from '@boardwarden/core';
import { jsonlStorage } from '@boardwarden/store-jsonl';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { counter } from '../../core/test/fixtures/counter.js';
import { ERROR_LINE, SEED, removeTempDirs, replay, simulated, tempDir } from './helpers.js';
import type { Simulated } from './helpers.js';

afterAll(removeTempDirs);

let journal: Simulated;
beforeAll(async () => {
  journal = await simulated();
});

/** The arguments of `compare` of `game` against `against`, on the simulated match. */
const compare = (game: string, against: string): string[] => [
  'compare',
  '--game',
  game,
  '--against',
  against,
  '--store',
  journal.dir,
  '--match',
  journal.id,
];

describe('boardwarden-replay compare', () => {
  it('finds no difference between a game and itself: code 0, { "ok": true }', async () => {
    const { code, stdout, stderr } = await replay(...compare('secrets.ts', 'secrets.ts'));
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toEqual({ ok: true });
    expect(stderr).toBe('');
  });

  it('finds no difference with a new version that keeps the rules', async () => {
    const { code, stdout } = await replay(...compare('secrets.ts', 'secrets-v2.ts'));
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toEqual({ ok: true });
  });

  it('reports the step and the seat when a version shows seat 1 one more detail: code 1', async () => {
    const { code, stdout, stderr } = await replay(...compare('secrets.ts', 'secrets-peek.ts'));
    expect(code).toBe(1);
    expect(stderr).toBe('');
    const report: unknown = JSON.parse(stdout);
    expect(report).toMatchObject({ ok: false, step: 0, what: 'view', viewer: 1 });
    expect(report).toHaveProperty('message', expect.stringMatching(/^Seat 1 .*step 0/));
  });

  it('replays the undo lines of a journal as undos', async () => {
    const dir = await tempDir();
    const storage = jsonlStorage({ dir });
    const header = journalHeader(
      counter,
      { seed: SEED, seats: 2, options: undefined },
      '2026-12-03T10:00:00.000Z',
    );
    await storage.createMatch('undone', header, SEED);
    await storage.appendLine(
      'undone',
      { t: 'action', seat: 0, action: { type: 'add', n: 2 }, version: 1 },
      0,
    );
    await storage.appendLine('undone', { t: 'undo', seat: 0, version: 2 }, 1);
    await storage.appendLine(
      'undone',
      { t: 'action', seat: 0, action: { type: 'add', n: 1 }, version: 3 },
      2,
    );
    const args = (against: string): string[] => [
      'compare',
      '--game',
      'counter.ts',
      '--against',
      against,
      '--store',
      dir,
      '--match',
      'undone',
    ];
    const same = await replay(...args('counter.ts'));
    expect(same.code).toBe(0);
    expect(JSON.parse(same.stdout)).toEqual({ ok: true });
    // Adding 1 adds 2 in this version: the first difference is at step 3, after the undo of
    // step 2, where seat 0 sees its own provisional action.
    const changed = await replay(...args('counter-adds-two.ts'));
    expect(changed.code).toBe(1);
    expect(JSON.parse(changed.stdout)).toMatchObject({
      ok: false,
      step: 3,
      what: 'view',
      viewer: 0,
    });
  });

  it('refuses a journal with a rollback line: code 2', async () => {
    const dir = await tempDir();
    const storage = jsonlStorage({ dir });
    const [first] = journal.entries;
    if (first === undefined) throw new Error('the simulated journal is empty');
    await storage.createMatch('rolled', journal.stored.header, SEED);
    await storage.appendLine('rolled', first, 0);
    await storage.appendLine('rolled', { t: 'rollback', to: 0, version: 2 }, 1);
    const { code, stdout, stderr } = await replay(
      'compare',
      '--game',
      'secrets.ts',
      '--against',
      'secrets.ts',
      '--store',
      dir,
      '--match',
      'rolled',
    );
    expect(code).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toMatch(ERROR_LINE);
    expect(stderr).toMatch(/rollback/);
  });

  it.each([
    ['--against cannot be loaded', 'secrets.ts', 'missing.ts', /missing\.ts/],
    ['no --game matches the version of the header', 'secrets-v2.ts', 'secrets.ts', /1\.0\.0/],
    ['--against is another game', 'secrets.ts', 'counter.ts', /"secrets", not "counter"/],
  ])('fails with code 2 and one line on stderr when %s', async (_, game, against, message) => {
    const { code, stdout, stderr } = await replay(...compare(game, against));
    expect(code).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toMatch(ERROR_LINE);
    expect(stderr).toMatch(message);
  });
});
