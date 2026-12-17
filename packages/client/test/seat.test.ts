import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createRuntime, memoryStorage } from '@boardwarden/server';
import type { RoomConfig, RoomView } from '@boardwarden/server';
import { attachWebSocket, createRoomHandler } from '@boardwarden/server/ws';
import { counter } from '../../core/test/fixtures/counter.js';
import {
  connect,
  createRoom,
  memoryTokenStore,
  type Client,
  type WebSocketLike,
} from '../src/index.js';

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const step of cleanup.splice(0).reverse()) await step();
});

/** The events a test reads, in the order the client emitted them. */
function track(client: Client) {
  const events: { event: string; value: unknown }[] = [];
  for (const event of ['seat', 'room', 'state', 'reconnected'] as const) {
    client.on(event, (value: unknown) => events.push({ event, value }));
  }
  const of = (event: string) => events.filter((e) => e.event === event).map((e) => e.value);
  /** The index of the first event of that name whose value matches, or -1. */
  const first = (event: string, match: (value: unknown) => boolean = () => true) =>
    events.findIndex((e) => e.event === event && match(e.value));
  return { events, of, first };
}

const playing = (value: unknown): boolean => (value as { room: RoomView }).room.phase === 'playing';

interface Setup {
  room?: Partial<RoomConfig>;
  randomInt?: (max: number) => number;
}

