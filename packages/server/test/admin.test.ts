import { defineGame } from '@boardwarden/core';
import type { Viewer } from '@boardwarden/core';
import { describe, expect, it } from 'vitest';
import { counter, type CounterState } from '../../core/test/fixtures/counter.js';
import { memoryStorage, type Runtime, type ServerMessage, type Storage } from '../src/index.js';
import { clear, error, join, lastRoom, openRoom, say, settle, setup, START } from './helpers.js';

const EVERY_ACTION = [{ type: 'add', n: 1 }, { type: 'add', n: 2 }, { type: 'pass' }];

/** The `state` of a running `counter` match whose view is `view`, as `viewer` sees it. */
function counterState(version: number, viewer: Viewer, view: Partial<CounterState>): ServerMessage {
  const full: CounterState = { total: 0, active: 0, seats: 2, winner: null, ...view };
  return {
    type: 'state',
    version,
    view: full,
    awaiting: [{ seat: full.active, kind: 'play' }],
    legal: viewer === full.active ? EVERY_ACTION : [],
    canUndo: false,
    result: { status: 'playing' },
  };
}

/**
 * Starts a `counter` match with two seats and a spectator, plays `add`, `pass`, `add`, `pass`
 * (versions 1 to 4), and clears what everyone received.
 */
async function fourActions(runtime: Runtime) {
  const room = await openRoom(runtime, 2);
  const watcher = await join(runtime, { room: room.roomId, spectator: true });
  say(room.at(0).handler, { type: 'start' });
  say(room.at(0).handler, { type: 'action', version: 0, action: { type: 'add', n: 1 } });
  say(room.at(0).handler, { type: 'action', version: 1, action: { type: 'pass' } });
  say(room.at(1).handler, { type: 'action', version: 2, action: { type: 'add', n: 2 } });
  say(room.at(1).handler, { type: 'action', version: 3, action: { type: 'pass' } });
  await settle();
  const all = [...room.clients, watcher];
  clear(all);
  return { ...room, watcher, all };
}

const journal = async (storage: Storage, roomId: string) =>
  (await storage.readMatch(`${roomId}-1`))?.lines ?? [];

