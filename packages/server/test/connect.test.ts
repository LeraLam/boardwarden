import { describe, expect, it, vi } from 'vitest';
import {
  createRuntime,
  DEFAULT_ROOM_CONFIG,
  ERROR_TEXT,
  memoryStorage,
  PROTOCOL_VERSION,
  type CreateRoomResult,
  type ProtocolErrorCode,
  type RoomConfig,
  type RoomView,
  type ServerMessage,
  type Storage,
} from '../src/index.js';
import { connectFake, fakeClock } from '../src/testing/index.js';
import { duel } from './fixtures/duel.js';
import { join, received, say, settle } from './helpers.js';

function setup(room: Partial<RoomConfig> = {}, storage: Storage = memoryStorage()) {
  const clock = fakeClock();
  const runtime = createRuntime({ game: duel, storage, clock, room, log: () => undefined });
  return { clock, storage, runtime };
}

async function newRoom(
  runtime: ReturnType<typeof setup>['runtime'],
): Promise<{ roomId: string; token: string }> {
  const result: CreateRoomResult = await runtime.createRoom({ address: '10.0.0.1' });
  if ('refused' in result) throw new Error(result.refused);
  return result;
}

const error = (code: ProtocolErrorCode): ServerMessage => ({
  type: 'error',
  code,
  message: ERROR_TEXT[code],
});

/** The room as seat `you` sees it in the lobby of `duel` with default settings. */
function lobby(you: RoomView['you'], connected: boolean[], spectators = 0): RoomView {
  return {
    phase: 'lobby',
    you,
    host: 0,
    seats: connected.map((c) => ({ connected: c, left: false })),
    spectators,
    optionsBy: 'host',
    minSeats: 2,
    maxSeats: 2,
    options: undefined,
    proposal: null,
    matchNo: 0,
    rematch: [],
    ending: null,
  };
}

const unknownRoom = 'A'.repeat(22);

describe('connection limits', () => {
  it('closes a connection that sends no hello within 10 000 ms', async () => {
    const { runtime, clock } = setup();
    const { connection } = connectFake(runtime);
    expect(clock.pending()).toBe(1);
    clock.advance(9_999);
    expect(connection.closedWith).toBeNull();
    clock.advance(1);
    expect(connection.closedWith).toBe('hello_timeout');
    expect(clock.pending()).toBe(0);
    await settle();
    expect(connection.sent).toEqual([]);
  });

  it('stops the hello timer once the connection has joined', async () => {
    const { runtime, clock } = setup();
    const { roomId, token } = await newRoom(runtime);
    const host = await join(runtime, { room: roomId, token });
    expect(clock.pending()).toBe(0);
    clock.advance(10_000);
    expect(host.connection.closedWith).toBeNull();
  });

  it('closes on a text of more than 4 096 UTF-8 bytes', async () => {
    const { runtime } = setup();
    const ok = connectFake(runtime);
    ok.handler.message('x'.repeat(4096));
    await settle();
    expect(ok.connection.closedWith).toBeNull();
    expect(ok.connection.sent).toEqual([error('bad_message')]);

    const big = connectFake(runtime);
    big.handler.message('x'.repeat(4097));
    expect(big.connection.closedWith).toBe('too_large');

    const wide = connectFake(runtime);
    wide.handler.message('é'.repeat(2049)); // 2 049 characters, 4 098 bytes
    expect(wide.connection.closedWith).toBe('too_large');
    await settle();
    expect(big.connection.sent).toEqual([]);
  });

  it('lets 20 messages pass in one second and closes on the 21st', async () => {
    const { runtime, clock } = setup();
    const { connection, handler } = connectFake(runtime);
    for (let i = 0; i < 20; i++) handler.message('nope');
    clock.advance(999);
    expect(connection.closedWith).toBeNull();
    handler.message('nope');
    expect(connection.closedWith).toBe('rate_limited');
    handler.message('nope');
    await settle();
    expect(connection.sent).toHaveLength(20);
  });

  it('counts the rate in windows of one second', () => {
    const { runtime, clock } = setup();
    const { connection, handler } = connectFake(runtime);
    for (let i = 0; i < 20; i++) handler.message('nope');
    clock.advance(1_000);
    for (let i = 0; i < 20; i++) handler.message('nope');
    expect(connection.closedWith).toBeNull();
  });
});

