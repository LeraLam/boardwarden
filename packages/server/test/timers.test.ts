import { defineGame } from '@boardwarden/core';
import { describe, expect, it } from 'vitest';
import { counter } from '../../core/test/fixtures/counter.js';
import {
  memoryStorage,
  type AutoReason,
  type JournalLine,
  type Runtime,
  type Storage,
} from '../src/index.js';
import { duel } from './fixtures/duel.js';
import { join, journal, nth, openRoom, received, say, settle, setup, START } from './helpers.js';

/** `counter` whose `defaultAction` passes: a match played only with it never ends. */
const lazy = defineGame({
  ...counter,
  name: 'lazy-counter',
  defaultAction: () => ({ type: 'pass' }),
});

const ADD_1 = { type: 'add', n: 1 };
const PASS = { type: 'pass' };

/** A journal line of an action the server played for `seat`. */
function auto(seat: number, action: unknown, version: number, reason: AutoReason): JournalLine {
  return { t: 'action', seat, action, version, auto: reason };
}

/** A journal line of an action a player sent. */
function played(seat: number, action: unknown, version: number): JournalLine {
  return { t: 'action', seat, action, version };
}

/** Opens a room of two seats and starts its match. */
async function started(runtime: Runtime) {
  const room = await openRoom(runtime, 2);
  say(room.at(0).handler, { type: 'start' });
  await settle();
  return room;
}

