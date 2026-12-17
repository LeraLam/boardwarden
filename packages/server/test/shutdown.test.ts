import { describe, expect, it } from 'vitest';
import { counter } from '../../core/test/fixtures/counter.js';
import {
  memoryStorage,
  StaleAppendError,
  type ClientMessage,
  type Connection,
  type Storage,
} from '../src/index.js';
import { connectFake } from '../src/testing/index.js';
import {
  clear,
  error,
  join,
  journal,
  nth,
  openRoom,
  received,
  say,
  settle,
  setup,
  type Client,
} from './helpers.js';

const ADD_1 = { type: 'add', n: 1 };
const ADD_2 = { type: 'add', n: 2 };
const PASS = { type: 'pass' };
const DAY = 86_400_000;

/** A storage whose `appendLine` and `saveRoom` wait, once `hold()` is called, until `release()`. */
function held(storage: Storage) {
  let gate: Promise<void> | null = null;
  let open = (): void => undefined;
  return {
    storage: {
      ...storage,
      appendLine: async (...args: Parameters<Storage['appendLine']>) => {
        if (gate !== null) await gate;
        return storage.appendLine(...args);
      },
      saveRoom: async (record) => {
        if (gate !== null) await gate;
        return storage.saveRoom(record);
      },
    } satisfies Storage,
    hold(): void {
      gate = new Promise((resolve) => {
        open = resolve;
      });
    },
    release(): void {
      gate = null;
      open();
    },
  };
}

/**
 * Records, in `events`, what each client receives and when it is closed, as `seat:type` and
 * `seat:close:reason`; a message sent once the connection is closed is dropped, as `ws` does.
 */
function track(clients: readonly Client[], events: string[]): void {
  clients.forEach((client, seat) => {
    const connection: Connection = client.connection;
    const send = connection.send.bind(connection);
    const close = connection.close.bind(connection);
    let open = true;
    connection.send = (message) => {
      if (open) events.push(`${String(seat)}:${message.type}`);
      send(message);
    };
    connection.close = (reason) => {
      if (open) events.push(`${String(seat)}:close:${reason}`);
      open = false;
      close(reason);
    };
  });
}

/** A two-seat `counter` match, started, on a runtime whose storage can hold the writes. */
async function playing(settings: Parameters<typeof setup>[1] = {}) {
  const base = settings.storage ?? memoryStorage();
  const gate = held(base);
  const runtime = setup(counter, { ...settings, storage: gate.storage });
  await runtime.runtime.start();
  const room = await openRoom(runtime.runtime, 2);
  say(room.at(0).handler, { type: 'start' });
  await settle();
  clear(room.clients);
  return { ...runtime, base, gate, room };
}

