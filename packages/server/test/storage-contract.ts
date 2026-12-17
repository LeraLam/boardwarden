import { JOURNAL_FORMAT, RNG_VERSION, type JournalHeader } from '@boardwarden/core';
import { describe, expect, it } from 'vitest';
import {
  StaleAppendError,
  type EndLine,
  type EntryLine,
  type RoomRecord,
  type Storage,
} from '../src/storage.js';

const header: JournalHeader<unknown> = {
  format: JOURNAL_FORMAT,
  game: 'duel',
  gameVersion: '1',
  rngVersion: RNG_VERSION,
  seats: 2,
  options: { rounds: 3 },
  startedAt: '2026-12-03T10:00:00.000Z',
};

function room(id: string, over: Partial<RoomRecord> = {}): RoomRecord {
  return {
    id,
    game: 'duel',
    createdAt: 1000,
    lastActivity: 2000,
    owner: 'hash-0',
    phase: 'lobby',
    host: 0,
    seats: [
      { tokenHash: 'hash-0', left: false },
      { tokenHash: 'hash-1', left: false },
    ],
    options: { rounds: 3 },
    proposal: { n: 1, options: { rounds: 5 }, by: 1, accepted: [1] },
    match: null,
    matchNo: 0,
    rematch: [],
    ending: null,
    ...over,
  };
}

/** Returns the value, failing the test when it is missing. */
function must<T>(value: T | undefined | null): T {
  if (value === undefined || value === null) throw new Error('expected a value');
  return value;
}

const action = (version: number, extra: Partial<{ auto: 'timeout' }> = {}): EntryLine => ({
  t: 'action',
  seat: 0,
  action: { pick: version },
  version,
  ...extra,
});

const end = (version: number): EndLine => ({
  t: 'end',
  version,
  outcome: { status: 'stopped', reason: 'admin' },
  endedAt: '2026-12-03T10:05:00.000Z',
});

/**
 * The behaviour every `Storage` must have.
 *
 * Reused by the tests of each storage implementation.
 */