describe('the turn timeout', () => {
  it('plays the defaultAction of the awaited seat at turnTimeoutMs, not before', async () => {
    const { runtime, storage, clock } = setup(counter, { room: { turnTimeoutMs: 5_000 } });
    const room = await started(runtime);
    clock.advance(4_999);
    await settle();
    expect(await journal(storage, room.roomId)).toEqual([]);
    clock.advance(1);
    await settle();
    expect(await journal(storage, room.roomId)).toEqual([auto(0, ADD_1, 1, 'timeout')]);
    expect(received(room.at(0).connection, 'state').at(-1)).toMatchObject({
      version: 1,
      view: { total: 1 },
    });
  });

  it('is armed again when the awaited seat plays and stays awaited', async () => {
    const { runtime, storage, clock } = setup(counter, { room: { turnTimeoutMs: 5_000 } });
    const room = await started(runtime);
    clock.advance(3_000);
    say(room.at(0).handler, { type: 'action', version: 0, action: ADD_1 });
    await settle();
    clock.advance(4_999);
    await settle();
    expect(await journal(storage, room.roomId)).toEqual([played(0, ADD_1, 1)]);
    clock.advance(1);
    await settle();
    expect(await journal(storage, room.roomId)).toEqual([
      played(0, ADD_1, 1),
      auto(0, ADD_1, 2, 'timeout'),
    ]);
  });

  it('is armed again when the awaited seat undoes and stays awaited', async () => {
    const { runtime, storage, clock } = setup(counter, { room: { turnTimeoutMs: 5_000 } });
    const room = await started(runtime);
    clock.advance(1_000);
    say(room.at(0).handler, { type: 'action', version: 0, action: ADD_1 });
    await settle();
    clock.advance(1_000);
    say(room.at(0).handler, { type: 'undo', version: 1 });
    await settle();
    clock.advance(4_999);
    await settle();
    expect(await journal(storage, room.roomId)).toHaveLength(2);
    clock.advance(1);
    await settle();
    expect((await journal(storage, room.roomId)).at(-1)).toEqual(auto(0, ADD_1, 3, 'timeout'));
  });

  it('is kept for a seat still awaited while another plays, and removed for a seat no longer awaited', async () => {
    const { runtime, storage, clock } = setup(duel, { room: { turnTimeoutMs: 5_000 } });
    const room = await started(runtime);
    clock.advance(3_000);
    say(room.at(0).handler, { type: 'action', version: 0, action: { pick: 3 } });
    await settle();
    clock.advance(2_000);
    await settle();
    expect(await journal(storage, room.roomId)).toEqual([
      played(0, { pick: 3 }, 1),
      auto(1, { pick: 1 }, 2, 'timeout'),
      {
        t: 'end',
        version: 2,
        outcome: { status: 'over', ranking: [[0], [1]], reason: 'higher' },
        endedAt: new Date(START + 5_000).toISOString(),
      },
    ]);
  });

  it('lets an action queued before it expires win, and starts again after it', async () => {
    const { runtime, storage, clock } = setup(counter, { room: { turnTimeoutMs: 5_000 } });
    const room = await started(runtime);
    clock.advance(4_999);
    say(room.at(0).handler, { type: 'action', version: 0, action: ADD_1 });
    clock.advance(1);
    await settle();
    expect(await journal(storage, room.roomId)).toEqual([played(0, ADD_1, 1)]);
    clock.advance(4_999);
    await settle();
    expect(await journal(storage, room.roomId)).toHaveLength(1);
    clock.advance(1);
    await settle();
    expect((await journal(storage, room.roomId)).at(-1)).toEqual(auto(0, ADD_1, 2, 'timeout'));
  });

  it('logs a defaultAction the game cannot play, plays nothing, and tries again at the next timeout', async () => {
    const broken = defineGame({
      ...counter,
      name: 'broken-default',
      defaultAction: () => ({ type: 'add', n: 3 }) as unknown as { type: 'pass' },
    });
    const { runtime, storage, clock, logs } = setup(broken, { room: { turnTimeoutMs: 5_000 } });
    const room = await started(runtime);
    clock.advance(5_000);
    await settle();
    clock.advance(5_000);
    await settle();
    expect(await journal(storage, room.roomId)).toEqual([]);
    expect(logs.map((entry) => [entry.event, entry.room])).toEqual([
      ['game_failed', room.roomId],
      ['game_failed', room.roomId],
    ]);
  });

  it('logs a defaultAction that cannot be written, and tries again at the next timeout', async () => {
    const inner = memoryStorage();
    let down = false;
    const storage: Storage = {
      ...inner,
      appendLine: (id, line, expected) =>
        down ? Promise.reject(new Error('disk full')) : inner.appendLine(id, line, expected),
    };
    const { runtime, clock, logs } = setup(counter, {
      storage,
      room: { turnTimeoutMs: 5_000 },
    });
    const room = await started(runtime);
    down = true;
    clock.advance(5_000);
    await settle();
    expect(logs.map((entry) => entry.event)).toEqual(['append_line_failed']);
    down = false;
    clock.advance(5_000);
    await settle();
    expect(await journal(storage, room.roomId)).toEqual([auto(0, ADD_1, 1, 'timeout')]);
  });

  it('starts again for every awaited seat after an admin rollback, and goes with an admin stop', async () => {
    const { runtime, storage, clock } = setup(counter, { room: { turnTimeoutMs: 5_000 } });
    const room = await started(runtime);
    clock.advance(1_000);
    say(room.at(0).handler, { type: 'action', version: 0, action: ADD_1 });
    await settle();
    clock.advance(2_000);
    await runtime.rollback(room.roomId, 0);
    clock.advance(4_999);
    await settle();
    expect(await journal(storage, room.roomId)).toHaveLength(2);
    clock.advance(1);
    await settle();
    expect((await journal(storage, room.roomId)).at(-1)).toEqual(auto(0, ADD_1, 3, 'timeout'));
    await runtime.stop(room.roomId);
    expect(clock.pending()).toBe(0);
  });

  it('leaves no timer armed once the match is over', async () => {
    const { runtime, storage, clock } = setup(counter, { room: { turnTimeoutMs: 5_000 } });
    const room = await openRoom(runtime, 2);
    const before = clock.pending();
    say(room.at(0).handler, { type: 'start' });
    await settle();
    expect(clock.pending()).toBe(before + 1);
    for (let i = 0; i < 10; i++) {
      clock.advance(5_000);
      await settle();
    }
    const lines = await journal(storage, room.roomId);
    expect(lines.at(-1)).toMatchObject({ t: 'end', outcome: { status: 'over' } });
    expect(lines.slice(0, -1)).toEqual(
      Array.from({ length: 10 }, (_, i) => auto(0, ADD_1, i + 1, 'timeout')),
    );
    expect(clock.pending()).toBe(before);
  });
});

