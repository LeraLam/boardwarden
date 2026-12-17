import { describe, expect, it, vi } from 'vitest';
import { counter } from '../../core/test/fixtures/counter.js';
import { memoryStorage, type Storage } from '../src/index.js';
import { Quotas } from '../src/quotas.js';
import { connectFake } from '../src/testing/index.js';
import { duel } from './fixtures/duel.js';
import { error, join, journal, openRoom, say, settle, setup, START } from './helpers.js';

const HOUR = 3_600_000;
const SWEEP = 600_000;

describe('the sweep', () => {
  it('deletes a room where no match was played once pendingTtlMs has passed, at the next sweep', async () => {
    const { runtime, storage, clock } = setup(duel);
    await runtime.start();
    const room = await openRoom(runtime, 2);
    clock.advance(HOUR);
    await settle();
    expect(await storage.listRooms()).toHaveLength(1);
    expect(room.at(0).connection.closedWith).toBeNull();
    clock.advance(SWEEP);
    await settle();
    expect(await storage.listRooms()).toEqual([]);
    expect(room.clients.map((client) => client.connection.closedWith)).toEqual([
      'room_closed',
      'room_closed',
    ]);
    const late = await join(runtime, { room: room.roomId });
    expect(late.connection.sent).toEqual([error('room_not_found')]);
  });

  it('ends a played match stopped / expired after idleTtlMs without activity, and deletes the room', async () => {
    const { runtime, storage, clock } = setup(counter, { room: { turnTimeoutMs: 100 * HOUR } });
    await runtime.start();
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'start' });
    say(room.at(0).handler, { type: 'action', version: 0, action: { type: 'pass' } });
    await settle();
    clock.advance(24 * HOUR);
    await settle();
    expect(await storage.listRooms()).toHaveLength(1);
    expect(room.at(0).connection.closedWith).toBeNull();
    clock.advance(SWEEP);
    await settle();
    expect((await journal(storage, room.roomId)).at(-1)).toEqual({
      t: 'end',
      version: 1,
      outcome: { status: 'stopped', reason: 'expired' },
      endedAt: new Date(START + 24 * HOUR + SWEEP).toISOString(),
    });
    expect(room.clients.map((client) => client.connection.closedWith)).toEqual([
      'room_closed',
      'room_closed',
    ]);
    expect(await storage.listRooms()).toEqual([]);
    // Only the sweep is still armed: the turn timer of the match went with the room.
    expect(clock.pending()).toBe(1);
  });

  it('counts idleTtlMs from the last activity', async () => {
    const { runtime, storage, clock } = setup(counter);
    await runtime.start();
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    clock.advance(12 * HOUR);
    say(room.at(0).handler, { type: 'action', version: 0, action: { type: 'pass' } });
    await settle();
    clock.advance(24 * HOUR);
    await settle();
    expect(await storage.listRooms()).toHaveLength(1);
    clock.advance(SWEEP);
    await settle();
    expect(await storage.listRooms()).toEqual([]);
  });

  it('gives the deleted room back to the count of its address', async () => {
    const { runtime, clock } = setup(duel, { limits: { maxRoomsPerAddress: 1 } });
    await runtime.start();
    expect(await runtime.createRoom({ address: '10.0.0.9' })).toHaveProperty('roomId');
    expect(await runtime.createRoom({ address: '10.0.0.9' })).toEqual({ refused: 'per_address' });
    clock.advance(HOUR + SWEEP);
    await settle();
    expect(await runtime.createRoom({ address: '10.0.0.9' })).toHaveProperty('roomId');
  });

  it('deletes the room even when its end line or its deletion cannot be written, and logs', async () => {
    const inner = memoryStorage();
    const storage: Storage = {
      ...inner,
      appendLine: () => Promise.reject(new Error('disk full')),
      deleteRoom: () => Promise.reject(new Error('disk full')),
    };
    const { runtime, clock, logs } = setup(counter, { storage });
    await runtime.start();
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    clock.advance(24 * HOUR + SWEEP);
    await settle();
    expect(logs.map((entry) => [entry.event, entry.room])).toEqual([
      ['end_match_failed', room.roomId],
      ['delete_room_failed', room.roomId],
    ]);
    expect(room.at(0).connection.closedWith).toBe('room_closed');
    const late = await join(runtime, { room: room.roomId });
    expect(late.connection.sent).toEqual([error('room_not_found')]);
    expect(clock.pending()).toBe(1);
  });

  describe('leaves a deleted room whose end line failed inert', () => {
    /**
     * A played room whose end lines cannot be written, with grace and turn timers, at the moment
     * its expiry is queued: the sweep has fired, its task has not run yet.
     */
    async function expiring() {
      const inner = memoryStorage();
      const saved: string[] = [];
      const storage: Storage = {
        ...inner,
        saveRoom: (record) => {
          saved.push(record.phase);
          return inner.saveRoom(record);
        },
        appendLine: (id, line, expected) =>
          line.t === 'end'
            ? Promise.reject(new Error('disk full'))
            : inner.appendLine(id, line, expected),
      };
      const settings = { storage, room: { reconnectGraceMs: 30_000, turnTimeoutMs: 100 * HOUR } };
      const { runtime, clock } = setup(counter, settings);
      await runtime.start();
      const room = await openRoom(runtime, 2);
      say(room.at(0).handler, { type: 'start' });
      await settle();
      const before = await journal(storage, room.roomId);
      clock.advance(24 * HOUR + SWEEP);
      saved.length = 0;
      return { runtime, clock, storage, room, saved, before };
    }

    /** Checks that nothing armed a timer, wrote a line or stored the room after its deletion. */
    async function expectInert(context: Awaited<ReturnType<typeof expiring>>) {
      const { clock, storage, room, saved, before } = context;
      expect(clock.pending()).toBe(1);
      clock.advance(200 * HOUR);
      await settle();
      expect(await journal(storage, room.roomId)).toEqual(before);
      expect(saved).toEqual([]);
      expect(await storage.listRooms()).toEqual([]);
    }

    it('after a hello queued behind the deletion', async () => {
      const context = await expiring();
      const late = connectFake(context.runtime);
      say(late.handler, { type: 'hello', room: context.room.roomId });
      await settle();
      expect(late.connection.closedWith).toBe('room_closed');
      await expectInert(context);
    });

    it('after an admin rollback queued behind the deletion', async () => {
      const context = await expiring();
      const rollback = context.runtime.rollback(context.room.roomId, 0);
      await expect(rollback).rejects.toThrow(/Unknown room/);
      await settle();
      await expectInert(context);
    });
  });

  it('closes a connection whose hello waits behind the deletion', async () => {
    const { runtime, clock } = setup(duel);
    await runtime.start();
    const room = await openRoom(runtime, 1);
    clock.advance(HOUR + SWEEP);
    const late = connectFake(runtime);
    say(late.handler, { type: 'hello', room: room.roomId });
    await settle();
    expect(late.connection.sent).toEqual([]);
    expect(late.connection.closedWith).toBe('room_closed');
  });

  it('forgets the creation requests older than a minute at each pass', async () => {
    const prune = vi.spyOn(Quotas.prototype, 'prune');
    try {
      const { runtime, clock } = setup(duel);
      await runtime.start();
      clock.advance(2 * SWEEP);
      expect(prune.mock.calls).toEqual([[START + SWEEP], [START + 2 * SWEEP]]);
    } finally {
      prune.mockRestore();
    }
  });
});

describe('Quotas', () => {
  it('prunes the requests older than its window, and the addresses left without any', () => {
    const quotas = new Quotas(60_000);
    quotas.request('a', 0);
    quotas.request('b', 30_000);
    expect(quotas.tracked()).toBe(2);
    quotas.prune(59_999);
    expect(quotas.tracked()).toBe(2);
    quotas.prune(60_000);
    expect(quotas.tracked()).toBe(1);
    expect(quotas.recent('b', 60_000)).toEqual([30_000]);
    quotas.prune(90_000);
    expect(quotas.tracked()).toBe(0);
  });

  it('takes back one request, and forgets an address left without any', () => {
    const quotas = new Quotas(60_000);
    quotas.request('a', 0);
    quotas.request('a', 10);
    quotas.forget('a', 0);
    quotas.forget('a', 99);
    expect(quotas.recent('a', 20)).toEqual([10]);
    quotas.forget('a', 10);
    expect(quotas.tracked()).toBe(0);
  });
});