describe('rollback', () => {
  it('writes a rollback line and sends everyone the state of that version, at a new version', async () => {
    const { runtime, storage } = setup(counter, { room: { spectators: 1 } });
    const room = await fourActions(runtime);
    await runtime.rollback(room.roomId, 2);
    expect((await journal(storage, room.roomId)).at(-1)).toEqual({
      t: 'rollback',
      to: 2,
      version: 5,
    });
    expect(room.at(0).connection.sent).toEqual([counterState(5, 0, { total: 1, active: 1 })]);
    expect(room.at(1).connection.sent).toEqual([counterState(5, 1, { total: 1, active: 1 })]);
    expect(room.watcher.connection.sent).toEqual([
      counterState(5, 'spectator', { total: 1, active: 1 }),
    ]);
    say(room.at(1).handler, { type: 'action', version: 5, action: { type: 'pass' } });
    await settle();
    expect(room.at(0).connection.sent.at(-1)).toEqual(counterState(6, 0, { total: 1 }));
  });

  it('runs after the messages queued before it', async () => {
    const { runtime, storage } = setup(counter);
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'start' });
    say(room.at(0).handler, { type: 'action', version: 0, action: { type: 'pass' } });
    await runtime.rollback(room.roomId, 0);
    expect(await journal(storage, room.roomId)).toEqual([
      { t: 'action', seat: 0, action: { type: 'pass' }, version: 1 },
      { t: 'rollback', to: 0, version: 2 },
    ]);
  });

  it.each([7, -1, 1.5])(
    'to %s, a version never reached, rejects and changes nothing',
    async (to) => {
      const { runtime, storage } = setup(counter, { room: { spectators: 1 } });
      const room = await fourActions(runtime);
      const before = await journal(storage, room.roomId);
      await expect(runtime.rollback(room.roomId, to)).rejects.toThrow();
      expect(await journal(storage, room.roomId)).toEqual(before);
      for (const client of room.all) expect(client.connection.sent).toEqual([]);
      say(room.at(0).handler, { type: 'action', version: 4, action: { type: 'pass' } });
      await settle();
      expect(room.at(0).connection.sent).toEqual([counterState(5, 0, { total: 3, active: 1 })]);
    },
  );

  it('rejects in the lobby, once the match is over, and for an unknown room', async () => {
    const { runtime, storage } = setup(counter);
    const room = await openRoom(runtime, 2);
    await expect(runtime.rollback(room.roomId, 0)).rejects.toThrow(/playing/);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    await runtime.stop(room.roomId);
    const before = await journal(storage, room.roomId);
    await expect(runtime.rollback(room.roomId, 0)).rejects.toThrow(/playing/);
    expect(await journal(storage, room.roomId)).toEqual(before);
    await expect(runtime.rollback('A'.repeat(22), 0)).rejects.toThrow(/room/);
  });

  it('rejects when the rollback line cannot be written, and changes nothing', async () => {
    const inner = memoryStorage();
    let broken = false;
    const storage: Storage = {
      ...inner,
      appendLine: (id, line, expected) =>
        broken ? Promise.reject(new Error('disk full')) : inner.appendLine(id, line, expected),
    };
    const { runtime } = setup(counter, { storage, room: { spectators: 1 } });
    const room = await fourActions(runtime);
    broken = true;
    await expect(runtime.rollback(room.roomId, 2)).rejects.toThrow('disk full');
    for (const client of room.all) expect(client.connection.sent).toEqual([]);
    broken = false;
    say(room.at(0).handler, { type: 'action', version: 4, action: { type: 'pass' } });
    await settle();
    expect((await journal(storage, room.roomId)).at(-1)).toMatchObject({ t: 'action', version: 5 });
  });

  it('replays the journal with the game version that recorded it', async () => {
    const inner = memoryStorage();
    const storage: Storage = {
      ...inner,
      readMatch: async (id) => {
        const stored = await inner.readMatch(id);
        return stored === null
          ? null
          : { ...stored, header: { ...stored.header, gameVersion: '0.9.0' } };
      },
    };
    const old = defineGame({ ...counter, version: '0.9.0' });
    const { runtime } = setup(counter, {
      storage,
      previousVersions: [old],
      room: { spectators: 1 },
    });
    const room = await fourActions(runtime);
    await runtime.rollback(room.roomId, 2);
    expect(room.at(1).connection.sent).toEqual([counterState(5, 1, { total: 1, active: 1 })]);

    const { runtime: unknown } = setup(counter, { storage, room: { spectators: 1 } });
    const other = await fourActions(unknown);
    await expect(unknown.rollback(other.roomId, 2)).rejects.toThrow(/0\.9\.0/);
  });
});

describe('stop', () => {
  it('ends the match with stopped / admin and tells everyone', async () => {
    const { runtime, storage, clock } = setup(counter, { room: { spectators: 1 } });
    const room = await fourActions(runtime);
    clock.advance(3_000);
    await runtime.stop(room.roomId);
    const ending = { status: 'stopped', reason: 'admin' };
    expect((await journal(storage, room.roomId)).at(-1)).toEqual({
      t: 'end',
      version: 4,
      outcome: ending,
      endedAt: new Date(START + 3_000).toISOString(),
    });
    for (const client of room.all) {
      expect(client.connection.sent.map((m) => m.type)).toEqual(['room']);
      expect(lastRoom(client)).toMatchObject({ phase: 'over', ending });
    }
    expect((await storage.listRooms())[0]).toMatchObject({ phase: 'over', ending });
    say(room.at(0).handler, { type: 'action', version: 4, action: { type: 'pass' } });
    await settle();
    expect(room.at(0).connection.sent.at(-1)).toEqual(error('game_over'));
  });

  it('rejects outside a match, and when the end cannot be written', async () => {
    const inner = memoryStorage();
    let broken = false;
    const storage: Storage = {
      ...inner,
      appendLine: (id, line, expected) =>
        broken ? Promise.reject(new Error('disk full')) : inner.appendLine(id, line, expected),
    };
    const { runtime } = setup(counter, { storage, room: { spectators: 1 } });
    const lobby = await openRoom(runtime, 2);
    await expect(runtime.stop(lobby.roomId)).rejects.toThrow(/playing/);
    await expect(runtime.stop('A'.repeat(22))).rejects.toThrow(/room/);
    const room = await fourActions(runtime);
    broken = true;
    await expect(runtime.stop(room.roomId)).rejects.toThrow('disk full');
    for (const client of room.all) expect(client.connection.sent).toEqual([]);
    expect((await storage.listRooms()).find((r) => r.id === room.roomId)?.phase).toBe('playing');
  });
});
