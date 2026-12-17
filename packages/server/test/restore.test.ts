import { defineGame } from '@boardwarden/core';
import type { Viewer } from '@boardwarden/core';
import { describe, expect, it } from 'vitest';
import { counter, type CounterState } from '../../core/test/fixtures/counter.js';
import {
  memoryStorage,
  type AutoReason,
  type EndOutcome,
  type JournalLine,
  type RoomConfig,
  type ServerMessage,
  type StopReason,
  type Storage,
} from '../src/index.js';
import {
  clear,
  error,
  join,
  journal,
  lastRoom,
  nth,
  openRoom,
  received,
  say,
  settle,
  setup,
  START,
} from './helpers.js';

const HOUR = 3_600_000;
const SWEEP = 600_000;
const ADD_1 = { type: 'add', n: 1 };
const ADD_2 = { type: 'add', n: 2 };
const PASS = { type: 'pass' };
const EVERY_ACTION = [ADD_1, ADD_2, PASS];

/** The `state` of a running `counter` match whose view is `view`, as `viewer` sees it. */
function counterState(
  version: number,
  viewer: Viewer,
  view: Partial<CounterState>,
  canUndo = false,
): ServerMessage {
  const full: CounterState = { total: 0, active: 0, seats: 2, winner: null, ...view };
  return {
    type: 'state',
    version,
    view: full,
    awaiting: [{ seat: full.active, kind: 'play' }],
    legal: viewer === full.active ? EVERY_ACTION : [],
    canUndo,
    result: { status: 'playing' },
  };
}

/** `counter` version 2.0.0: same rules, but its view adds 1000 to the total, to tell them apart. */
const counter2 = defineGame({
  ...counter,
  version: '2.0.0',
  viewFor: (state) => ({ ...state, total: state.total + 1000 }),
});

/** `counter` whose `defaultAction` passes: a match played only with it never ends. */
const lazy = defineGame({
  ...counter,
  name: 'lazy-counter',
  defaultAction: () => ({ type: 'pass' }),
});

/** A journal line of an action the server played for `seat`. */
function auto(seat: number, action: unknown, version: number, reason: AutoReason): JournalLine {
  return { t: 'action', seat, action, version, auto: reason };
}

/** The end of a match stopped for `reason`. */
const stopped = (reason: StopReason): EndOutcome => ({ status: 'stopped', reason });

/**
 * On a first runtime over `storage`, plays a two-seat `counter` match up to version 3 (seat 0
 * adds 1 and passes, seat 1 passes: total 1, seat 0 to play), then closes that runtime.
 */
async function before(storage: Storage, room: Partial<RoomConfig> = {}) {
  const first = setup(counter, { storage, room });
  const opened = await openRoom(first.runtime, 2);
  say(opened.at(0).handler, { type: 'start' });
  say(opened.at(0).handler, { type: 'action', version: 0, action: ADD_1 });
  say(opened.at(0).handler, { type: 'action', version: 1, action: PASS });
  say(opened.at(1).handler, { type: 'action', version: 2, action: PASS });
  await settle();
  await first.runtime.close();
  return { roomId: opened.roomId, tokens: opened.tokens, matchId: `${opened.roomId}-1` };
}