export function storageContract(name: string, make: () => Promise<Storage>): void {
  describe(name, () => {
    describe('rooms', () => {
      it('lists a saved room as an equal copy', async () => {
        const storage = await make();
        await storage.saveRoom(room('a'));
        expect(await storage.listRooms()).toEqual([room('a')]);
      });
      it('replaces a room saved again under the same id', async () => {
        const storage = await make();
        await storage.saveRoom(room('a'));
        await storage.saveRoom(room('a', { phase: 'playing', matchNo: 1 }));
        expect(await storage.listRooms()).toEqual([room('a', { phase: 'playing', matchNo: 1 })]);
      });
      it('does not change the storage when a returned room is modified', async () => {
        const storage = await make();
        await storage.saveRoom(room('a'));
        const [listed] = await storage.listRooms();
        const copy = must(listed);
        copy.phase = 'over';
        must(copy.seats[0]).left = true;
        expect(await storage.listRooms()).toEqual([room('a')]);
      });
      it('does not change the storage when a saved room is modified afterwards', async () => {
        const storage = await make();
        const saved = room('a');
        await storage.saveRoom(saved);
        must(saved.seats[1]).left = true;
        expect(await storage.listRooms()).toEqual([room('a')]);
      });
      it('removes a room, and accepts removing one that is absent', async () => {
        const storage = await make();
        await storage.saveRoom(room('a'));
        await storage.saveRoom(room('b'));
        await storage.deleteRoom('a');
        await expect(storage.deleteRoom('missing')).resolves.toBeUndefined();
        expect(await storage.listRooms()).toEqual([room('b')]);
      });
    });

    describe('matches', () => {
      it('reads back the header, the seed and no lines after createMatch', async () => {
        const storage = await make();
        await storage.createMatch('m1', header, 'seed-1');
        expect(await storage.readMatch('m1')).toEqual({ header, seed: 'seed-1', lines: [] });
      });
      it('rejects createMatch for an id that exists, and keeps header, seed and lines', async () => {
        const storage = await make();
        await storage.createMatch('m1', header, 'seed-1');
        await storage.appendLine('m1', action(1), 0);
        const other: JournalHeader<unknown> = { ...header, gameVersion: '2', options: null };
        await expect(storage.createMatch('m1', other, 'seed-2')).rejects.toThrow();
        expect(await storage.readMatch('m1')).toEqual({
          header,
          seed: 'seed-1',
          lines: [action(1)],
        });
      });
      it('does not alias the header given to createMatch or returned by readMatch', async () => {
        const storage = await make();
        const options = { rounds: 3 };
        const given = { ...header, options };
        await storage.createMatch('m1', given, 's');
        options.rounds = 9;
        (given as { game: string }).game = 'other';
        const read = must(await storage.readMatch('m1'));
        (read.header.options as { rounds: number }).rounds = 7;
        (read.header as { seats: number }).seats = 5;
        expect((await storage.readMatch('m1'))?.header).toEqual(header);
      });
      it('returns null for an unknown match', async () => {
        const storage = await make();
        expect(await storage.readMatch('nope')).toBeNull();
      });
      it('keeps lines in order, and an auto mark as written', async () => {
        const storage = await make();
        await storage.createMatch('m1', header, 's');
        const lines: EntryLine[] = [
          action(1),
          { t: 'undo', seat: 0, version: 2 },
          action(3, { auto: 'timeout' }),
          { t: 'rollback', to: 1, version: 4 },
        ];
        for (const [i, line] of lines.entries()) await storage.appendLine('m1', line, i);
        expect((await storage.readMatch('m1'))?.lines).toEqual(lines);
      });
      it('does not change the storage when a returned match or an appended line is modified', async () => {
        const storage = await make();
        await storage.createMatch('m1', header, 's');
        const line = action(1);
        await storage.appendLine('m1', line, 0);
        (line as { version: number }).version = 99;
        const read = await storage.readMatch('m1');
        must(read).lines.pop();
        expect((await storage.readMatch('m1'))?.lines).toEqual([action(1)]);
      });
      it('rejects appendLine for an unknown match', async () => {
        const storage = await make();
        await expect(storage.appendLine('nope', action(1), 0)).rejects.toThrow();
      });
      it('rejects appendLine after an end line', async () => {
        const storage = await make();
        await storage.createMatch('m1', header, 's');
        await storage.appendLine('m1', action(1), 0);
        await storage.appendLine('m1', end(1), 1);
        await expect(storage.appendLine('m1', action(2), 1)).rejects.toThrow();
        await expect(storage.appendLine('m1', end(1), 1)).rejects.toThrow();
        expect((await storage.readMatch('m1'))?.lines).toHaveLength(2);
      });
    });

    describe('version condition', () => {
      it('accepts the first line with expected 0', async () => {
        const storage = await make();
        await storage.createMatch('m1', header, 's');
        await expect(storage.appendLine('m1', action(1), 0)).resolves.toBeUndefined();
      });
      it('rejects the same line sent again, and writes it only once', async () => {
        const storage = await make();
        await storage.createMatch('m1', header, 's');
        await storage.appendLine('m1', action(1), 0);
        await expect(storage.appendLine('m1', action(1), 0)).rejects.toBeInstanceOf(
          StaleAppendError,
        );
        expect((await storage.readMatch('m1'))?.lines).toEqual([action(1)]);
      });
      it('rejects an expected version that is too large', async () => {
        const storage = await make();
        await storage.createMatch('m1', header, 's');
        await expect(storage.appendLine('m1', action(1), 5)).rejects.toBeInstanceOf(
          StaleAppendError,
        );
        expect((await storage.readMatch('m1'))?.lines).toEqual([]);
      });
      it('rejects an expected version that is too small', async () => {
        const storage = await make();
        await storage.createMatch('m1', header, 's');
        await storage.appendLine('m1', action(1), 0);
        await storage.appendLine('m1', action(2), 1);
        await expect(storage.appendLine('m1', action(3), 1)).rejects.toBeInstanceOf(
          StaleAppendError,
        );
        expect((await storage.readMatch('m1'))?.lines).toEqual([action(1), action(2)]);
      });
      it('writes an end line with expected equal to its own version', async () => {
        const storage = await make();
        await storage.createMatch('m1', header, 's');
        await storage.appendLine('m1', action(1), 0);
        await storage.appendLine('m1', end(1), 1);
        expect((await storage.readMatch('m1'))?.lines).toEqual([action(1), end(1)]);
      });
      it('rejects an end line whose expected version is wrong', async () => {
        const storage = await make();
        await storage.createMatch('m1', header, 's');
        await storage.appendLine('m1', action(1), 0);
        await expect(storage.appendLine('m1', end(1), 0)).rejects.toBeInstanceOf(StaleAppendError);
        await expect(storage.appendLine('m1', end(1), 2)).rejects.toBeInstanceOf(StaleAppendError);
        expect((await storage.readMatch('m1'))?.lines).toEqual([action(1)]);
      });
      it('writes an end line as the first line with expected 0', async () => {
        const storage = await make();
        await storage.createMatch('m1', header, 's');
        await storage.appendLine('m1', end(0), 0);
        expect((await storage.readMatch('m1'))?.lines).toEqual([end(0)]);
      });
    });
  });
}