describe('close()', () => {
  it('lets the move being written finish, refuses the others, then closes, and the next runtime goes on', async () => {
    const { runtime, base, gate, room } = await playing();
    const events: string[] = [];
    track(room.clients, events);
    gate.hold();
    say(room.at(0).handler, { type: 'action', version: 0, action: PASS });
    await settle();
    const closing = runtime.close().then(() => {
      events.push('resolved');
    });
    say(room.at(1).handler, { type: 'action', version: 0, action: ADD_1 });
    await settle();
    expect(events).toEqual(['1:error']);
    expect(room.at(1).connection.sent).toEqual([error('stopping')]);
    gate.release();
    await closing;
    expect(events).toEqual([
      '1:error',
      '0:state',
      '1:state',
      '0:close:server_stopping',
      '1:close:server_stopping',
      'resolved',
    ]);
    expect(received(room.at(0).connection, 'state')).toMatchObject([{ version: 1 }]);

    const next = setup(counter, { storage: base });
    expect(await next.runtime.start()).toEqual({ restored: 1, stopped: [] });
    const back = await join(next.runtime, { room: room.roomId, token: nth(room.tokens, 1) });
    expect(received(back.connection, 'state')).toMatchObject([{ version: 1 }]);
    say(back.handler, { type: 'action', version: 1, action: ADD_1 });
    await settle();
    expect(received(back.connection, 'error')).toEqual([]);
    expect(received(back.connection, 'state').at(-1)).toMatchObject({
      version: 2,
      view: { total: 1, active: 1 },
    });
    expect(await journal(base, room.roomId)).toEqual([
      { t: 'action', seat: 0, action: PASS, version: 1 },
      { t: 'action', seat: 1, action: ADD_1, version: 2 },
    ]);
  });

  it('refuses with stopping a message received before it but still waiting in the queue', async () => {
    const { runtime, gate, room, base } = await playing();
    gate.hold();
    say(room.at(0).handler, { type: 'action', version: 0, action: ADD_1 });
    say(room.at(0).handler, { type: 'action', version: 1, action: ADD_1 });
    await settle();
    const closing = runtime.close();
    gate.release();
    await closing;
    expect(received(room.at(0).connection, 'error')).toEqual([error('stopping')]);
    expect(await journal(base, room.roomId)).toEqual([
      { t: 'action', seat: 0, action: ADD_1, version: 1 },
    ]);
  });

  it('refuses every message that would change a room, the hello, the new connections and createRoom', async () => {
    const { runtime, gate, room, clock } = await playing({ room: { spectators: 1 } });
    const idle = connectFake(runtime);
    const queued = connectFake(runtime);
    gate.hold();
    say(room.at(0).handler, { type: 'action', version: 0, action: ADD_1 });
    // A hello and an admin call waiting behind the write when the shutdown begins.
    say(queued.handler, { type: 'hello', room: room.roomId, spectator: true });
    const stopped = runtime.stop(room.roomId);
    await settle();
    const closing = runtime.close();
    // The timer of `stopTimeoutMs` only: the hello timer of `idle` is gone too.
    expect(clock.pending()).toBe(1);

    const messages: ClientMessage[] = [
      { type: 'options', options: {} },
      { type: 'accept', n: 1 },
      { type: 'start' },
      { type: 'rematch' },
      { type: 'leave' },
      { type: 'undo', version: 0 },
      { type: 'action', version: 0, action: PASS },
    ];
    for (const message of messages) say(room.at(1).handler, message);
    say(idle.handler, { type: 'hello', room: room.roomId });
    const late = connectFake(runtime);
    expect(await runtime.createRoom({ address: '10.0.0.9' })).toEqual({ refused: 'stopping' });
    await expect(runtime.rollback(room.roomId, 0)).rejects.toThrow('The runtime is stopping.');
    await settle();
    expect(room.at(1).connection.sent).toEqual(messages.map(() => error('stopping')));
    expect(room.at(1).connection.closedWith).toBeNull();
    expect(idle.connection.sent).toEqual([error('stopping')]);
    expect(idle.connection.closedWith).toBe('server_stopping');
    expect(late.connection.sent).toEqual([]);
    expect(late.connection.closedWith).toBe('server_stopping');
    say(late.handler, { type: 'hello', room: room.roomId });
    late.handler.closed();
    expect(late.connection.sent).toEqual([]);
    expect(clock.pending()).toBe(1);

    gate.release();
    await closing;
    await expect(stopped).rejects.toThrow('The runtime is stopping.');
    expect(queued.connection.sent).toEqual([error('stopping')]);
    expect(queued.connection.closedWith).toBe('server_stopping');
  });

  it('still serves a history request, before and after it began, before closing the connections', async () => {
    const inner = memoryStorage();
    // A journal read that takes a macrotask, as a read from disk does.
    const slow: Storage = {
      ...inner,
      readMatch: async (id) => {
        await settle();
        return inner.readMatch(id);
      },
    };
    const { runtime, gate, room } = await playing({ storage: slow });
    const events: string[] = [];
    track(room.clients, events);
    gate.hold();
    say(room.at(0).handler, { type: 'action', version: 0, action: PASS });
    // Waits in the queue behind the write when the shutdown begins.
    say(room.at(0).handler, { type: 'history', from: 0 });
    await settle();
    const closing = runtime.close();
    say(room.at(1).handler, { type: 'history', from: 0 });
    say(room.at(1).handler, { type: 'action', version: 0, action: ADD_1 });
    await settle();
    gate.release();
    await closing;
    expect(events).toEqual([
      '1:error',
      '0:state',
      '1:state',
      '0:history',
      '1:history',
      '0:close:server_stopping',
      '1:close:server_stopping',
    ]);
    const entry = { version: 1, view: { total: 0, active: 1, seats: 2, winner: null } };
    expect(received(room.at(0).connection, 'history')).toEqual([
      { type: 'history', entries: [entry], next: null },
    ]);
    expect(received(room.at(1).connection, 'history')).toEqual([
      { type: 'history', entries: [entry], next: null },
    ]);
    expect(received(room.at(1).connection, 'error')).toEqual([error('stopping')]);
  });

  it('removes every timer at once, arms none while stopping, and plays no automatic action', async () => {
    const { runtime, gate, room, clock, base } = await playing({
      room: { turnTimeoutMs: 5_000, reconnectGraceMs: 1_000 },
    });
    room.at(1).handler.closed();
    await settle();
    gate.hold();
    say(room.at(0).handler, { type: 'action', version: 0, action: ADD_1 });
    await settle();
    const closing = runtime.close();
    expect(clock.pending()).toBe(1);
    clock.advance(5_000);
    await settle();
    gate.release();
    await closing;
    expect(clock.pending()).toBe(0);
    clock.advance(DAY);
    await settle();
    expect(await journal(base, room.roomId)).toEqual([
      { t: 'action', seat: 0, action: ADD_1, version: 1 },
    ]);
  });

  it('leaves the sweep of a room due to expire to the next runtime', async () => {
    const { runtime, gate, room, clock, base } = await playing({
      room: { turnTimeoutMs: 1_000 },
      limits: { idleTtlMs: 500, sweepIntervalMs: 1_500 },
    });
    // The turn timeout plays seat 0's defaultAction, whose write is held; then the sweep finds
    // the room idle, and its task waits behind the write.
    gate.hold();
    clock.advance(1_500);
    await settle();
    const closing = runtime.close();
    gate.release();
    await closing;
    expect(await base.listRooms()).toHaveLength(1);
    expect(await journal(base, room.roomId)).toEqual([
      { t: 'action', seat: 0, action: ADD_1, version: 1, auto: 'timeout' },
    ]);
    expect(room.clients.map((client) => client.connection.closedWith)).toEqual([
      'server_stopping',
      'server_stopping',
    ]);
  });

  it('closes the connections anyway after stopTimeoutMs, and the late line is refused by its version', async () => {
    const { runtime, gate, room, clock, logs, base } = await playing({
      limits: { stopTimeoutMs: 2_000 },
    });
    gate.hold();
    say(room.at(0).handler, { type: 'action', version: 0, action: ADD_1 });
    await settle();
    let resolved = false;
    const closing = runtime.close().then(() => {
      resolved = true;
    });
    clock.advance(1_999);
    await settle();
    expect(resolved).toBe(false);
    expect(room.at(0).connection.closedWith).toBeNull();
    clock.advance(1);
    await closing;
    expect(room.clients.map((client) => client.connection.closedWith)).toEqual([
      'server_stopping',
      'server_stopping',
    ]);
    expect(logs).toContainEqual({ level: 'error', event: 'stop_timeout' });
    expect(clock.pending()).toBe(0);

    // The next runtime takes over at version 0, then the late write of the first one arrives.
    const next = setup(counter, { storage: base });
    await next.runtime.start();
    const back = await join(next.runtime, { room: room.roomId, token: nth(room.tokens, 0) });
    say(back.handler, { type: 'action', version: 0, action: ADD_2 });
    await settle();
    gate.release();
    await settle();
    expect(logs).toContainEqual({
      level: 'error',
      event: 'append_line_failed',
      room: room.roomId,
      error: expect.any(StaleAppendError) as unknown,
    });
    expect(await journal(base, room.roomId)).toEqual([
      { t: 'action', seat: 0, action: ADD_2, version: 1 },
    ]);
  });

  it('closes the connections after stopTimeoutMs and settles, even when log throws', async () => {
    const { runtime, gate, room, clock } = await playing({
      limits: { stopTimeoutMs: 1_000 },
      log: () => {
        throw new Error('the logger failed');
      },
    });
    gate.hold();
    say(room.at(0).handler, { type: 'action', version: 0, action: ADD_1 });
    await settle();
    const closing = runtime.close();
    clock.advance(1_000);
    await expect(closing).resolves.toBeUndefined();
    expect(room.clients.map((client) => client.connection.closedWith)).toEqual([
      'server_stopping',
      'server_stopping',
    ]);
    gate.release();
    await settle();
  });

  it('arms no timer for a change that ends after stopTimeoutMs', async () => {
    const { runtime, gate, room, clock } = await playing({
      room: { turnTimeoutMs: 5_000, reconnectGraceMs: 1_000 },
      limits: { stopTimeoutMs: 1_000 },
    });
    gate.hold();
    // Its room is saved, then its connection belongs to no room: it would wait for a hello.
    say(room.at(1).handler, { type: 'leave' });
    await settle();
    const closing = runtime.close();
    clock.advance(1_000);
    await closing;
    gate.release();
    await settle();
    expect(received(room.at(1).connection, 'room').at(-1)?.room.seats[1]).toEqual({
      connected: false,
      left: true,
    });
    expect(clock.pending()).toBe(0);
  });

  it('waits for a room creation in progress: the room is stored and its creator answered first', async () => {
    const gate = held(memoryStorage());
    const { runtime } = setup(counter, { storage: gate.storage });
    const events: string[] = [];
    gate.hold();
    const creating = runtime.createRoom({ address: '10.0.0.1' }).then((result) => {
      events.push('created');
      return result;
    });
    await settle();
    const closing = runtime.close().then(() => {
      events.push('closed');
    });
    await settle();
    expect(events).toEqual([]);
    gate.release();
    await closing;
    expect(events).toEqual(['created', 'closed']);
    const result = await creating;
    if ('refused' in result) throw new Error(result.refused);
    expect((await gate.storage.listRooms()).map((room) => room.id)).toEqual([result.roomId]);
  });

  it('closes anyway when a room creation lasts beyond stopTimeoutMs', async () => {
    const gate = held(memoryStorage());
    const { runtime, clock, logs } = setup(counter, {
      storage: gate.storage,
      limits: { stopTimeoutMs: 1_000 },
    });
    gate.hold();
    const creating = runtime.createRoom({ address: '10.0.0.1' });
    await settle();
    let resolved = false;
    const closing = runtime.close().then(() => {
      resolved = true;
    });
    clock.advance(999);
    await settle();
    expect(resolved).toBe(false);
    clock.advance(1);
    await closing;
    expect(logs).toContainEqual({ level: 'error', event: 'stop_timeout' });
    gate.release();
    await creating;
  });

  it('returns the same promise when called twice', async () => {
    const { runtime } = setup(counter);
    const first = runtime.close();
    expect(runtime.close()).toBe(first);
    await first;
  });
});