describe('start() restores an unfinished match', () => {
  it('brings it back to life: its seats take their seats back and play it to the end', async () => {
    const storage = memoryStorage();
    const { roomId, tokens } = await before(storage);
    const { runtime } = setup(counter, { storage });
    expect(await runtime.start()).toEqual({ restored: 1, stopped: [] });
    const host = await join(runtime, { room: roomId, token: nth(tokens, 0) });
    expect(host.connection.sent.map((message) => message.type)).toEqual([
      'welcome',
      'room',
      'state',
    ]);
    expect(received(host.connection, 'state')).toEqual([counterState(3, 0, { total: 1 })]);
    const guest = await join(runtime, { room: roomId, token: nth(tokens, 1) });
    expect(received(guest.connection, 'state')).toEqual([counterState(3, 1, { total: 1 })]);
    expect(lastRoom(host)).toMatchObject({ phase: 'playing', matchNo: 1 });
    for (let version = 3; version < 7; version++) {
      say(host.handler, { type: 'action', version, action: ADD_2 });
    }
    say(host.handler, { type: 'action', version: 7, action: ADD_1 });
    await settle();
    const ending = { status: 'over', ranking: [[0], [1]], reason: 'target' };
    expect((await journal(storage, roomId)).at(-1)).toEqual({
      t: 'end',
      version: 8,
      outcome: ending,
      endedAt: new Date(START).toISOString(),
    });
    expect(lastRoom(guest)).toMatchObject({ phase: 'over', ending });
  });

  it('restores a match before its first action', async () => {
    const storage = memoryStorage();
    const first = setup(counter, { storage });
    const opened = await openRoom(first.runtime, 2);
    say(opened.at(0).handler, { type: 'start' });
    await settle();
    await first.runtime.close();
    const { runtime } = setup(counter, { storage });
    expect(await runtime.start()).toEqual({ restored: 1, stopped: [] });
    const host = await join(runtime, { room: opened.roomId, token: nth(opened.tokens, 0) });
    expect(received(host.connection, 'state')).toEqual([counterState(0, 0, {})]);
  });

  it('keeps a provisional action: its author may undo it, the others see the committed state', async () => {
    const storage = memoryStorage();
    const first = setup(counter, { storage });
    const opened = await openRoom(first.runtime, 2);
    say(opened.at(0).handler, { type: 'start' });
    say(opened.at(0).handler, { type: 'action', version: 0, action: ADD_1 });
    await settle();
    await first.runtime.close();

    const { runtime } = setup(counter, { storage });
    expect(await runtime.start()).toEqual({ restored: 1, stopped: [] });
    const author = await join(runtime, { room: opened.roomId, token: nth(opened.tokens, 0) });
    const other = await join(runtime, { room: opened.roomId, token: nth(opened.tokens, 1) });
    expect(received(author.connection, 'state')).toEqual([counterState(1, 0, { total: 1 }, true)]);
    // Seat 1 was never shown the provisional action, nor the version it made.
    expect(received(other.connection, 'state')).toEqual([counterState(0, 1, {})]);
    clear([author, other]);
    say(author.handler, { type: 'undo', version: 1 });
    await settle();
    expect(author.connection.sent).toEqual([counterState(2, 0, {})]);
    expect(other.connection.sent).toEqual([]);
    for (let version = 2; version < 7; version++) {
      say(author.handler, { type: 'action', version, action: ADD_2 });
    }
    await settle();
    expect((await journal(storage, opened.roomId)).slice(0, 2)).toEqual([
      { t: 'action', seat: 0, action: ADD_1, version: 1 },
      { t: 'undo', seat: 0, version: 2 },
    ]);
    const ending = { status: 'over', ranking: [[0], [1]], reason: 'target' };
    expect((await journal(storage, opened.roomId)).at(-1)).toMatchObject({
      t: 'end',
      version: 7,
      outcome: ending,
    });
    expect(lastRoom(other)).toMatchObject({ phase: 'over', ending });
  });

  it('shows each viewer the version it was last shown, as if the server had not stopped', async () => {
    const storage = memoryStorage();
    const config = { spectators: 2 };
    const first = setup(counter, { storage, room: config });
    const opened = await openRoom(first.runtime, 2);
    say(opened.at(0).handler, { type: 'start' });
    say(opened.at(0).handler, { type: 'action', version: 0, action: ADD_1 });
    say(opened.at(0).handler, { type: 'action', version: 1, action: PASS });
    say(opened.at(1).handler, { type: 'action', version: 2, action: ADD_1 });
    await settle();
    await first.runtime.close();

    const { runtime } = setup(counter, { storage, room: config });
    await runtime.start();
    const watcher = await join(runtime, { room: opened.roomId, spectator: true });
    const author = await join(runtime, { room: opened.roomId, token: nth(opened.tokens, 1) });
    const other = await join(runtime, { room: opened.roomId, token: nth(opened.tokens, 0) });
    const late = await join(runtime, { room: opened.roomId, spectator: true });
    const committed = { total: 1, active: 1 };
    expect(received(watcher.connection, 'state')).toEqual([
      counterState(2, 'spectator', committed),
    ]);
    expect(received(late.connection, 'state')).toEqual([counterState(2, 'spectator', committed)]);
    expect(received(other.connection, 'state')).toEqual([counterState(2, 0, committed)]);
    expect(received(author.connection, 'state')).toEqual([
      counterState(3, 1, { total: 2, active: 1 }, true),
    ]);
    clear([watcher, late, author, other]);
    say(author.handler, { type: 'undo', version: 3 });
    await settle();
    expect(author.connection.sent).toEqual([counterState(4, 1, committed)]);
    for (const client of [watcher, late, other]) expect(client.connection.sent).toEqual([]);
  });

  it('replays undos and rollbacks, each viewer shown what it was shown before', async () => {
    const storage = memoryStorage();
    const config = { spectators: 1 };
    const first = setup(counter, { storage, room: config });
    const opened = await openRoom(first.runtime, 2);
    const watcher = await join(first.runtime, { room: opened.roomId, spectator: true });
    const [seat0, seat1] = [opened.at(0).handler, opened.at(1).handler];
    say(seat0, { type: 'start' });
    say(seat0, { type: 'action', version: 0, action: ADD_1 });
    say(seat0, { type: 'undo', version: 1 });
    say(seat0, { type: 'action', version: 2, action: ADD_2 });
    say(seat0, { type: 'action', version: 3, action: PASS });
    say(seat1, { type: 'action', version: 4, action: ADD_1 });
    await settle();
    await first.runtime.rollback(opened.roomId, 4);
    const shown = [...opened.clients, watcher].map((c) => received(c.connection, 'state').at(-1));
    // Seat 1 saw its provisional action go; the others saw nothing change after version 4.
    expect(shown.map((state) => state?.version)).toEqual([4, 6, 4]);
    await first.runtime.close();

    const { runtime } = setup(counter, { storage, room: config });
    expect(await runtime.start()).toEqual({ restored: 1, stopped: [] });
    const after = [
      await join(runtime, { room: opened.roomId, token: nth(opened.tokens, 0) }),
      await join(runtime, { room: opened.roomId, token: nth(opened.tokens, 1) }),
      await join(runtime, { room: opened.roomId, spectator: true }),
    ];
    expect(after.map((c) => received(c.connection, 'state'))).toEqual(
      shown.map((state) => [state]),
    );
  });

  it('replays the actions the server played like any other, and arms the turn timers from the restart', async () => {
    const storage = memoryStorage();
    const room = { turnTimeoutMs: 5_000 };
    const first = setup(lazy, { storage, room });
    const opened = await openRoom(first.runtime, 2);
    say(opened.at(0).handler, { type: 'start' });
    await settle();
    first.clock.advance(5_000);
    await settle();
    first.clock.advance(5_000);
    await settle();
    expect(await journal(storage, opened.roomId)).toEqual([
      auto(0, PASS, 1, 'timeout'),
      auto(1, PASS, 2, 'timeout'),
    ]);
    const seen = received(opened.at(0).connection, 'state').at(-1);
    await first.runtime.close();

    const { runtime, clock } = setup(lazy, { storage, room, at: START + HOUR });
    expect(await runtime.start()).toEqual({ restored: 1, stopped: [] });
    clock.advance(4_999);
    await settle();
    expect(await journal(storage, opened.roomId)).toHaveLength(2);
    const host = await join(runtime, { room: opened.roomId, token: nth(opened.tokens, 0) });
    expect(received(host.connection, 'state')).toEqual([seen]);
    clock.advance(1);
    await settle();
    expect((await journal(storage, opened.roomId)).at(-1)).toEqual(auto(0, PASS, 3, 'timeout'));
  });

  it('counts the idle time of a restored match from the restart', async () => {
    const storage = memoryStorage();
    const { roomId } = await before(storage);
    const { runtime, clock } = setup(counter, { storage, at: START + 30 * HOUR });
    await runtime.start();
    clock.advance(SWEEP);
    await settle();
    expect(await storage.listRooms()).toHaveLength(1);
    clock.advance(24 * HOUR);
    await settle();
    expect(await storage.listRooms()).toEqual([]);
    expect((await journal(storage, roomId)).at(-1)).toMatchObject({
      t: 'end',
      outcome: stopped('expired'),
    });
  });
});