/** A real runtime behind a real WebSocket transport, as in room.test.ts, with the counter game. */
async function deploy(setup: Setup): Promise<{ http: string; ws: string }> {
  const runtime = createRuntime({
    game: counter,
    storage: memoryStorage(),
    room: setup.room ?? {},
    log: () => undefined,
    ...(setup.randomInt === undefined ? {} : { randomInt: setup.randomInt }),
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

/**
 * A room with `count` seats: the host at seat 0, then guests who take the next free seats in
 * order. Each client's events are tracked from its connection on. `join` connects one more
 * client without token.
 */
async function seats(count: number, setup: Setup = {}) {
  const server = await deploy(setup);
  const created = await createRoom(server.http);
  const join = async (token?: string) => {
    const client = await connect({
      url: server.ws,
      room: created.roomId,
      WebSocket,
      tokenStore: memoryTokenStore(),
      reconnect: false,
      ...(token === undefined ? {} : { token }),
    });
    cleanup.push(() => {
      client.close();
    });
    return client;
  };
  const clients: Client[] = [await join(created.token)];
  for (let i = 1; i < count; i += 1) clients.push(await join());
  const logs = clients.map(track);
  // Wait until every seat has seen every other, so that no older `room` is still on its way.
  await vi.waitFor(() => {
    for (const client of clients) {
      expect(client.room?.seats.map((seat) => seat.connected)).toEqual(
        Array.from({ length: count }, () => true),
      );
    }
  });
  return { clients: clients as [Client, ...Client[]], logs, join };
}

/** Waits until `client` has the first `state` of a match it sees in `playing`. */
const inMatch = (client: Client | undefined, matchNo = 1) =>
  vi.waitFor(() => {
    expect(client?.room).toMatchObject({ phase: 'playing', matchNo });
    expect(client?.state).not.toBeNull();
  });

describe('client.seat follows the renumbering of the server', () => {
  it('takes the new seat when a seat left before the start, before the room and state', async () => {
    const { clients, logs } = await seats(3);
    const [host, leaver, moved] = clients;
    await leaver?.leave();
    await host.start();
    await inMatch(moved);
    await inMatch(host);

    expect(moved?.seat).toBe(1);
    expect(moved?.seat).toBe(moved?.room?.you);
    const log = logs[2];
    expect(log?.of('seat')).toEqual([{ seat: 1 }]);
    const at = log?.first('seat') ?? -1;
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThan(log?.first('room', playing) ?? -1);
    expect(at).toBeLessThan(log?.first('state') ?? -1);
    expect(logs[0]?.of('seat')).toEqual([]);
  });

  it('is up to date when a command answered after a renumbering resolves', async () => {
    const { clients, logs } = await seats(3);
    const [host, next, last] = clients;
    await host.leave();
    await vi.waitFor(() => {
      expect(next?.room?.host).toBe(1);
    });
    const answer = await next?.start().then((room) => ({ room, seat: next.seat }));

    expect(answer?.room).toMatchObject({ you: 0, host: 0, phase: 'playing' });
    expect(answer?.seat).toBe(0);
    await inMatch(last);
    expect(logs[1]?.of('seat')).toEqual([{ seat: 0 }]);
    expect(logs[2]?.of('seat')).toEqual([{ seat: 1 }]);
    expect(last?.seat).toBe(1);
  });

  it('takes the new seat when a newcomer enters a full list; the newcomer gets no event', async () => {
    const { clients, logs, join } = await seats(3);
    const [host, leaver, moved] = clients;
    await leaver?.leave();
    await vi.waitFor(() => {
      expect(host.room?.seats[1]?.left).toBe(true);
    });
    const newcomer = await join();
    const newcomerLog = track(newcomer);
    await vi.waitFor(() => {
      for (const client of [moved, newcomer]) {
        expect(client?.room?.seats.map((seat) => seat.connected)).toEqual([true, true, true]);
      }
    });

    expect(moved?.room?.you).toBe(1);
    expect(moved?.seat).toBe(1);
    expect(logs[2]?.of('seat')).toEqual([{ seat: 1 }]);
    expect(newcomer.seat).toBe(2);
    expect(newcomer.room?.you).toBe(2);
    expect(newcomerLog.of('seat')).toEqual([]);
  });

  /** Two seats; the host wins the first match, then both ask for a rematch with drawn seats. */
  async function rematchDrawn(randomInt: (max: number) => number) {
    const { clients, logs } = await seats(2, {
      room: { rematch: { options: 'keep', seats: 'shuffle' } },
      randomInt,
    });
    const [host, guest] = clients;
    if (guest === undefined) throw new Error('Two seats were expected.');
    await host.start();
    await inMatch(host);
    for (let i = 0; i < 5; i += 1) await host.play({ type: 'add', n: 2 });
    expect(host.state?.result).toMatchObject({ status: 'over' });
    await host.rematch();
    await vi.waitFor(() => {
      expect(guest.room?.rematch).toEqual([0]);
    });
    await guest.rematch();
    await inMatch(host, 2);
    await inMatch(guest, 2);
    return { host, guest, logs };
  }

  it('takes the drawn seat of a rematch', async () => {
    // Takes the last seat left each time: the two seats swap.
    const { host, guest, logs } = await rematchDrawn((max) => max - 1);

    expect(host.seat).toBe(1);
    expect(host.seat).toBe(host.room?.you);
    expect(guest.seat).toBe(0);
    expect(guest.seat).toBe(guest.room?.you);
    expect(logs[0]?.of('seat')).toEqual([{ seat: 1 }]);
    expect(logs[1]?.of('seat')).toEqual([{ seat: 0 }]);
  });

  it('emits nothing when the drawn order of a rematch keeps every seat', async () => {
    // Takes the first seat left each time: the order stays, yet every seat gets a `welcome`.
    const { host, guest, logs } = await rematchDrawn(() => 0);

    expect(host.seat).toBe(0);
    expect(guest.seat).toBe(1);
    expect(logs[0]?.of('seat')).toEqual([]);
    expect(logs[1]?.of('seat')).toEqual([]);
  });
});

const ROOM = 'R'.repeat(22);
const SECRET = 'S3CR3T-'.repeat(6);

/** A WebSocket the test drives by hand, as in reconnect.test.ts. */
class FakeSocket implements WebSocketLike {
  static all: FakeSocket[] = [];
  readonly sent: Record<string, unknown>[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(): void {
    // The test closes the connection with drop().
  }
  receive(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  drop(code: number): void {
    this.onclose?.({ code, reason: '' });
  }
  welcome(extra: object = {}): void {
    this.onopen?.();
    this.receive({ type: 'welcome', protocol: 1, seat: 1, ...extra });
  }
}

const last = (): FakeSocket => FakeSocket.all[FakeSocket.all.length - 1] ?? new FakeSocket('');

/** A client joined through a {@link FakeSocket}, with timers the test fires by hand. */
async function fakeClient(
  extra: Partial<Parameters<typeof connect>[0]> = {},
  welcome: object = { token: SECRET },
) {
  FakeSocket.all = [];
  const waiting: (() => void)[] = [];
  const pending = connect({
    url: 'ws://example.test/ws',
    room: ROOM,
    WebSocket: FakeSocket,
    tokenStore: memoryTokenStore(),
    setTimeout: (fn: () => void) => waiting.push(fn),
    clearTimeout: () => undefined,
    ...extra,
  });
  last().welcome(welcome);
  const client = await pending;
  /** Runs the one timer waiting. */
  const fire = (): void => {
    expect(waiting).toHaveLength(1);
    waiting.shift()?.();
  };
  return { client, fire };
}

const state = (version: number) => ({
  type: 'state',
  version,
  view: { total: version },
  awaiting: [],
  legal: [],
  canUndo: false,
  result: { status: 'playing' },
});

describe('the seat on a simulated socket', () => {
  it('takes the seat of the welcome of a reconnection, emitted before reconnected', async () => {
    const { client, fire } = await fakeClient({}, { seat: 2, token: SECRET });
    const log = track(client);
    let seatWhenReconnected: unknown;
    client.on('reconnected', () => {
      seatWhenReconnected = client.seat;
    });
    last().drop(1006);
    fire();
    last().welcome({ seat: 0 });

    expect(client.seat).toBe(0);
    expect(log.of('seat')).toEqual([{ seat: 0 }]);
    expect(log.first('seat')).toBeLessThan(log.first('reconnected'));
    expect(log.of('reconnected')).toHaveLength(1);
    expect(seatWhenReconnected).toBe(0);
  });

  it('emits no seat when a reconnection takes the same seat back', async () => {
    const { client, fire } = await fakeClient({}, { seat: 2, token: SECRET });
    const log = track(client);
    last().drop(1006);
    fire();
    last().welcome({ seat: 2 });

    expect(client.seat).toBe(2);
    expect(log.of('reconnected')).toHaveLength(1);
    expect(log.of('seat')).toEqual([]);
  });

  it('emits no seat for the welcome that connect resolves on', async () => {
    const { client } = await fakeClient({}, { seat: 1 });
    const listener = vi.fn();
    // A value emitted without listener would be handed over to this first one.
    client.on('seat', listener);

    expect(client.seat).toBe(1);
    expect(listener).not.toHaveBeenCalled();
  });

  it('changes nothing else on a welcome of the same connection', async () => {
    const store = memoryTokenStore();
    const set = vi.spyOn(store, 'set');
    const forget = vi.spyOn(store, 'delete');
    const { client } = await fakeClient({ tokenStore: store }, { seat: 2, token: SECRET });
    const log = track(client);
    last().receive(state(1));
    let settled = false;
    const move = client.play({ type: 'add', n: 1 }).finally(() => {
      settled = true;
    });
    last().receive({ type: 'welcome', protocol: 1, seat: 1 });
    await new Promise((resolve) => setImmediate(resolve));

    expect(client.seat).toBe(1);
    expect(log.of('seat')).toEqual([{ seat: 1 }]);
    expect(client.token).toBe(SECRET);
    expect(set).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith(ROOM, SECRET);
    expect(forget).not.toHaveBeenCalled();
    expect(log.of('reconnected')).toEqual([]);
    expect(settled).toBe(false);
    last().receive(state(2));
    await expect(move).resolves.toMatchObject({ version: 2 });
  });

  it('keeps the token and the version for the next reconnection after a welcome', async () => {
    const { fire } = await fakeClient({}, { seat: 2, token: SECRET });
    last().receive(state(1));
    last().receive({ type: 'welcome', protocol: 1, seat: 1 });
    // Cut before any new `state`: the next hello shows what the welcome left of the token and
    // of the version of the last state.
    last().drop(1006);
    fire();
    last().onopen?.();

    expect(last().sent).toEqual([{ type: 'hello', room: ROOM, token: SECRET, since: 1 }]);
  });

  it.each(['seat', 'reconnected'] as const)(
    'refuses a move from a %s listener while the reconnection reads the history',
    async (event) => {
      const { client, fire } = await fakeClient({}, { seat: 2, token: SECRET });
      last().receive(state(1));
      let move: Promise<unknown> | undefined;
      client.on(event, () => {
        move = client.play({ type: 'add', n: 1 });
      });
      last().drop(1006);
      fire();
      last().welcome({ seat: 0 });

      // The seat is being restored: nothing but the hello leaves, and the move rejects at once.
      expect(last().sent).toEqual([{ type: 'hello', room: ROOM, token: SECRET, since: 1 }]);
      await expect(move).rejects.toMatchObject({ code: 'disconnected' });
    },
  );
});
