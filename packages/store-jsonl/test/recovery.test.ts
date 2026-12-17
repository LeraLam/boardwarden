import { appendFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LogEntry } from '@boardwarden/server';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { duel } from '../../server/test/fixtures/duel.js';
import {
  join as joinRoom,
  lastRoom,
  nth,
  openRoom,
  say,
  setup as runtimeSetup,
} from '../../server/test/helpers.js';
import { jsonlStorage } from '../src/index.js';
import { action, header, jsonLine, removeTempDirs, room, tempDir } from './fixtures.js';

afterAll(removeTempDirs);

const CUT = '{"t":"action","seat":0,"act';

/** A storage on a new folder, its log entries, and the path of the journal of match `m1`. */
async function setup() {
  const dir = await tempDir();
  const logged: LogEntry[] = [];
  const storage = jsonlStorage({ dir, log: (entry) => logged.push(entry) });
  return { dir, logged, storage, journal: join(dir, 'matches', 'm1.jsonl') };
}

describe('a journal whose last line was cut by a crash', () => {
  it('reads the complete lines, removes the cut one from the file and logs it once', async () => {
    const { logged, storage, journal } = await setup();
    await storage.createMatch('m1', header, 'seed');
    await storage.appendLine('m1', action(1), 0);
    await appendFile(journal, CUT);
    expect(await storage.readMatch('m1')).toEqual({ header, seed: 'seed', lines: [action(1)] });
    expect(await readFile(journal, 'utf8')).toBe(jsonLine(header) + jsonLine(action(1)));
    expect((await storage.readMatch('m1'))?.lines).toEqual([action(1)]);
    expect(logged).toEqual([
      { level: 'error', event: 'truncated_line', error: expect.any(Error) as unknown },
    ]);
  });

  it('appends after the complete lines once read: readMatch, appendLine, readMatch', async () => {
    const { logged, storage, journal } = await setup();
    await storage.createMatch('m1', header, 'seed');
    await storage.appendLine('m1', action(1), 0);
    await storage.appendLine('m1', action(2), 1);
    await appendFile(journal, CUT);
    expect((await storage.readMatch('m1'))?.lines).toEqual([action(1), action(2)]);
    await storage.appendLine('m1', action(3), 2);
    expect((await storage.readMatch('m1'))?.lines).toEqual([action(1), action(2), action(3)]);
    expect(logged.map((entry) => entry.event)).toEqual(['truncated_line']);
  });

  it('removes the cut line before appending, without a readMatch first', async () => {
    const { logged, storage, journal } = await setup();
    await storage.createMatch('m1', header, 'seed');
    await storage.appendLine('m1', action(1), 0);
    await appendFile(journal, CUT);
    await storage.appendLine('m1', action(2), 1);
    expect(await readFile(journal, 'utf8')).toBe(
      jsonLine(header) + jsonLine(action(1)) + jsonLine(action(2)),
    );
    expect(logged.map((entry) => [entry.level, entry.event])).toEqual([
      ['error', 'truncated_line'],
    ]);
  });

  it('removes a cut header, then finds no header', async () => {
    const { logged, storage, journal } = await setup();
    await storage.createMatch('m1', header, 'seed');
    await writeFile(journal, '{"format":1,"ga');
    await expect(storage.readMatch('m1')).rejects.toThrow('no header');
    expect(await readFile(journal, 'utf8')).toBe('');
    await expect(storage.appendLine('m1', action(1), 0)).rejects.toThrow('no header');
    expect(logged.map((entry) => entry.event)).toEqual(['truncated_line']);
  });

  it('reads and appends all the same when log throws', async () => {
    const dir = await tempDir();
    const storage = jsonlStorage({
      dir,
      log: () => {
        throw new Error('the logger failed');
      },
    });
    await storage.createMatch('m1', header, 'seed');
    await storage.appendLine('m1', action(1), 0);
    const journal = join(dir, 'matches', 'm1.jsonl');
    await appendFile(journal, CUT);
    expect((await storage.readMatch('m1'))?.lines).toEqual([action(1)]);
    await appendFile(journal, CUT);
    await storage.appendLine('m1', action(2), 1);
    expect((await storage.readMatch('m1'))?.lines).toEqual([action(1), action(2)]);
    await storage.saveRoom(room('r1'));
    await writeFile(join(dir, 'rooms', 'r2.json'), '');
    expect(await storage.listRooms()).toEqual([room('r1')]);
  });

  it('writes error entries with console.error when no log is given', async () => {
    const dir = await tempDir();
    const storage = jsonlStorage({ dir });
    await storage.createMatch('m1', header, 'seed');
    await appendFile(join(dir, 'matches', 'm1.jsonl'), CUT);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await storage.readMatch('m1');
      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({ level: 'error', event: 'truncated_line' }),
      );
    } finally {
      spy.mockRestore();
    }
  });
});