describe('start() stops a match it cannot restore', () => {
  it('with game_version_unavailable when the runtime lacks the version that started it', async () => {
    const storage = memoryStorage();
    const { roomId, tokens } = await before(storage);
    const { runtime, logs } = setup(counter2, { storage });
    expect(await runtime.start()).toEqual({
      restored: 0,
      stopped: [{ room: roomId, reason: 'game_version_unavailable' }],
    });
    const ending = stopped('game_version_unavailable');
    expect((await journal(storage, roomId)).at(-1)).toEqual({
      t: 'end',
      version: 3,
      outcome: ending,
      endedAt: new Date(START).toISOString(),
    });
    expect(logs).toContainEqual(
      expect.objectContaining({ level: 'error', event: 'match_not_restored', room: roomId }),
    );
    expect((await storage.listRooms())[0]).toMatchObject({ phase: 'over', ending });
    const host = await join(runtime, { room: roomId, token: nth(tokens, 0) });
    expect(host.connection.sent.map((message) => message.type)).toEqual(['welcome', 'room']);
    expect(lastRoom(host)).toMatchObject({ phase: 'over', ending });
  });

  it('even when the room cannot be stored: it is over all the same, and over again at the next restart', async () => {
    const inner = memoryStorage();
    const { roomId, tokens } = await before(inner);
    const storage: Storage = { ...inner, saveRoom: () => Promise.reject(new Error('disk full')) };
    const { runtime, logs } = setup(counter2, { storage });
    expect(await runtime.start()).toEqual({
      restored: 0,
      stopped: [{ room: roomId, reason: 'game_version_unavailable' }],
    });
    expect(logs).toContainEqual(
      expect.objectContaining({ level: 'error', event: 'save_room_failed', room: roomId }),
    );
    expect(nth(await inner.listRooms(), 0).phase).toBe('playing');
    const ending = stopped('game_version_unavailable');
    const host = await join(runtime, { room: roomId, token: nth(tokens, 0) });
    expect(lastRoom(host)).toMatchObject({ phase: 'over', ending });
    await runtime.close();

    const next = setup(counter2, { storage: inner });
    expect(await next.runtime.start()).toEqual({ restored: 0, stopped: [] });
    expect(nth(await inner.listRooms(), 0)).toMatchObject({ phase: 'over', ending });
  });

  it('but plays on with that version when previousVersions has it, and a rematch with the current one', async () => {
    const storage = memoryStorage();
    const { roomId, tokens } = await before(storage);
    const { runtime } = setup(counter2, { storage, previousVersions: [counter] });
    expect(await runtime.start()).toEqual({ restored: 1, stopped: [] });
    const host = await join(runtime, { room: roomId, token: nth(tokens, 0) });
    const guest = await join(runtime, { room: roomId, token: nth(tokens, 1) });
    expect(received(host.connection, 'state')).toEqual([counterState(3, 0, { total: 1 })]);
    for (let version = 3; version < 7; version++) {
      say(host.handler, { type: 'action', version, action: ADD_2 });
    }
    say(host.handler, { type: 'action', version: 7, action: ADD_1 });
    await settle();
    expect(received(guest.connection, 'state').at(-1)).toMatchObject({
      version: 8,
      view: { total: 10, winner: 0 },
      result: { status: 'over' },
    });
    clear([host, guest]);
    say(host.handler, { type: 'rematch' });
    say(guest.handler, { type: 'rematch' });
    await settle();
    expect(received(host.connection, 'state')).toEqual([counterState(0, 0, { total: 1000 })]);
  });

  it('with journal_unreadable when its journal does not replay', async () => {
    const storage = memoryStorage();
    const { roomId, tokens, matchId } = await before(storage);
    // Seat 0 is to play: an action of seat 1 is illegal.
    await storage.appendLine(matchId, { t: 'action', seat: 1, action: PASS, version: 4 }, 3);
    const { runtime, logs } = setup(counter, { storage });
    expect(await runtime.start()).toEqual({
      restored: 0,
      stopped: [{ room: roomId, reason: 'journal_unreadable' }],
    });
    const ending = stopped('journal_unreadable');
    expect((await journal(storage, roomId)).at(-1)).toEqual({
      t: 'end',
      version: 4,
      outcome: ending,
      endedAt: new Date(START).toISOString(),
    });
    expect(logs).toContainEqual(
      expect.objectContaining({ level: 'error', event: 'match_not_restored', room: roomId }),
    );
    const host = await join(runtime, { room: roomId, token: nth(tokens, 0) });
    expect(received(host.connection, 'state')).toEqual([]);
    expect(lastRoom(host)).toMatchObject({ phase: 'over', ending });
  });

  it.each([
    ['returns null', () => Promise.resolve(null)],
    ['throws', () => Promise.reject(new Error('disk error'))],
  ])(
    'with journal_unreadable when reading its journal %s, and restores the others',
    async (_, read) => {
      const inner = memoryStorage();
      const broken = await before(inner);
      const sound = await before(inner);
      const storage: Storage = {
        ...inner,
        readMatch: (id) => (id === broken.matchId ? read() : inner.readMatch(id)),
      };
      const { runtime, logs } = setup(counter, { storage });
      expect(await runtime.start()).toEqual({
        restored: 1,
        stopped: [{ room: broken.roomId, reason: 'journal_unreadable' }],
      });
      const ending = stopped('journal_unreadable');
      // The end line was tried at version 0, but the journal is at version 3.
      expect(logs).toContainEqual(
        expect.objectContaining({ event: 'append_line_failed', room: broken.roomId }),
      );
      expect(await journal(inner, broken.roomId)).toHaveLength(3);
      expect((await inner.listRooms()).find((r) => r.id === broken.roomId)).toMatchObject({
        phase: 'over',
        ending,
      });
      const host = await join(runtime, { room: broken.roomId, token: nth(broken.tokens, 0) });
      expect(lastRoom(host)).toMatchObject({ phase: 'over', ending });
      const other = await join(runtime, { room: sound.roomId, token: nth(sound.tokens, 0) });
      expect(received(other.connection, 'state')).toEqual([counterState(3, 0, { total: 1 })]);
    },
  );

  it('with journal_unreadable when a playing room names no match', async () => {
    const storage = memoryStorage();
    const { roomId } = await before(storage);
    const record = nth(await storage.listRooms(), 0);
    await storage.saveRoom({ ...record, match: null });
    const { runtime } = setup(counter, { storage });
    expect(await runtime.start()).toEqual({
      restored: 0,
      stopped: [{ room: roomId, reason: 'journal_unreadable' }],
    });
    expect(nth(await storage.listRooms(), 0)).toMatchObject({
      phase: 'over',
      ending: stopped('journal_unreadable'),
    });
  });
});

