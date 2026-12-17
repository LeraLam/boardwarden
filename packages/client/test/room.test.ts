import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createRuntime, memoryStorage } from '@boardwarden/server';
import type { RoomConfig } from '@boardwarden/server';
import { attachWebSocket, createRoomHandler } from '@boardwarden/server/ws';
import { counter } from '../../core/test/fixtures/counter.js';
import { ClientError, connect, createRoom, memoryTokenStore, type Client } from '../src/index.js';

/** The counter game with options: no options or any object is accepted, anything else is invalid. */
const game = {
  ...counter,
  parseOptions: (raw: unknown): object => {
    if (raw === undefined) return {};
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new TypeError('options must be an object');
    }
    return raw;
  },
};

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

async function deploy(room: Partial<RoomConfig> = {}): Promise<{ http: string; ws: string }> {
  const runtime = createRuntime({
    game,
    storage: memoryStorage(),
    room,
    log: () => undefined,
  });
  await runtime.start();
  const route = createRoomHandler(runtime, { log: () => undefined });
  const server: Server = createServer((req, res) => {
    if (req.url === '/rooms') void route(req, res);
    else res.writeHead(404).end();
  });
  const transport = attachWebSocket(server, runtime);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(async () => {
    await runtime.close();
    await transport.close();
    await new Promise<void>((resolve) =>
      server.close(() => {
        resolve();
      }),
    );
  });
  const { port } = server.address() as AddressInfo;
  return { http: `http://127.0.0.1:${String(port)}`, ws: `ws://127.0.0.1:${String(port)}/ws` };
}

/** Two seats in a room: the host, and a guest who takes the next free seat. */
async function twoSeats(room: Partial<RoomConfig> = {}) {
  const server = await deploy(room);
  const created = await createRoom(server.http);
  const hostStore = memoryTokenStore();
  const open = (extra: object) =>
    connect({
      url: server.ws,
      room: created.roomId,
      WebSocket,
      tokenStore: memoryTokenStore(),
      reconnect: false,
      ...extra,
    });
  const host = await open({ token: created.token, tokenStore: hostStore });
  const guest = await open({});
  // Wait until both seats have seen each other, so that no older `room` is still on its way.
  await vi.waitFor(() => {
    for (const client of [host, guest]) {
      expect(client.room?.seats.map((seat) => seat.connected)).toEqual([true, true]);
    }
  });
  cleanup.push(() => {
    host.close();
    guest.close();
  });
  return { host, guest, hostStore, roomId: created.roomId, server };
}

const nextState = (client: Client) =>
  new Promise<void>((resolve) => {
    const off = client.on('state', () => {
      off();
      resolve();
    });
  });

describe('room commands', () => {
  it('exposes the last room received as client.room', async () => {
    const { host } = await twoSeats();
    expect(host.room?.phase).toBe('lobby');
    expect(host.room?.seats).toHaveLength(2);
  });

  it('lets the host set the options and start; resolves with the room', async () => {
    const { host, guest } = await twoSeats();
    const room = await host.setOptions({});
    expect(room.phase).toBe('lobby');
    const started = nextState(guest);
    const playing = await host.start();
    expect(playing.phase).toBe('playing');
    expect(host.room?.matchNo).toBe(1);
    await started;
  });

  it('rejects with the server code: not_host, not_enough_seats, not_lobby', async () => {
    const { host, guest } = await twoSeats();
    await expect(guest.start()).rejects.toMatchObject({ code: 'not_host' });
    await expect(guest.start()).rejects.toBeInstanceOf(ClientError);
    await host.start();
    await expect(host.start()).rejects.toMatchObject({ code: 'not_lobby' });

    const lonely = await deploy();
    const { roomId, token } = await createRoom(lonely.http);
    const solo = await connect({
      url: lonely.ws,
      room: roomId,
      token,
      WebSocket,
      tokenStore: memoryTokenStore(),
      reconnect: false,
    });
    cleanup.push(() => {
      solo.close();
    });
    await expect(solo.setOptions('nope')).rejects.toMatchObject({ code: 'invalid_options' });
    await expect(solo.start()).rejects.toMatchObject({ code: 'not_enough_seats' });
    await expect(solo.accept(7)).rejects.toMatchObject({ code: 'unknown_proposal' });
  });

  it('runs a proposal accepted by both seats', async () => {
    const { host, guest } = await twoSeats({ optionsBy: 'proposal' });
    const proposed = await host.setOptions({});
    expect(proposed.proposal).toMatchObject({ n: 1, by: 0, accepted: [0] });
    // The guest must have seen the proposal: its answer is the next `room` it receives.
    await vi.waitFor(() => {
      expect(guest.room?.proposal?.n).toBe(1);
    });
    const started = nextState(host);
    // The answer is the next `room`: the one that records the acceptance, before the start.
    const room = await guest.accept(1);
    expect(room.proposal?.accepted).toEqual([0, 1]);
    await started;
    await vi.waitFor(() => {
      expect(host.room?.phase).toBe('playing');
      expect(guest.room?.phase).toBe('playing');
    });
  });

  it('runs a rematch once both seats asked: matchNo goes to 2', async () => {
    const { host, guest } = await twoSeats();
    await host.start();
    // Seat 0 plays to 10 and wins.
    for (let i = 0; i < 5; i += 1) await host.play({ type: 'add', n: 2 });
    expect(host.state?.result).toMatchObject({ status: 'over' });
    const first = await host.rematch();
    expect(first.rematch).toEqual([0]);
    await vi.waitFor(() => {
      expect(guest.room?.rematch).toEqual([0]);
    });
    const second = await guest.rematch();
    expect(second.rematch).toEqual([0, 1]);
    await vi.waitFor(() => {
      expect(host.room).toMatchObject({ phase: 'playing', matchNo: 2 });
      expect(guest.room).toMatchObject({ phase: 'playing', matchNo: 2 });
    });
  });

  it('rejects a rematch in the lobby and during a match', async () => {
    const { host } = await twoSeats();
    await expect(host.rematch()).rejects.toMatchObject({ code: 'not_playing' });
    await host.start();
    await expect(host.rematch()).rejects.toMatchObject({ code: 'not_lobby' });
  });

  it('refuses a second command while one is in flight (busy), sending nothing', async () => {
    const { host } = await twoSeats();
    const first = host.setOptions({});
    await expect(host.start()).rejects.toMatchObject({ code: 'busy' });
    await first;
  });

  it('erases the token on leave() and never reconnects', async () => {
    const { host, hostStore, roomId } = await twoSeats();
    expect(hostStore.get(roomId)).toBeUndefined(); // given by option, not stored
    hostStore.set(roomId, 'X'.repeat(22));
    const room = await host.leave();
    expect(room.seats[0]?.left).toBe(true);
    expect(hostStore.get(roomId)).toBeUndefined();
    await expect(host.start()).rejects.toMatchObject({ code: 'disconnected' });
  });
});