describe('an unreadable journal', () => {
  it('rejects readMatch when a line in the middle is not JSON', async () => {
    const { storage, journal } = await setup();
    await storage.createMatch('m1', header, 'seed');
    await appendFile(journal, `not json\n${jsonLine(action(1))}`);
    await expect(storage.readMatch('m1')).rejects.toThrow('line 2');
  });

  it('rejects readMatch when a line is JSON but not a journal line', async () => {
    const { storage, journal } = await setup();
    await storage.createMatch('m1', header, 'seed');
    await appendFile(journal, `${jsonLine({ t: 'action' })}${jsonLine(action(2))}`);
    await expect(storage.readMatch('m1')).rejects.toThrow('line 2');
  });

  it.each([['not json\n'], ['42\n'], ['null\n'], ['[]\n']])(
    'rejects readMatch when the header is %j',
    async (text) => {
      const { storage, journal } = await setup();
      await storage.createMatch('m1', header, 'seed');
      await writeFile(journal, text);
      await expect(storage.readMatch('m1')).rejects.toThrow('header');
    },
  );

  it('rejects appendLine, writing nothing, when the last line is unreadable', async () => {
    const { storage, journal } = await setup();
    await storage.createMatch('m1', header, 'seed');
    await appendFile(journal, 'not json\n');
    await expect(storage.appendLine('m1', action(1), 0)).rejects.toThrow();
    expect(await readFile(journal, 'utf8')).toBe(`${jsonLine(header)}not json\n`);
  });

  it('rejects readMatch when the seed file is missing', async () => {
    const { dir, storage } = await setup();
    await storage.createMatch('m1', header, 'seed');
    await rm(join(dir, 'matches', 'm1.seed'));
    await expect(storage.readMatch('m1')).rejects.toThrow();
  });
});

describe('a match whose creation was cut by a crash', () => {
  const other = { ...header, gameVersion: '2' };

  /** Creates match `m1` with `other` and `new-seed`, and checks what is then stored. */
  async function createsAfresh(dir: string, storage: ReturnType<typeof jsonlStorage>) {
    await storage.createMatch('m1', other, 'new-seed');
    expect(await storage.readMatch('m1')).toEqual({ header: other, seed: 'new-seed', lines: [] });
    expect((await readdir(join(dir, 'matches'))).sort()).toEqual(['m1.jsonl', 'm1.seed']);
    expect((await stat(join(dir, 'matches', 'm1.seed'))).mode & 0o777).toBe(0o600);
  }

  it('creates the match over a seed left without a journal', async () => {
    const { dir, storage } = await setup();
    await mkdir(join(dir, 'matches'));
    await writeFile(join(dir, 'matches', 'm1.seed'), 'orphan-seed');
    expect(await storage.readMatch('m1')).toBeNull();
    await createsAfresh(dir, storage);
  });

  it('creates the match over a journal removed after its creation', async () => {
    const { dir, storage, journal } = await setup();
    await storage.createMatch('m1', header, 'old-seed');
    await rm(journal);
    await createsAfresh(dir, storage);
  });

  it.each([[''], ['{"format":1,"ga']])(
    'creates the match over a journal holding only %j, and a temporary header',
    async (text) => {
      const { dir, storage, journal } = await setup();
      await storage.createMatch('m1', header, 'old-seed');
      await writeFile(journal, text);
      await writeFile(`${journal}.tmp`, '{"format"');
      await createsAfresh(dir, storage);
    },
  );

  it('keeps the journal and leaves the seed absent when a duplicate is refused', async () => {
    const { dir, storage, journal } = await setup();
    await storage.createMatch('m1', header, 'seed');
    await storage.appendLine('m1', action(1), 0);
    await rm(join(dir, 'matches', 'm1.seed'));
    await expect(storage.createMatch('m1', other, 'new-seed')).rejects.toThrow('already exists');
    expect((await readdir(join(dir, 'matches'))).sort()).toEqual(['m1.jsonl']);
    expect(await readFile(journal, 'utf8')).toBe(jsonLine(header) + jsonLine(action(1)));
  });

  it('rejects createMatch on a disk error other than a missing journal', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, 'matches'), 'not a folder');
    await expect(jsonlStorage({ dir }).createMatch('m1', header, 'seed')).rejects.toThrow();
  });

  it('lets a room start its match when its next match id has an orphan seed', async () => {
    const dir = await tempDir();
    const { runtime, logs } = runtimeSetup(duel, { storage: jsonlStorage({ dir }) });
    const opened = await openRoom(runtime, 2);
    await mkdir(join(dir, 'matches'), { recursive: true });
    await writeFile(join(dir, 'matches', `${opened.roomId}-1.seed`), 'orphan-seed');
    say(opened.at(0).handler, { type: 'start' });
    await vi.waitFor(() => {
      expect(lastRoom(opened.at(1))).toMatchObject({ phase: 'playing', matchNo: 1 });
    });
    expect((await readFile(join(dir, 'matches', `${opened.roomId}-1.seed`), 'utf8')).length).toBe(
      32,
    );
    expect(logs).toEqual([]);
    await runtime.close();
  });
});

