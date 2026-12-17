import { BoardwardenError, defineGame } from '@boardwarden/core';
import type { Outcome, Viewer } from '@boardwarden/core';
import { describe, expect, it } from 'vitest';
import { counter, type CounterState } from '../../core/test/fixtures/counter.js';
import {
  memoryStorage,
  StaleAppendError,
  type Connection,
  type JournalLine,
  type Runtime,
  type ServerMessage,
  type Storage,
} from '../src/index.js';
import { fakeConnection } from '../src/testing/index.js';
import { duel } from './fixtures/duel.js';
import {
  clear,
  error,
  join,
  lastRoom,
  openRoom,
  received,
  say,
  settle,
  setup,
  START,
  type Client,
} from './helpers.js';

const EVERY_ACTION = [{ type: 'add', n: 1 }, { type: 'add', n: 2 }, { type: 'pass' }];

/** The `state` of a `counter` match whose view (the state itself) is `view`, as `viewer` sees it. */
function counterState(
  version: number,
  viewer: Viewer,
  view: Partial<CounterState>,
  canUndo = false,
): ServerMessage {
  const full: CounterState = { total: 0, active: 0, seats: 2, winner: null, ...view };
  const result: Outcome =
    full.winner === null
      ? { status: 'playing' }
      : { status: 'over', ranking: [[full.winner], [1 - full.winner]], reason: 'target' };
  return {
    type: 'state',
    version,
    view: full,
    awaiting: full.winner === null ? [{ seat: full.active, kind: 'play' }] : [],
    legal: full.winner === null && viewer === full.active ? EVERY_ACTION : [],
    canUndo,
    result,
  };
}

/** Starts a `counter` match with two seats, and clears what they received. */
async function playing(runtime: Runtime, spectators = 0) {
  const room = await openRoom(runtime, 2);
  const watchers: Client[] = [];
  for (let i = 0; i < spectators; i++) {
    watchers.push(await join(runtime, { room: room.roomId, spectator: true }));
  }
  say(room.at(0).handler, { type: 'start' });
  await settle();
  clear([...room.clients, ...watchers]);
  return { ...room, watchers };
}

/** A fake connection whose sends are also written to `events`, as `<name> <type> <version>`. */
function connectSpy(runtime: Runtime, events: string[], name: string) {
  const connection = fakeConnection();
  const spied: Connection = {
    address: connection.address,
    close: (reason) => {
      connection.close(reason);
    },
    send: (message) => {
      events.push(
        `${name} ${message.type}${message.type === 'state' ? ` ${String(message.version)}` : ''}`,
      );
      connection.send(message);
    },
  };
  return { connection, handler: runtime.connect(spied) };
}

/** The lines of the journal of the first match of `roomId`. */
async function lines(storage: Storage, roomId: string): Promise<JournalLine[]> {
  return (await storage.readMatch(`${roomId}-1`))?.lines ?? [];
}