describe('start() ends a match that had ended', () => {
  it('when its journal ends with an end line: the room is over with that ending, nothing replayed', async () => {
    const storage = memoryStorage();
    const { roomId, tokens, matchId } = await before(storage);
    const ending = stopped('admin');
    await storage.appendLine(
      matchId,
      { t: 'end', version: 3, outcome: ending, endedAt: new Date(START).toISOString() },
      3,
    );
    const lines = await journal(storage, roomId);
    // A runtime without the version that played it: a replay would stop the match.
    const { runtime } = setup(counter2, { storage });
    expect(await runtime.start()).toEqual({ restored: 0, stopped: [] });
    expect(await journal(storage, roomId)).toEqual(lines);
    expect(nth(await storage.listRooms(), 0)).toMatchObject({ phase: 'over', ending });
    const host = await join(runtime, { room: roomId, token: nth(tokens, 0) });
    expect(lastRoom(host)).toMatchObject({ phase: 'over', ending });
    expect(received(host.connection, 'state')).toEqual([]);
  });

  it.each([false, true])(
    'when it replays to its end without an end line: the end line is written (failing: %s)',
    async (failing) => {
      const inner = memoryStorage();
      const first = setup(counter, { storage: inner });
      const opened = await openRoom(first.runtime, 2);
      say(opened.at(0).handler, { type: 'start' });
      await settle();
      await first.runtime.close();
      const matchId = `${opened.roomId}-1`;
      // The winning action was written, then the server went down before the end line.
      for (let version = 0; version < 5; version++) {
        const line = { t: 'action', seat: 0, action: ADD_2, version: version + 1 } as const;
        await inner.appendLine(matchId, line, version);
      }
      const storage: Storage = {
        ...inner,
        appendLine: (id, line, expected) =>
          failing && line.t === 'end'
            ? Promise.reject(new Error('disk full'))
            : inner.appendLine(id, line, expected),
      };
      const { runtime, logs } = setup(counter, { storage });
      expect(await runtime.start()).toEqual({ restored: 0, stopped: [] });
      const ending = { status: 'over', ranking: [[0], [1]], reason: 'target' };
      expect((await journal(inner, opened.roomId)).at(-1)).toEqual(
        failing
          ? { t: 'action', seat: 0, action: ADD_2, version: 5 }
          : { t: 'end', version: 5, outcome: ending, endedAt: new Date(START).toISOString() },
      );
      expect(logs.some((entry) => entry.event === 'append_line_failed')).toBe(failing);
      expect(nth(await inner.listRooms(), 0)).toMatchObject({ phase: 'over', ending });
      const host = await join(runtime, { room: opened.roomId, token: nth(opened.tokens, 0) });
      expect(lastRoom(host)).toMatchObject({ phase: 'over', ending });
      expect(received(host.connection, 'state')).toEqual([
        expect.objectContaining({
          version: 5,
          view: { total: 10, active: 0, seats: 2, winner: 0 },
        }),
      ]);
    },
  );
});