describe('messages before and after hello', () => {
  it('answers bad_message to an unreadable message and keeps the connection open', async () => {
    const { runtime } = setup();
    const { connection, handler } = connectFake(runtime);
    handler.message('{"type":"hello"');
    await settle();
    expect(connection.sent).toEqual([error('bad_message')]);
    expect(connection.closedWith).toBeNull();
  });

  it('answers not_joined to a message sent before hello', async () => {
    const { runtime } = setup();
    const { connection, handler } = connectFake(runtime);
    say(handler, { type: 'action', version: 0, action: { pick: 1 } });
    await settle();
    expect(connection.sent).toEqual([error('not_joined')]);
  });

  it('answers already_joined to a second hello', async () => {
    const { runtime } = setup();
    const { roomId, token } = await newRoom(runtime);
    const host = await join(runtime, { room: roomId, token });
    host.connection.sent.length = 0;
    say(host.handler, { type: 'hello', room: roomId });
    await settle();
    expect(host.connection.sent).toEqual([error('already_joined')]);
  });
});

describe('hello refusals', () => {
  it('refuses an unknown room, then closes', async () => {
    const { runtime } = setup();
    const client = await join(runtime, { room: unknownRoom });
    expect(client.connection.sent).toEqual([error('room_not_found')]);
    expect(client.connection.closedWith).toBe('refused');
  });

  it('refuses a wrong token, then closes', async () => {
    const { runtime } = setup();
    const { roomId } = await newRoom(runtime);
    const client = await join(runtime, { room: roomId, token: 'b'.repeat(43) });
    expect(client.connection.sent).toEqual([error('bad_token')]);
    expect(client.connection.closedWith).toBe('refused');
  });

  it('refuses a new seat once seats.max is reached, and keeps the connection open', async () => {
    const { runtime } = setup();
    const { roomId } = await newRoom(runtime);
    await join(runtime, { room: roomId });
    const third = await join(runtime, { room: roomId });
    expect(third.connection.sent).toEqual([error('room_full')]);
    expect(third.connection.closedWith).toBeNull();
  });

  it('refuses spectators when the room accepts none', async () => {
    expect(DEFAULT_ROOM_CONFIG.spectators).toBe(0);
    const { runtime } = setup();
    const { roomId } = await newRoom(runtime);
    const watcher = await join(runtime, { room: roomId, spectator: true });
    expect(watcher.connection.sent).toEqual([error('no_spectators')]);
    expect(watcher.connection.closedWith).toBeNull();
  });

  it('lets a refused connection send hello again', async () => {
    const { runtime } = setup({ spectators: 1 });
    const { roomId } = await newRoom(runtime);
    await join(runtime, { room: roomId });
    const late = await join(runtime, { room: roomId });
    expect(late.connection.sent).toEqual([error('room_full')]);
    say(late.handler, { type: 'hello', room: roomId, spectator: true });
    await settle();
    expect(late.connection.sent[1]).toEqual({
      type: 'welcome',
      protocol: PROTOCOL_VERSION,
      seat: 'spectator',
    });
  });
});