/** A promise that settles when `release()` is called. */
function deferred() {
  let release = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

describe('close() during start()', () => {
  it('waits for start(), which then restores no more room and arms no sweep', async () => {
    const base = memoryStorage();
    const first = setup(counter, { storage: base });
    await openRoom(first.runtime, 2);
    await first.runtime.close();
    const listed = deferred();
    const storage: Storage = {
      ...base,
      listRooms: async () => {
        await listed.promise;
        return base.listRooms();
      },
    };
    const { runtime, clock } = setup(counter, { storage });
    const starting = runtime.start();
    await settle();
    let closed = false;
    const closing = runtime.close().then(() => {
      closed = true;
    });
    await settle();
    expect(closed).toBe(false);
    listed.release();
    await closing;
    expect(clock.pending()).toBe(0);
    expect(await starting).toEqual({ restored: 0, stopped: [] });
    expect(clock.pending()).toBe(0);
  });

  it('lets the room being restored finish, restores no other, and writes nothing once it settles', async () => {
    const base = memoryStorage();
    const first = setup(counter, { storage: base });
    const opened = [await openRoom(first.runtime, 2), await openRoom(first.runtime, 2)];
    for (const room of opened) say(room.at(0).handler, { type: 'start' });
    await settle();
    await first.runtime.close();
    const read = deferred();
    const writes: string[] = [];
    // Every journal is unreadable: each restore writes an end line and saves its room.
    const storage: Storage = {
      ...base,
      readMatch: async () => {
        await read.promise;
        return null;
      },
      appendLine: (id, line, expected) => {
        writes.push(`line ${id}`);
        return base.appendLine(id, line, expected);
      },
      saveRoom: (record) => {
        writes.push(`room ${record.id}`);
        return base.saveRoom(record);
      },
    };
    const { runtime, clock } = setup(counter, { storage });
    const starting = runtime.start();
    await settle();
    const closing = runtime.close();
    read.release();
    await closing;
    const written = [...writes];
    const report = await starting;
    await settle();
    expect(writes).toEqual(written);
    const restoring = nth(report.stopped, 0).room;
    expect(report).toEqual({
      restored: 0,
      stopped: [{ room: restoring, reason: 'journal_unreadable' }],
    });
    expect(written).toEqual([`line ${restoring}-1`, `room ${restoring}`]);
    // The other room is left as stored: the next runtime restores it.
    const phases = (await base.listRooms()).map((record) => [record.id, record.phase]);
    expect(phases).toContainEqual([restoring, 'over']);
    expect(phases.filter(([, phase]) => phase === 'playing')).toHaveLength(1);
    expect(clock.pending()).toBe(0);
  });
});

describe('the version condition of appendLine', () => {
  it('keeps two runtimes on one storage from writing the same move twice', async () => {
    const storage = memoryStorage();
    const first = setup(counter, { storage });
    const room = await openRoom(first.runtime, 2);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    const second = setup(counter, { storage });
    await second.runtime.start();
    const twin = await join(second.runtime, { room: room.roomId, token: nth(room.tokens, 0) });
    expect(received(twin.connection, 'state')).toMatchObject([{ version: 0 }]);
    clear([twin]);
    say(room.at(0).handler, { type: 'action', version: 0, action: ADD_1 });
    await settle();
    say(twin.handler, { type: 'action', version: 0, action: ADD_1 });
    await settle();
    expect(twin.connection.sent).toEqual([error('unavailable')]);
    expect(second.logs).toEqual([
      {
        level: 'error',
        event: 'append_line_failed',
        room: room.roomId,
        error: expect.any(StaleAppendError) as unknown,
      },
    ]);
    expect(await journal(storage, room.roomId)).toEqual([
      { t: 'action', seat: 0, action: ADD_1, version: 1 },
    ]);
  });
});
