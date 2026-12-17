import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { StaleAppendError } from '@boardwarden/server';
import { afterAll, describe, expect, it } from 'vitest';
import { storageContract } from '../../server/test/storage-contract.js';
import { jsonlStorage } from '../src/index.js';
import { action, header, jsonLine, removeTempDirs, room, tempDir } from './fixtures.js';

afterAll(removeTempDirs);

storageContract('jsonlStorage', async () => jsonlStorage({ dir: await tempDir() }));

describe('jsonlStorage files', () => {
  it('writes a room as rooms/<id>.json, with no temporary file left', async () => {
    const dir = await tempDir();
    await jsonlStorage({ dir }).saveRoom(room('r1'));
    expect(await readdir(join(dir, 'rooms'))).toEqual(['r1.json']);
    expect(JSON.parse(await readFile(join(dir, 'rooms', 'r1.json'), 'utf8'))).toEqual(room('r1'));
  });

  it('writes the header, then one line per journal line, each ending with a newline', async () => {
    const dir = await tempDir();
    const storage = jsonlStorage({ dir });
    await storage.createMatch('m1', header, 'seed');
    await storage.appendLine('m1', action(1), 0);
    await storage.appendLine('m1', action(2), 1);
    expect(await readFile(join(dir, 'matches', 'm1.jsonl'), 'utf8')).toBe(
      jsonLine(header) + jsonLine(action(1)) + jsonLine(action(2)),
    );
  });

  it('keeps the seed out of the journal, in a file only its owner can read', async () => {
    const dir = await tempDir();
    await jsonlStorage({ dir }).createMatch('m1', header, 'secret-seed-42');
    expect(await readFile(join(dir, 'matches', 'm1.jsonl'), 'utf8')).not.toContain(
      'secret-seed-42',
    );
    const seed = join(dir, 'matches', 'm1.seed');
    expect(await readFile(seed, 'utf8')).toBe('secret-seed-42');
    expect((await stat(seed)).mode & 0o777).toBe(0o600);
  });

  it('lets a second instance on the same folder read the rooms, matches and lines', async () => {
    const dir = await tempDir();
    const first = jsonlStorage({ dir });
    await first.saveRoom(room('r1'));
    await first.saveRoom(room('r2'));
    await first.createMatch('m1', header, 'seed');
    await first.appendLine('m1', action(1), 0);
    const second = jsonlStorage({ dir });
    expect(await second.listRooms()).toEqual([room('r1'), room('r2')]);
    expect(await second.readMatch('m1')).toEqual({ header, seed: 'seed', lines: [action(1)] });
    await second.appendLine('m1', action(2), 1);
    expect((await first.readMatch('m1'))?.lines).toEqual([action(1), action(2)]);
  });

  it('rejects a line that another instance on the same folder already wrote', async () => {
    const dir = await tempDir();
    const first = jsonlStorage({ dir });
    await first.createMatch('m1', header, 'seed');
    const second = jsonlStorage({ dir });
    expect((await second.readMatch('m1'))?.lines).toEqual([]);
    await first.appendLine('m1', action(1), 0);
    await expect(second.appendLine('m1', action(1), 0)).rejects.toBeInstanceOf(StaleAppendError);
    expect(await readFile(join(dir, 'matches', 'm1.jsonl'), 'utf8')).toBe(
      jsonLine(header) + jsonLine(action(1)),
    );
  });

  it('writes the lines of one match one at a time', async () => {
    const dir = await tempDir();
    const storage = jsonlStorage({ dir });
    await storage.createMatch('m1', header, 'seed');
    const results = await Promise.allSettled([
      storage.appendLine('m1', action(1), 0),
      storage.appendLine('m1', action(1), 0),
      storage.readMatch('m1'),
    ]);
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect(results[1]).toMatchObject({ reason: expect.any(StaleAppendError) as unknown });
    expect(results[2]).toMatchObject({ value: { lines: [action(1)] } });
  });

  it('finds the version of a last line longer than one read of the file end', async () => {
    const storage = jsonlStorage({ dir: await tempDir() });
    await storage.createMatch('m1', header, 'seed');
    const long = action(1, 'x'.repeat(200_000));
    await storage.appendLine('m1', long, 0);
    await expect(storage.appendLine('m1', action(2), 0)).rejects.toBeInstanceOf(StaleAppendError);
    await storage.appendLine('m1', action(2), 1);
    await storage.appendLine('m1', action(3, 'y'.repeat(70_000)), 2);
    await storage.appendLine('m1', action(4), 3);
    expect((await storage.readMatch('m1'))?.lines).toEqual([
      long,
      action(2),
      action(3, 'y'.repeat(70_000)),
      action(4),
    ]);
  });

  it('accepts ids of 1 to 64 letters, digits, - and _', async () => {
    const storage = jsonlStorage({ dir: await tempDir() });
    const id = `aZ09_-${'x'.repeat(58)}`;
    await storage.saveRoom(room(id));
    await storage.saveRoom(room('a'));
    await storage.createMatch(id, header, 'seed');
    expect((await storage.listRooms()).map((listed) => listed.id)).toEqual([id, 'a'].sort());
    expect((await storage.readMatch(id))?.seed).toBe('seed');
  });
});