describe('entering a room', () => {
  it('seats the guest, sends welcome with its token, then room to everyone', async () => {
    const { runtime } = setup();
    const { roomId, token } = await newRoom(runtime);
    const host = await join(runtime, { room: roomId, token });
    expect(host.connection.sent).toEqual([
      { type: 'welcome', protocol: PROTOCOL_VERSION, seat: 0 },
      { type: 'room', room: lobby(0, [true]) },
    ]);

    const guest = await join(runtime, { room: roomId });
    const [welcome] = received(guest.connection, 'welcome');
    expect(welcome).toEqual({
      type: 'welcome',
      protocol: PROTOCOL_VERSION,
      seat: 1,
      token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) as unknown,
    });
    expect(guest.connection.sent).toEqual([
      welcome,
      { type: 'room', room: lobby(1, [true, true]) },
    ]);
    expect(host.connection.sent.slice(2)).toEqual([{ type: 'room', room: lobby(0, [true, true]) }]);

    guest.handler.closed();
    await settle();
    expect(host.connection.sent.slice(3)).toEqual([
      { type: 'room', room: lobby(0, [true, false]) },
    ]);

    const back = await join(runtime, { room: roomId, token: welcome?.token ?? '' });
    expect(back.connection.sent[0]).toEqual({
      type: 'welcome',
      protocol: PROTOCOL_VERSION,
      seat: 1,
    });
    expect(host.connection.sent.slice(4)).toEqual([{ type: 'room', room: lobby(0, [true, true]) }]);
  });

  it('stores the new seat with the hash of its token only', async () => {
    const { runtime, storage } = setup();
    const { roomId } = await newRoom(runtime);
    const guest = await join(runtime, { room: roomId });
    const token = received(guest.connection, 'welcome')[0]?.token ?? '';
    const [record] = await storage.listRooms();
    expect(record?.seats).toHaveLength(2);
    expect(record?.seats[1]?.left).toBe(false);
    expect(record?.seats[1]?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(record)).not.toContain(token);
  });

  it('refuses the seat with unavailable when the storage fails, and logs', async () => {
    const storage = memoryStorage();
    let fail = false;
    const flaky: Storage = {
      ...storage,
      saveRoom: (room) => (fail ? Promise.reject(new Error('disk full')) : storage.saveRoom(room)),
    };
    const clock = fakeClock();
    const logs: unknown[] = [];
    const runtime = createRuntime({ game: duel, storage: flaky, clock, log: (e) => logs.push(e) });
    const { roomId } = await newRoom(runtime);
    fail = true;
    const guest = await join(runtime, { room: roomId });
    expect(guest.connection.sent).toEqual([error('unavailable')]);
    expect(guest.connection.closedWith).toBeNull();
    expect(logs).toEqual([
      { level: 'error', event: 'save_room_failed', room: roomId, error: new Error('disk full') },
    ]);
    fail = false;
    say(guest.handler, { type: 'hello', room: roomId });
    await settle();
    expect(received(guest.connection, 'welcome')[0]?.seat).toBe(1);
  });

  it('seats a spectator up to the cap, and counts it in room', async () => {
    const { runtime } = setup({ spectators: 1 });
    const { roomId, token } = await newRoom(runtime);
    const host = await join(runtime, { room: roomId, token });
    const watcher = await join(runtime, { room: roomId, spectator: true });
    expect(watcher.connection.sent).toEqual([
      { type: 'welcome', protocol: PROTOCOL_VERSION, seat: 'spectator' },
      { type: 'room', room: lobby('spectator', [true], 1) },
    ]);
    expect(host.connection.sent.at(-1)).toEqual({ type: 'room', room: lobby(0, [true], 1) });

    const second = await join(runtime, { room: roomId, spectator: true });
    expect(second.connection.sent).toEqual([error('no_spectators')]);

    watcher.handler.closed();
    await settle();
    expect(host.connection.sent.at(-1)).toEqual({ type: 'room', room: lobby(0, [true], 0) });
  });

  it('hands a room message of a joined connection to the room', async () => {
    const { runtime } = setup();
    const { roomId, token } = await newRoom(runtime);
    const host = await join(runtime, { room: roomId, token });
    host.connection.sent.length = 0;
    say(host.handler, { type: 'start' });
    await settle();
    expect(host.connection.sent).toEqual([error('not_enough_seats')]);
  });

  it('runs the messages of a connection in order, after its hello', async () => {
    const { runtime } = setup();
    const { roomId, token } = await newRoom(runtime);
    const host = connectFake(runtime);
    say(host.handler, { type: 'hello', room: roomId, token });
    say(host.handler, { type: 'start' });
    await settle();
    expect(host.connection.sent.map((m) => m.type)).toEqual(['welcome', 'room', 'error']);
  });

  it('answers not_joined to a message queued behind a hello that fails', async () => {
    const { runtime } = setup();
    const { roomId } = await newRoom(runtime);
    const watcher = connectFake(runtime);
    say(watcher.handler, { type: 'hello', room: roomId, spectator: true });
    say(watcher.handler, { type: 'start' });
    await settle();
    expect(watcher.connection.sent).toEqual([error('no_spectators'), error('not_joined')]);
  });
});