describe('an action', () => {
  it('is written to the journal before anyone receives the new state', async () => {
    const events: string[] = [];
    const inner = memoryStorage();
    let release = (): void => undefined;
    let held = false;
    const storage: Storage = {
      ...inner,
      appendLine: async (id, line, expected) => {
        events.push(`appendLine ${line.t} ${String(line.version)}`);
        if (held) await new Promise<void>((resolve) => (release = resolve));
        await inner.appendLine(id, line, expected);
      },
    };
    const { runtime } = setup(counter, { storage });
    const result = await runtime.createRoom({ address: '10.0.0.1' });
    if ('refused' in result) throw new Error(result.refused);
    const host = connectSpy(runtime, events, 'host');
    say(host.handler, { type: 'hello', room: result.roomId, token: result.token });
    const guest = connectSpy(runtime, events, 'guest');
    say(guest.handler, { type: 'hello', room: result.roomId });
    await settle();
    say(host.handler, { type: 'start' });
    await settle();
    events.length = 0;
    held = true;
    say(host.handler, { type: 'action', version: 0, action: { type: 'pass' } });
    await settle();
    expect(events).toEqual(['appendLine action 1']);
    release();
    await settle();
    expect(events).toEqual(['appendLine action 1', 'host state 1', 'guest state 1']);
    expect(await lines(storage, result.roomId)).toEqual([
      { t: 'action', seat: 0, action: { type: 'pass' }, version: 1 },
    ]);
    expect(host.connection.sent.at(-1)).toEqual(counterState(1, 0, { active: 1 }));
    expect(guest.connection.sent.at(-1)).toEqual(counterState(1, 1, { active: 1 }));
  });

  it('on an old version gets stale_version and the current state again', async () => {
    const { runtime, storage } = setup(counter);
    const room = await playing(runtime);
    say(room.at(0).handler, { type: 'action', version: 3, action: { type: 'pass' } });
    await settle();
    expect(room.at(0).connection.sent).toEqual([error('stale_version'), counterState(0, 0, {})]);
    expect(room.at(1).connection.sent).toEqual([]);
    expect(await lines(storage, room.roomId)).toEqual([]);
  });

  it('that is not legal gets illegal_action', async () => {
    const { runtime, storage } = setup(counter);
    const room = await playing(runtime);
    say(room.at(0).handler, { type: 'action', version: 0, action: { type: 'add', n: 3 } });
    await settle();
    expect(room.at(0).connection.sent).toEqual([error('illegal_action')]);
    expect(room.at(1).connection.sent).toEqual([]);
    expect(await lines(storage, room.roomId)).toEqual([]);
  });

  it('from a seat that is not awaited gets not_awaited', async () => {
    const { runtime, storage } = setup(counter);
    const room = await playing(runtime);
    say(room.at(1).handler, { type: 'action', version: 0, action: { type: 'pass' } });
    await settle();
    expect(room.at(1).connection.sent).toEqual([error('not_awaited')]);
    expect(room.at(0).connection.sent).toEqual([]);
    expect(await lines(storage, room.roomId)).toEqual([]);
  });

  it('from a spectator gets not_awaited, and its undo nothing_to_undo', async () => {
    const { runtime } = setup(counter, { room: { spectators: 1 } });
    const room = await playing(runtime, 1);
    const [watcher] = room.watchers;
    if (watcher === undefined) throw new Error('no spectator');
    say(watcher.handler, { type: 'action', version: 0, action: { type: 'pass' } });
    say(watcher.handler, { type: 'undo', version: 0 });
    await settle();
    expect(watcher.connection.sent).toEqual([error('not_awaited'), error('nothing_to_undo')]);
  });

  it('is accepted with its keys in another order, and the legal action is written', async () => {
    const { runtime, storage } = setup(counter);
    const room = await playing(runtime);
    room.at(0).handler.message('{"type":"action","version":0,"action":{"n":2,"type":"add"}}');
    await settle();
    expect(room.at(0).connection.sent).toEqual([counterState(1, 0, { total: 2 }, true)]);
    const [line] = await lines(storage, room.roomId);
    expect(line).toEqual({ t: 'action', seat: 0, action: { type: 'add', n: 2 }, version: 1 });
    expect(Object.keys((line as { action: object }).action)).toEqual(['type', 'n']);
  });

  it('that wins ends the match: end line, room over with the ending, then game_over', async () => {
    const { runtime, storage, clock } = setup(counter);
    const room = await playing(runtime);
    clock.advance(7_000);
    for (let version = 0; version < 5; version++) {
      say(room.at(0).handler, { type: 'action', version, action: { type: 'add', n: 2 } });
    }
    await settle();
    const ending = { status: 'over', ranking: [[0], [1]], reason: 'target' };
    expect((await lines(storage, room.roomId)).at(-1)).toEqual({
      t: 'end',
      version: 5,
      outcome: ending,
      endedAt: new Date(START + 7_000).toISOString(),
    });
    for (const seat of [0, 1]) {
      expect(lastRoom(room.at(seat))).toMatchObject({ phase: 'over', ending });
      expect(received(room.at(seat).connection, 'state').at(-1)).toEqual(
        counterState(5, seat, { total: 10, winner: 0 }),
      );
    }
    expect(room.at(1).connection.sent.map((m) => m.type)).toEqual(['room', 'state']);
    expect((await storage.listRooms())[0]).toMatchObject({ phase: 'over', ending });
    clear(room.clients);
    say(room.at(0).handler, { type: 'action', version: 5, action: { type: 'pass' } });
    say(room.at(1).handler, { type: 'undo', version: 5 });
    await settle();
    expect(room.at(0).connection.sent).toEqual([error('game_over')]);
    expect(room.at(1).connection.sent).toEqual([error('game_over')]);
  });

  it('that wins still ends the match when the end cannot be stored, and logs', async () => {
    const inner = memoryStorage();
    let broken = false;
    const storage: Storage = {
      ...inner,
      appendLine: (id, line, expected) =>
        broken && line.t === 'end'
          ? Promise.reject(new Error('disk full'))
          : inner.appendLine(id, line, expected),
      saveRoom: (record) =>
        broken ? Promise.reject(new Error('disk full')) : inner.saveRoom(record),
    };
    const { runtime, logs } = setup(counter, { storage });
    const room = await playing(runtime);
    broken = true;
    for (let version = 0; version < 5; version++) {
      say(room.at(0).handler, { type: 'action', version, action: { type: 'add', n: 2 } });
    }
    await settle();
    expect(lastRoom(room.at(1))).toMatchObject({ phase: 'over' });
    expect(logs).toEqual([
      expect.objectContaining({ level: 'error', event: 'append_line_failed' }),
      expect.objectContaining({ level: 'error', event: 'save_room_failed' }),
    ]);
    say(room.at(0).handler, { type: 'action', version: 5, action: { type: 'pass' } });
    await settle();
    expect(room.at(0).connection.sent.at(-1)).toEqual(error('game_over'));
  });
});