describe('rooms after a crash', () => {
  it('does not list a temporary room file, nor any file that is not a room', async () => {
    const { dir, storage } = await setup();
    await storage.saveRoom(room('r1'));
    await writeFile(join(dir, 'rooms', 'r2.json.tmp'), '{"id":"r2"');
    await writeFile(join(dir, 'rooms', 'notes.txt'), 'x');
    await writeFile(join(dir, 'rooms', 'a.b.json'), '{}');
    expect(await storage.listRooms()).toEqual([room('r1')]);
  });

  it('skips and logs each room file it cannot read, lists the others and leaves the files', async () => {
    const { dir, logged, storage } = await setup();
    await storage.saveRoom(room('r1'));
    await storage.saveRoom(room('r4'));
    const rooms = join(dir, 'rooms');
    // Empty after a power loss, cut, a folder, not an object, another room's content.
    await writeFile(join(rooms, 'r0.json'), '');
    await writeFile(join(rooms, 'r2.json'), '{"id":"r2","pha');
    await mkdir(join(rooms, 'r3.json'));
    await writeFile(join(rooms, 'r5.json'), 'null');
    await writeFile(join(rooms, 'r6.json'), JSON.stringify(room('r1')));
    await writeFile(join(rooms, 'r7.json'), JSON.stringify({ ...room('r7'), phase: 'paused' }));
    expect(await storage.listRooms()).toEqual([room('r1'), room('r4')]);
    expect(logged).toEqual(
      ['r0', 'r2', 'r3', 'r5', 'r6', 'r7'].map((id) => ({
        level: 'error',
        event: 'room_unreadable',
        room: id,
        error: expect.any(Error) as unknown,
      })),
    );
    expect((await readdir(rooms)).sort()).toEqual(
      ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7'].map((id) => `${id}.json`),
    );
  });

  it('lets the runtime start with an unreadable room file, and restore the other rooms', async () => {
    const dir = await tempDir();
    const first = runtimeSetup(duel, { storage: jsonlStorage({ dir }) });
    const opened = await openRoom(first.runtime, 2);
    await first.runtime.close();
    await writeFile(join(dir, 'rooms', 'broken.json'), '');
    const logged: LogEntry[] = [];
    const storage = jsonlStorage({ dir, log: (entry) => logged.push(entry) });
    const { runtime } = runtimeSetup(duel, { storage });
    expect(await runtime.start()).toEqual({ restored: 0, stopped: [] });
    expect(logged).toEqual([
      expect.objectContaining({ level: 'error', event: 'room_unreadable', room: 'broken' }),
    ]);
    const host = await joinRoom(runtime, { room: opened.roomId, token: nth(opened.tokens, 0) });
    expect(lastRoom(host)).toMatchObject({ phase: 'lobby', host: 0 });
    await runtime.close();
  });

  it('rejects listRooms and readMatch on a disk error other than a missing file', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, 'rooms'), 'not a folder');
    await mkdir(join(dir, 'matches', 'm1.jsonl'), { recursive: true });
    const storage = jsonlStorage({ dir });
    await expect(storage.listRooms()).rejects.toThrow();
    await expect(storage.readMatch('m1')).rejects.toThrow();
  });

  it('lists no room in a folder never written to', async () => {
    const dir = await tempDir();
    expect(await jsonlStorage({ dir: join(dir, 'absent') }).listRooms()).toEqual([]);
    expect(await jsonlStorage({ dir: join(dir, 'absent') }).readMatch('m1')).toBeNull();
  });
});

describe('ids that would leave the folder', () => {
  const hostile = [
    '..',
    '../x',
    'a/b',
    'a\\b',
    '.',
    '',
    'a.b',
    'C:x',
    'x\n',
    'x\0',
    ' x',
    '%2e%2e',
    'é',
    'a'.repeat(65),
  ];

  it.each(hostile)('refuses %j before touching the disk', async (id) => {
    const parent = await tempDir();
    const storage = jsonlStorage({ dir: join(parent, 'data') });
    await expect(storage.saveRoom(room(id))).rejects.toThrow('invalid storage id');
    await expect(storage.deleteRoom(id)).rejects.toThrow('invalid storage id');
    await expect(storage.createMatch(id, header, 'seed')).rejects.toThrow('invalid storage id');
    await expect(storage.appendLine(id, action(1), 0)).rejects.toThrow('invalid storage id');
    await expect(storage.readMatch(id)).rejects.toThrow('invalid storage id');
    expect(await readdir(parent, { recursive: true })).toEqual([]);
  });

  it('refuses the examples of the plan without creating any file', async () => {
    const parent = await tempDir();
    const storage = jsonlStorage({ dir: join(parent, 'data') });
    await storage.saveRoom(room('r1'));
    await storage.createMatch('m1', header, 'seed');
    const before = (await readdir(parent, { recursive: true })).sort();
    await expect(storage.saveRoom(room('../x'))).rejects.toThrow('invalid storage id');
    await expect(storage.createMatch('a/b', header, 'seed')).rejects.toThrow('invalid storage id');
    await expect(storage.readMatch('..')).rejects.toThrow('invalid storage id');
    expect((await readdir(parent, { recursive: true })).sort()).toEqual(before);
  });
});