describe('Review Focus 3: the same seat from a second device', () => {
  it('closes the first connection with replaced, and ignores what it sends next', async () => {
    const storage = memoryStorage();
    const writes: string[] = [];
    const spy: Storage = {
      ...storage,
      saveRoom: (room) => {
        writes.push('saveRoom');
        return storage.saveRoom(room);
      },
      appendLine: (id, line, expected) => {
        writes.push('appendLine');
        return storage.appendLine(id, line, expected);
      },
      createMatch: (id, header, seed) => {
        writes.push('createMatch');
        return storage.createMatch(id, header, seed);
      },
      deleteRoom: (id) => {
        writes.push('deleteRoom');
        return storage.deleteRoom(id);
      },
    };
    const { runtime } = setup({}, spy);
    const { roomId, token } = await newRoom(runtime);
    const guest = await join(runtime, { room: roomId });
    const first = await join(runtime, { room: roomId, token });
    guest.connection.sent.length = 0;

    const second = await join(runtime, { room: roomId, token });
    expect(first.connection.closedWith).toBe('replaced');
    expect(second.connection.sent).toEqual([
      { type: 'welcome', protocol: PROTOCOL_VERSION, seat: 0 },
      { type: 'room', room: lobby(0, [true, true]) },
    ]);
    expect(second.connection.closedWith).toBeNull();

    const before = writes.length;
    const sent = [first, second, guest].map((c) => c.connection.sent.length);
    say(first.handler, { type: 'start' });
    say(first.handler, { type: 'hello', room: roomId, token });
    first.handler.closed();
    await settle();
    expect(writes).toHaveLength(before);
    expect([first, second, guest].map((c) => c.connection.sent.length)).toEqual(sent);
  });
});

