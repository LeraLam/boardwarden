import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { rebuild, viewOf, type JournalEntry } from '@boardwarden/core';
import { jsonlStorage } from '@boardwarden/store-jsonl';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { secrets } from '../../server/test/fixtures/secrets.js';
import { ERROR_LINE, SEED, removeTempDirs, replay, simulated, tempDir } from './helpers.js';
import type { Simulated } from './helpers.js';

afterAll(removeTempDirs);

let journal: Simulated;
beforeAll(async () => {
  journal = await simulated();
});

/** Entry `index` of the simulated journal. */
function entry(index: number): JournalEntry<unknown> {
  const found = journal.entries[index];
  if (found === undefined) throw new Error(`no entry ${String(index)}`);
  return found;
}

/** `value` as a client receives it: written with `JSON.stringify` and read back. */
const asJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

/** The arguments of `show` for the simulated match, then `extra`. */
const show = (...extra: string[]): string[] => [
  'show',
  '--game',
  'secrets.ts',
  '--store',
  journal.dir,
  '--match',
  journal.id,
  ...extra,
];

const HIDDEN_STATE = /^boardwarden-replay: .*hidden state.*\n$/;

describe('boardwarden-replay show', () => {
  it('writes the state, every view, awaiting and result at the version asked', async () => {
    const { code, stdout, stderr } = await replay(...show('--at', '2'));
    expect(code).toBe(0);
    const { header, seed } = journal.stored;
    const match = rebuild(secrets, header, seed, journal.entries.slice(0, 2));
    const views = Object.fromEntries(
      ([0, 1, 2, 'spectator'] as const).map((viewer) => [
        String(viewer),
        asJson(viewOf(secrets, match, viewer)),
      ]),
    );
    expect(JSON.parse(stdout)).toEqual({
      match: journal.id,
      game: 'secrets',
      gameVersion: '1.0.0',
      version: 2,
      state: asJson(match.state),
      views,
      awaiting: [{ seat: 2, kind: 'discard' }],
      result: { status: 'playing' },
    });
    // Seats 0 and 1 have discarded one marker each; the spectator sees no hand.
    expect(views.spectator).toMatchObject({ hand: null, sizes: [2, 2, 3], turn: 2 });
    expect(stderr).toMatch(HIDDEN_STATE);
  });

  it('shows the last version without --at', async () => {
    const { code, stdout } = await replay(...show());
    expect(code).toBe(0);
    const last = journal.entries.length;
    expect(JSON.parse(stdout)).toMatchObject({
      version: last,
      awaiting: [],
      result: { status: 'over', reason: 'empty' },
      views: { spectator: { hand: null, sizes: [0, 0, 0] } },
    });
    expect(last).toBe(9);
  });

  it('shows version 0, the initial state', async () => {
    const { code, stdout } = await replay(...show('--at', '0'));
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({ version: 0, views: { 0: { sizes: [3, 3, 3] } } });
  });

  it('takes the definition whose version is the one of the header, among several --game', async () => {
    const { code, stdout } = await replay(
      'show',
      '--game',
      'secrets-v2.ts',
      '--game',
      'secrets.ts',
      '--store',
      journal.dir,
      '--match',
      journal.id,
    );
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({ gameVersion: '1.0.0', version: 9 });
  });

  it('replays a journal with a rollback line', async () => {
    const dir = await tempDir();
    const storage = jsonlStorage({ dir });
    await storage.createMatch('rolled', journal.stored.header, SEED);
    await storage.appendLine('rolled', entry(0), 0);
    await storage.appendLine('rolled', entry(1), 1);
    await storage.appendLine('rolled', { t: 'rollback', to: 1, version: 3 }, 2);
    const rolled = await replay(
      'show',
      '--game',
      'secrets.ts',
      '--store',
      dir,
      '--match',
      'rolled',
    );
    const once = await replay(...show('--at', '1'));
    expect(rolled.code).toBe(0);
    expect(JSON.parse(rolled.stdout)).toEqual({
      ...(JSON.parse(once.stdout) as object),
      match: 'rolled',
      version: 3,
    });
  });

  it('warns on stderr when reading truncates a cut last line', async () => {
    const dir = await tempDir();
    const storage = jsonlStorage({ dir });
    await storage.createMatch('cut', journal.stored.header, SEED);
    await storage.appendLine('cut', entry(0), 0);
    await appendFile(join(dir, 'matches', 'cut.jsonl'), '{"t":"action","se');
    const { code, stdout, stderr } = await replay(
      'show',
      '--game',
      'secrets.ts',
      '--store',
      dir,
      '--match',
      'cut',
    );
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({ version: 1 });
    expect(stderr.split('\n')[0]).toMatch(/^boardwarden-replay: warning: .*truncated/);
  });

  it.each([
    ['a version beyond the last one', ['--at', '10'], /version 10.*last version is 9/],
    ['an unknown match', ['--match', 'nope'], /match nope is not in the store/],
  ])('fails with code 2 and one line on stderr for %s', async (_, extra, message) => {
    const argv = show();
    // A later --match replaces the first one.
    const { code, stdout, stderr } = await replay(...argv, ...extra);
    expect(code).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toMatch(ERROR_LINE);
    expect(stderr).toMatch(message);
  });

  it.each([
    ['a module that is not found', 'missing.ts', /cannot load the game module missing\.ts/],
    ['a module without a game', 'not-a-game.ts', /not-a-game\.ts exports no game/],
    [
      'a module with an invalid game',
      'invalid-game.ts',
      /invalid-game\.ts exports an invalid game/,
    ],
    ['no definition at the version of the header', 'secrets-v2.ts', /version 1\.0\.0/],
  ])('fails with code 2 and one line on stderr for %s', async (_, module, message) => {
    const { code, stdout, stderr } = await replay(
      'show',
      '--game',
      module,
      '--store',
      journal.dir,
      '--match',
      journal.id,
    );
    expect(code).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toMatch(ERROR_LINE);
    expect(stderr).toMatch(message);
  });

  it('writes nothing when the output would contain the seed', async () => {
    const { code, stdout, stderr } = await replay(
      'show',
      '--game',
      'secrets-keeps-seed.ts',
      '--store',
      journal.dir,
      '--match',
      journal.id,
    );
    expect(code).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toMatch(ERROR_LINE);
    expect(stderr).toMatch(/would contain the seed/);
  });

  it('removes the seed from an error message, on one line', async () => {
    const { code, stderr } = await replay(
      'show',
      '--game',
      'secrets-throws-seed.ts',
      '--store',
      journal.dir,
      '--match',
      journal.id,
    );
    expect(code).toBe(2);
    expect(stderr).toMatch(ERROR_LINE);
    expect(stderr).toMatch(/no view for the match of seed \[seed\]/);
  });
});