describe('absence', () => {
  it('plays the defaultAction of an awaited seat away for reconnectGraceMs, then each next one at once', async () => {
    const { runtime, storage, clock } = setup(lazy, { room: { reconnectGraceMs: 30_000 } });
    const room = await started(runtime);
    room.at(0).handler.closed();
    await settle();
    clock.advance(29_999);
    await settle();
    expect(await journal(storage, room.roomId)).toEqual([]);
    clock.advance(1);
    await settle();
    expect(await journal(storage, room.roomId)).toEqual([auto(0, PASS, 1, 'absent')]);
    say(room.at(1).handler, { type: 'action', version: 1, action: PASS });
    await settle();
    expect(await journal(storage, room.roomId)).toEqual([
      auto(0, PASS, 1, 'absent'),
      played(1, PASS, 2),
      auto(0, PASS, 3, 'absent'),
    ]);
  });

  it('plays nothing for a seat that comes back within reconnectGraceMs', async () => {
    const { runtime, storage, clock } = setup(lazy, { room: { reconnectGraceMs: 30_000 } });
    const room = await started(runtime);
    room.at(0).handler.closed();
    await settle();
    clock.advance(29_999);
    await join(runtime, { room: room.roomId, token: nth(room.tokens, 0) });
    clock.advance(60_000);
    await settle();
    expect(await journal(storage, room.roomId)).toEqual([]);
    expect(clock.pending()).toBe(0);
  });

  it('ends when the seat comes back, even after reconnectGraceMs', async () => {
    const { runtime, storage, clock } = setup(lazy, { room: { reconnectGraceMs: 30_000 } });
    const room = await started(runtime);
    room.at(1).handler.closed();
    await settle();
    clock.advance(30_000);
    await settle();
    const back = await join(runtime, { room: room.roomId, token: nth(room.tokens, 1) });
    say(room.at(0).handler, { type: 'action', version: 0, action: PASS });
    await settle();
    expect(await journal(storage, room.roomId)).toEqual([played(0, PASS, 1)]);
    expect(received(back.connection, 'state').at(-1)).toMatchObject({
      version: 1,
      awaiting: [{ seat: 1, kind: 'play' }],
    });
  });

  it('counts from the start of the match for a seat already away when it starts', async () => {
    const { runtime, storage, clock } = setup(lazy, { room: { reconnectGraceMs: 30_000 } });
    const room = await openRoom(runtime, 2);
    room.at(1).handler.closed();
    await settle();
    clock.advance(60_000);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    say(room.at(0).handler, { type: 'action', version: 0, action: PASS });
    await settle();
    clock.advance(29_999);
    await settle();
    expect(await journal(storage, room.roomId)).toEqual([played(0, PASS, 1)]);
    clock.advance(1);
    await settle();
    expect(await journal(storage, room.roomId)).toEqual([
      played(0, PASS, 1),
      auto(1, PASS, 2, 'absent'),
    ]);
  });
});

describe('the guard against endless defaultActions', () => {
  it('stops the match default_loop after maxAutoActions automatic lines in a row', async () => {
    const { runtime, storage, clock } = setup(lazy, { room: { reconnectGraceMs: 30_000 } });
    const room = await started(runtime);
    room.at(0).handler.closed();
    room.at(1).handler.closed();
    await settle();
    clock.advance(30_000);
    await settle();
    const lines = await journal(storage, room.roomId);
    expect(lines).toHaveLength(1001);
    expect(lines.slice(0, -1)).toEqual(
      Array.from({ length: 1000 }, (_, i) => auto(i % 2, PASS, i + 1, 'absent')),
    );
    expect(lines.at(-1)).toEqual({
      t: 'end',
      version: 1000,
      outcome: { status: 'stopped', reason: 'default_loop' },
      endedAt: new Date(START + 30_000).toISOString(),
    });
    expect((await storage.listRooms())[0]).toMatchObject({
      phase: 'over',
      ending: { status: 'stopped', reason: 'default_loop' },
    });
    expect(clock.pending()).toBe(0);
  });

  it('counts again from zero after an action of a player', async () => {
    const { runtime, storage, clock } = setup(lazy, {
      room: { reconnectGraceMs: 30_000 },
      limits: { maxAutoActions: 2 },
    });
    const room = await started(runtime);
    room.at(0).handler.closed();
    await settle();
    clock.advance(30_000);
    await settle();
    for (const version of [1, 3, 5]) {
      say(room.at(1).handler, { type: 'action', version, action: PASS });
      await settle();
    }
    const lines = await journal(storage, room.roomId);
    expect(lines).toHaveLength(7);
    expect(lines.filter((line) => line.t === 'end')).toEqual([]);
  });
});