describe('start() keeps the other rooms as they are', () => {
  it('in the lobby and over', async () => {
    const storage = memoryStorage();
    const first = setup(counter, { storage });
    const lobby = await openRoom(first.runtime, 2);
    const over = await openRoom(first.runtime, 2);
    say(over.at(0).handler, { type: 'start' });
    await settle();
    await first.runtime.stop(over.roomId);
    await first.runtime.close();
    const records = await storage.listRooms();

    const { runtime } = setup(counter, { storage });
    expect(await runtime.start()).toEqual({ restored: 0, stopped: [] });
    expect(await storage.listRooms()).toEqual(records);
    const seat = await join(runtime, { room: over.roomId, token: nth(over.tokens, 1) });
    expect(lastRoom(seat)).toMatchObject({ phase: 'over', ending: stopped('admin') });
    const host = await join(runtime, { room: lobby.roomId, token: nth(lobby.tokens, 0) });
    await join(runtime, { room: lobby.roomId, token: nth(lobby.tokens, 1) });
    expect(lastRoom(host)).toMatchObject({ phase: 'lobby', host: 0 });
    say(host.handler, { type: 'start' });
    await settle();
    expect(received(host.connection, 'state')).toEqual([counterState(0, 0, {})]);
  });

  it('counting them toward maxRooms, but toward no address', async () => {
    const storage = memoryStorage();
    await before(storage);
    const full = setup(counter, { storage, limits: { maxRooms: 1 } });
    await full.runtime.start();
    expect(await full.runtime.createRoom({ address: '10.0.0.1' })).toEqual({ refused: 'full' });
    await full.runtime.close();
    // `before` created its room from 10.0.0.1; addresses are not stored.
    const { runtime } = setup(counter, { storage, limits: { maxRooms: 2, maxRoomsPerAddress: 1 } });
    await runtime.start();
    expect(await runtime.createRoom({ address: '10.0.0.1' })).toHaveProperty('roomId');
  });
});