describe('boardwarden-replay usage', () => {
  it('prints its help with --help, warning against a running server', async () => {
    const { code, stdout, stderr } = await replay('--help');
    expect(code).toBe(0);
    expect(stderr).toBe('');
    expect(stdout).toMatch(/^Usage:/);
    expect(stdout).toMatch(/boardwarden-replay show --game <module>/);
    expect(stdout).toMatch(/boardwarden-replay compare --game <module>/);
    expect(stdout).toMatch(/hidden state/);
    expect(stdout).toMatch(/running server/);
  });

  it.each([
    ['no command', [], /missing command/],
    ['an unknown command', ['list'], /unknown command "list"/],
    ['an unknown option', ['show', '--verbose'], /verbose/],
    ['a missing --store', ['show', '--game', 'secrets.ts', '--match', 'm'], /--store/],
    ['a missing --game', ['show', '--store', '.', '--match', 'm'], /--game/],
    [
      'a missing --against',
      ['compare', '--game', 'a', '--store', '.', '--match', 'm'],
      /--against/,
    ],
    [
      '--against with show',
      ['show', '--game', 'a', '--against', 'b', '--store', '.', '--match', 'm'],
      /--against/,
    ],
    [
      '--at with compare',
      ['compare', '--game', 'a', '--against', 'b', '--store', '.', '--match', 'm', '--at', '1'],
      /--at/,
    ],
    [
      'a version that is not a whole number',
      ['show', '--game', 'a', '--store', '.', '--match', 'm', '--at', '1.5'],
      /--at/,
    ],
    ['an extra argument', ['show', 'more', '--game', 'a', '--store', '.', '--match', 'm'], /more/],
  ])('fails with code 2 and one line on stderr for %s', async (_, argv, message) => {
    const { code, stdout, stderr } = await replay(...argv);
    expect(code).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toMatch(ERROR_LINE);
    expect(stderr).toMatch(message);
  });
});