describe('closing', () => {
  it('ignores closed() called twice and messages after it', async () => {
    const { runtime } = setup();
    const { roomId } = await newRoom(runtime);
    const guest = await join(runtime, { room: roomId });
    guest.handler.closed();
    guest.handler.closed();
    say(guest.handler, { type: 'start' });
    await settle();
    expect(guest.connection.sent.map((m) => m.type)).toEqual(['welcome', 'room']);
  });

  it('stops the hello timer of a connection closed by its client', () => {
    const { runtime, clock } = setup();
    const { connection, handler } = connectFake(runtime);
    handler.closed();
    expect(clock.pending()).toBe(0);
    clock.advance(10_000);
    expect(connection.closedWith).toBeNull();
  });

  it('gives no seat to a guest that left while its seat was being saved', async () => {
    const storage = memoryStorage();
    const held: (() => void)[] = [];
    const slow: Storage = {
      ...storage,
      saveRoom: (room) =>
        room.seats.length < 2 || held.length > 0
          ? storage.saveRoom(room)
          : new Promise<void>((resolve) => {
              held.push(() => {
                resolve(storage.saveRoom(room));
              });
            }),
    };
    const { runtime } = setup({}, slow);
    const { roomId, token } = await newRoom(runtime);
    const host = await join(runtime, { room: roomId, token });
    const sentToHost = host.connection.sent.length;
    const guest = await join(runtime, { room: roomId });
    guest.handler.closed();
    expect(held).toHaveLength(1);
    held[0]?.();
    await settle();
    expect(guest.connection.sent).toEqual([]);
    expect(host.connection.sent).toHaveLength(sentToHost);
    expect((await storage.listRooms())[0]?.seats).toHaveLength(1);

    const next = await join(runtime, { room: roomId });
    expect(received(next.connection, 'welcome')[0]?.seat).toBe(1);
    expect((await storage.listRooms())[0]?.seats).toHaveLength(2);
  });

  it('gives no seat when hello_timeout fires during the save, and logs a failed restore', async () => {
    const storage = memoryStorage();
    const held: (() => void)[] = [];
    let calls = 0;
    const slow: Storage = {
      ...storage,
      saveRoom: (room) => {
        calls++;
        if (calls === 3) return Promise.reject(new Error('disk full'));
        if (calls !== 2) return storage.saveRoom(room);
        return new Promise<void>((resolve) => {
          held.push(() => {
            resolve(storage.saveRoom(room));
          });
        });
      },
    };
    const clock = fakeClock();
    const logs: unknown[] = [];
    const runtime = createRuntime({ game: duel, storage: slow, clock, log: (e) => logs.push(e) });
    const { roomId } = await newRoom(runtime);
    const guest = await join(runtime, { room: roomId });
    clock.advance(10_000);
    expect(guest.connection.closedWith).toBe('hello_timeout');
    held[0]?.();
    await settle();
    expect(guest.connection.sent).toEqual([]);
    expect(logs).toEqual([
      { level: 'error', event: 'save_room_failed', room: roomId, error: new Error('disk full') },
    ]);
    const next = await join(runtime, { room: roomId });
    expect(received(next.connection, 'welcome')[0]?.seat).toBe(1);
  });

  it('logs a room task that throws, and keeps the queue running', async () => {
    const logs: unknown[] = [];
    const runtime = createRuntime({
      game: duel,
      storage: memoryStorage(),
      clock: fakeClock(),
      log: (entry) => logs.push(entry),
    });
    const { roomId, token } = await newRoom(runtime);
    let broken = true;
    const sent: ServerMessage[] = [];
    const handler = runtime.connect({
      address: '10.0.0.1',
      send: (message) => {
        if (broken) throw new Error('socket gone');
        sent.push(message);
      },
      close: () => undefined,
    });
    say(handler, { type: 'hello', room: roomId, token });
    await settle();
    expect(logs).toEqual([
      { level: 'error', event: 'room_task_failed', room: roomId, error: new Error('socket gone') },
    ]);
    broken = false;
    say(handler, { type: 'start' });
    await settle();
    expect(sent).toEqual([error('not_enough_seats')]);
  });

  it('drops a hello whose connection closed while it waited in the queue', async () => {
    const { runtime, storage } = setup();
    const { roomId } = await newRoom(runtime);
    const guest = connectFake(runtime);
    say(guest.handler, { type: 'hello', room: roomId });
    guest.handler.closed();
    await settle();
    expect(guest.connection.sent).toEqual([]);
    expect((await storage.listRooms())[0]?.seats).toHaveLength(1);
  });

  it('close() closes every connection with server_stopping', async () => {
    const { runtime, clock } = setup();
    const { roomId, token } = await newRoom(runtime);
    const host = await join(runtime, { room: roomId, token });
    const idle = connectFake(runtime);
    await runtime.close();
    expect(host.connection.closedWith).toBe('server_stopping');
    expect(idle.connection.closedWith).toBe('server_stopping');
    expect(clock.pending()).toBe(0);
  });
});

describe('logging', () => {
  it('writes error entries to console.error by default, and nothing else', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const runtime = createRuntime({
        game: duel,
        storage: { ...memoryStorage(), saveRoom: () => Promise.reject(new Error('disk full')) },
        clock: fakeClock(),
      });
      await expect(runtime.createRoom({ address: 'a' })).rejects.toThrow('disk full');
      expect(spy).not.toHaveBeenCalled();
      const broken = createRuntime({
        game: {
          ...duel,
          parseOptions: () => {
            throw new Error('bug');
          },
        },
        storage: memoryStorage(),
        clock: fakeClock(),
      });
      await broken.createRoom({ address: 'a', options: 1 });
      expect(spy).toHaveBeenCalledWith({
        level: 'error',
        event: 'parse_options_failed',
        error: new Error('bug'),
      });
    } finally {
      spy.mockRestore();
    }
  });
});