describe('a match start', () => {
  it('answers unavailable when the journal cannot be created nor read', async () => {
    const inner = memoryStorage();
    const storage: Storage = {
      ...inner,
      createMatch: () => Promise.reject(new Error('disk full')),
      readMatch: () => Promise.reject(new Error('disk full')),
    };
    const { runtime, logs } = setup(counter, { storage });
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    expect(room.at(0).connection.sent).toEqual([error('unavailable')]);
    expect(logs).toEqual([
      expect.objectContaining({ level: 'error', event: 'create_match_failed' }),
    ]);
  });

  it('takes the next number when a journal was left by a start whose room was not stored', async () => {
    const inner = memoryStorage();
    let failing = true;
    const storage: Storage = {
      ...inner,
      saveRoom: (record) =>
        failing && record.phase === 'playing'
          ? Promise.reject(new Error('disk full'))
          : inner.saveRoom(record),
    };
    const first = setup(counter, { storage });
    const opened = await openRoom(first.runtime, 2);
    say(opened.at(0).handler, { type: 'start' });
    await settle();
    expect(received(opened.at(0).connection, 'error')).toEqual([error('unavailable')]);
    expect(await inner.readMatch(`${opened.roomId}-1`)).not.toBeNull();
    await first.runtime.close();
    failing = false;

    const { runtime } = setup(counter, { storage });
    await runtime.start();
    const host = await join(runtime, { room: opened.roomId, token: nth(opened.tokens, 0) });
    await join(runtime, { room: opened.roomId, token: nth(opened.tokens, 1) });
    say(host.handler, { type: 'start' });
    await settle();
    expect(received(host.connection, 'error')).toEqual([]);
    expect(lastRoom(host)).toMatchObject({ phase: 'playing', matchNo: 2 });
    expect(nth(await inner.listRooms(), 0)).toMatchObject({
      phase: 'playing',
      match: `${opened.roomId}-2`,
      matchNo: 2,
    });
    say(host.handler, { type: 'action', version: 0, action: PASS });
    await settle();
    expect(await journal(inner, opened.roomId, 2)).toEqual([
      { t: 'action', seat: 0, action: PASS, version: 1 },
    ]);
  });
});