describe('a failure while playing (Review Focus 2)', () => {
  it.each([
    ['an error', new Error('disk full at /var/secret/path')],
    ['a StaleAppendError', new StaleAppendError('secret-match', 0, 1)],
  ])(
    'when appendLine rejects with %s: unavailable to the author only, nothing changes',
    async (_, failure) => {
      const inner = memoryStorage();
      let failures = 1;
      const storage: Storage = {
        ...inner,
        appendLine: (id, line, expected) =>
          failures-- > 0 ? Promise.reject(failure) : inner.appendLine(id, line, expected),
      };
      const { runtime, logs } = setup(counter, { storage });
      const room = await playing(runtime);
      say(room.at(0).handler, { type: 'action', version: 0, action: { type: 'pass' } });
      await settle();
      expect(room.at(0).connection.sent).toEqual([error('unavailable')]);
      expect(room.at(1).connection.sent).toEqual([]);
      expect(logs).toEqual([
        expect.objectContaining({ level: 'error', event: 'append_line_failed', error: failure }),
      ]);
      expect(await lines(storage, room.roomId)).toEqual([]);
      say(room.at(0).handler, { type: 'action', version: 0, action: { type: 'pass' } });
      await settle();
      expect(room.at(0).connection.sent.at(-1)).toEqual(counterState(1, 0, { active: 1 }));
      expect(room.at(1).connection.sent).toEqual([counterState(1, 1, { active: 1 })]);
      expect(JSON.stringify(room.clients.map((c) => c.connection.sent))).not.toMatch(/secret/);
    },
  );

  it.each([
    ['an error', new Error('secret game detail')],
    [
      'a core error the client must not see',
      new BoardwardenError('invalid_game', 'secret', 'hint'),
    ],
  ])(
    'when the game throws %s: unavailable to the author only, nothing changes, no text leaks',
    async (_, failure) => {
      let failures = 1;
      const brittle = defineGame({
        ...counter,
        name: 'brittle-counter',
        apply: (state, seat, action) => {
          if (failures-- > 0) throw failure;
          return counter.apply(state, seat, action);
        },
      });
      const { runtime, storage, logs } = setup(brittle);
      const room = await playing(runtime);
      say(room.at(0).handler, { type: 'action', version: 0, action: { type: 'pass' } });
      await settle();
      expect(room.at(0).connection.sent).toEqual([error('unavailable')]);
      expect(room.at(1).connection.sent).toEqual([]);
      expect(logs).toEqual([
        expect.objectContaining({ level: 'error', event: 'game_failed', error: failure }),
      ]);
      expect(await lines(storage, room.roomId)).toEqual([]);
      say(room.at(0).handler, { type: 'action', version: 0, action: { type: 'pass' } });
      await settle();
      expect(await lines(storage, room.roomId)).toEqual([
        { t: 'action', seat: 0, action: { type: 'pass' }, version: 1 },
      ]);
      expect(room.at(1).connection.sent).toEqual([counterState(1, 1, { active: 1 })]);
      expect(JSON.stringify(room.clients.map((c) => c.connection.sent))).not.toMatch(/secret/);
    },
  );
});

describe('two seats awaited together (Review Focus 4)', () => {
  it('apply the first action on a version, refuse the second as stale, then accept its replay', async () => {
    const { runtime, storage } = setup(duel);
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    clear(room.clients);
    say(room.at(0).handler, { type: 'action', version: 0, action: { pick: 2 } });
    say(room.at(1).handler, { type: 'action', version: 0, action: { pick: 3 } });
    await settle();
    const afterFirst = (seat: number): ServerMessage => ({
      type: 'state',
      version: 1,
      view: 'hidden',
      awaiting: [{ seat: 1, kind: 'pick' }],
      legal: seat === 1 ? [{ pick: 1 }, { pick: 2 }, { pick: 3 }] : [],
      canUndo: false,
      result: { status: 'playing' },
    });
    expect(room.at(0).connection.sent).toEqual([afterFirst(0)]);
    expect(room.at(1).connection.sent).toEqual([
      afterFirst(1),
      error('stale_version'),
      afterFirst(1),
    ]);
    expect(await lines(storage, room.roomId)).toEqual([
      { t: 'action', seat: 0, action: { pick: 2 }, version: 1 },
    ]);
    say(room.at(1).handler, { type: 'action', version: 1, action: { pick: 3 } });
    await settle();
    expect(received(room.at(1).connection, 'state').at(-1)).toMatchObject({
      version: 2,
      view: { picks: [2, 3] },
      result: { status: 'over', ranking: [[1], [0]] },
    });
    expect((await lines(storage, room.roomId)).map((line) => line.t)).toEqual([
      'action',
      'action',
      'end',
    ]);
  });
});
