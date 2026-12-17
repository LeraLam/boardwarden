import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import {
  createRuntime,
  memoryStorage,
  type ServerMessage,
  type Storage,
} from '@boardwarden/server';
import { attachWebSocket, createRoomHandler } from '@boardwarden/server/ws';
import { counter } from '../../core/test/fixtures/counter.js';
import {
  ClientError,
  connect,
  createRoom,
  localStorageTokenStore,
  memoryTokenStore,
  TOKEN_KEY_PREFIX,
  type Client,
  type WebSocketLike,
} from '../src/index.js';

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const step of cleanup.splice(0).reverse()) await step();
});

const ROOM = 'R'.repeat(22);
const SECRET = 'S3CR3T-'.repeat(6);

/** A WebSocket the test drives by hand. */
class FakeSocket implements WebSocketLike {
  static all: FakeSocket[] = [];
  readonly sent: Record<string, unknown>[] = [];
  closedWith: number | undefined;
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
  close(code?: number): void {
    this.closedWith = code;
  }
  open(): void {
    this.onopen?.();
  }
  receive(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  drop(code: number, reason = ''): void {
    this.onclose?.({ code, reason });
  }
  welcome(extra: object = {}): void {
    this.open();
    this.receive({ type: 'welcome', protocol: 1, seat: 1, ...extra });
  }
}

function freshSockets(): void {
  FakeSocket.all = [];
}
const last = (): FakeSocket => FakeSocket.all[FakeSocket.all.length - 1] ?? new FakeSocket('');

/** Timers the test fires by hand. */
function fakeTimers() {
  let next = 1;
  const waiting = new Map<number, { fn: () => void; ms: number }>();
  return {
    setTimeout: (fn: () => void, ms: number): number => {
      waiting.set(next, { fn, ms });
      return next++;
    },
    clearTimeout: (handle: number): void => {
      waiting.delete(handle);
    },
    waiting,
    /** Runs the one timer waiting, and returns its delay. */
    fire(): number {
      expect(waiting.size).toBe(1);
      const [[id, { fn, ms }]] = [...waiting.entries()] as [
        [number, { fn: () => void; ms: number }],
      ];
      waiting.delete(id);
      fn();
      return ms;
    },
  };
}

async function fakeClient(
  extra: Partial<Parameters<typeof connect>[0]> = {},
  welcome: object = { token: SECRET },
) {
  freshSockets();
  const timers = fakeTimers();
  const store = memoryTokenStore();
  const pending = connect({
    url: 'ws://example.test/ws',
    room: ROOM,
    WebSocket: FakeSocket,
    tokenStore: store,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    ...extra,
  });
  last().welcome(welcome);
  const client = await pending;
  const events: { event: string; value: unknown }[] = [];
  for (const event of [
    'room',
    'state',
    'history',
    'error',
    'close',
    'reconnecting',
    'reconnected',
  ] as const) {
    client.on(event, (value: unknown) => events.push({ event, value }));
  }
  const of = (event: string) => events.filter((e) => e.event === event).map((e) => e.value);
  return { client, timers, store, events, of };
}

const state = (version: number, total = version) => ({
  type: 'state',
  version,
  view: { total },
  awaiting: [],
  legal: [],
  canUndo: false,
  result: { status: 'playing' },
});

const entry = (version: number) => ({ version, view: { total: version } });

describe('token stores', () => {
  it('memoryTokenStore keeps, finds and forgets a token by room', () => {
    const store = memoryTokenStore();
    expect(store.get('a')).toBeUndefined();
    store.set('a', 't1');
    store.set('b', 't2');
    expect(store.get('a')).toBe('t1');
    store.delete('a');
    expect(store.get('a')).toBeUndefined();
    expect(store.get('b')).toBe('t2');
  });

  it('localStorageTokenStore uses a fixed key prefix on the storage it is given', () => {
    const data = new Map<string, string>();
    const store = localStorageTokenStore({
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    });
    store.set('room1', 'tok');
    expect([...data.keys()]).toEqual([`${TOKEN_KEY_PREFIX}room1`]);
    expect(TOKEN_KEY_PREFIX).toBe('boardwarden:token:');
    expect(store.get('room1')).toBe('tok');
    expect(store.get('other')).toBeUndefined();
    store.delete('room1');
    expect(data.size).toBe(0);
  });

  it('localStorageTokenStore treats a storage that throws as empty', () => {
    const boom = (): never => {
      throw new Error('blocked');
    };
    const store = localStorageTokenStore({ getItem: boom, setItem: boom, removeItem: boom });
    expect(() => {
      store.set('a', 'b');
      store.delete('a');
    }).not.toThrow();
    expect(store.get('a')).toBeUndefined();
  });

  it('localStorageTokenStore defaults to the global localStorage, and needs one', () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const data = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => data.get(k) ?? null,
        setItem: (k: string, v: string) => void data.set(k, v),
        removeItem: (k: string) => void data.delete(k),
      },
    });
    try {
      localStorageTokenStore().set('x', 'y');
      expect(data.get(`${TOKEN_KEY_PREFIX}x`)).toBe('y');
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: undefined });
      expect(() => localStorageTokenStore()).toThrow(ClientError);
    } finally {
      if (saved === undefined) Reflect.deleteProperty(globalThis, 'localStorage');
      else Object.defineProperty(globalThis, 'localStorage', saved);
    }
  });
});

describe('token kept and found again', () => {
  it('keeps the token of a welcome, and reuses it at the next connect to the room', async () => {
    const { store } = await fakeClient();
    expect(store.get(ROOM)).toBe(SECRET);
    const again = connect({
      url: 'ws://example.test/ws',
      room: ROOM,
      WebSocket: FakeSocket,
      tokenStore: store,
    });
    expect(last().url).toBe('ws://example.test/ws');
    last().open();
    expect(last().sent[0]).toEqual({ type: 'hello', room: ROOM, token: SECRET });
    last().receive({ type: 'welcome', protocol: 1, seat: 1 });
    (await again).close();
  });

  it('prefers the token given to the one of the store; spectators use and keep none', async () => {
    const store = memoryTokenStore();
    store.set(ROOM, 'stored');
    freshSockets();
    const a = connect({
      url: 'ws://x',
      room: ROOM,
      token: 'given',
      WebSocket: FakeSocket,
      tokenStore: store,
    });
    last().open();
    expect(last().sent[0]).toMatchObject({ token: 'given' });
    last().receive({ type: 'welcome', protocol: 1, seat: 0 });
    (await a).close();
    const b = connect({
      url: 'ws://x',
      room: ROOM,
      spectator: true,
      WebSocket: FakeSocket,
      tokenStore: store,
    });
    last().open();
    expect(last().sent[0]).toEqual({ type: 'hello', room: ROOM, spectator: true });
    last().receive({ type: 'welcome', protocol: 1, seat: 'spectator', token: 'ignored' });
    (await b).close();
    expect(store.get(ROOM)).toBe('stored');
  });

  it.each(['seat_left', 'bad_token'] as const)('forgets the token on %s', async (code) => {
    const store = memoryTokenStore();
    store.set(ROOM, 'old');
    freshSockets();
    const pending = connect({
      url: 'ws://x',
      room: ROOM,
      WebSocket: FakeSocket,
      tokenStore: store,
    });
    last().open();
    last().receive({ type: 'error', code, message: 'no' });
    await expect(pending).rejects.toMatchObject({ code });
    expect(store.get(ROOM)).toBeUndefined();
  });

  it('forgets the token when a reconnection is refused, and does not come back', async () => {
    const { timers, store, of } = await fakeClient();
    last().drop(1006);
    timers.fire();
    last().open();
    last().receive({ type: 'error', code: 'bad_token', message: 'no' });
    expect(store.get(ROOM)).toBeUndefined();
    expect(of('error')).toHaveLength(1);
    expect(of('close')).toEqual([{ code: 1008, reason: 'refused' }]);
    expect(timers.waiting.size).toBe(0);
    expect(last().closedWith).toBe(1000);
  });

  it('closes with the code of the refusal when a reconnection is refused otherwise', async () => {
    const { timers, of } = await fakeClient();
    last().drop(1006);
    timers.fire();
    last().open();
    last().receive({ type: 'error', code: 'seat_left', message: 'no' });
    expect(of('close')).toEqual([{ code: 1008, reason: 'seat_left' }]);
  });

  it('works with the default store', async () => {
    freshSockets();
    const room = 'D'.repeat(22);
    const a = connect({ url: 'ws://x', room, WebSocket: FakeSocket });
    last().welcome({ token: 'kept' });
    (await a).close();
    const b = connect({ url: 'ws://x', room, WebSocket: FakeSocket });
    last().open();
    expect(last().sent[0]).toMatchObject({ token: 'kept' });
    last().receive({ type: 'welcome', protocol: 1, seat: 1 });
    (await b).close();
  });
});

describe('reconnection', () => {
  it('waits 500, 1000, 2000 ms… up to 10 s, then joins again with its token and since', async () => {
    const { timers, of } = await fakeClient();
    last().receive(state(4));
    last().drop(1006);
    const delays: number[] = [];
    for (let i = 0; i < 7; i++) {
      delays.push(timers.fire());
      last().open();
      last().drop(1006);
    }
    expect(delays).toEqual([500, 1000, 2000, 4000, 8000, 10_000, 10_000]);
    expect(of('reconnecting').slice(0, 7)).toEqual(
      delays.map((delayMs, i) => ({ attempt: i + 1, delayMs })),
    );
    timers.fire();
    expect(last().url).toBe('ws://example.test/ws');
    last().open();
    expect(last().sent[0]).toEqual({ type: 'hello', room: ROOM, token: SECRET, since: 4 });
    last().receive({ type: 'welcome', protocol: 1, seat: 1 });
    expect(of('reconnected')).toEqual([{ attempt: 8 }]);
    expect(of('close')).toEqual([]);
  });

  it('starts again at 500 ms after a reconnection succeeded', async () => {
    const { timers, of } = await fakeClient();
    last().drop(1006);
    timers.fire();
    last().drop(1006);
    timers.fire();
    last().welcome();
    last().drop(1006);
    expect(timers.fire()).toBe(500);
    expect(of('reconnecting')).toHaveLength(3);
  });

  it('reconnects after 1001 too, and without since when no state was received', async () => {
    const { timers, of } = await fakeClient();
    last().drop(1001, 'server_stopping');
    expect(of('reconnecting')).toEqual([{ attempt: 1, delayMs: 500 }]);
    timers.fire();
    last().open();
    expect(last().sent[0]).toEqual({ type: 'hello', room: ROOM, token: SECRET });
  });

  it('follows the settings, and gives up after maxAttempts with a final close', async () => {
    const { timers, of } = await fakeClient({
      reconnect: { initialDelayMs: 10, maxDelayMs: 25, maxAttempts: 3 },
    });
    last().drop(1006);
    expect([
      timers.fire(),
      (last().drop(1006), timers.fire()),
      (last().drop(1006), timers.fire()),
    ]).toEqual([10, 20, 25]);
    last().drop(1006);
    expect(timers.waiting.size).toBe(0);
    expect(of('close')).toEqual([{ code: 1006, reason: 'reconnect_failed' }]);
  });

  it('does not reconnect when reconnect is false', async () => {
    const { timers, of } = await fakeClient({ reconnect: false });
    last().drop(1006);
    expect(timers.waiting.size).toBe(0);
    expect(of('close')).toEqual([{ code: 1006, reason: '' }]);
  });

  it.each([
    [1008, 'refused'],
    [1008, 'replaced'],
    [1008, 'room_closed'],
    [1009, 'too_large'],
    [1008, 'rate_limited'],
    [1008, 'hello_timeout'],
  ])('does not reconnect after %i %s: a final close is emitted', async (code, reason) => {
    const { timers, of, store } = await fakeClient();
    last().drop(code, reason);
    expect(timers.waiting.size).toBe(0);
    expect(FakeSocket.all).toHaveLength(1);
    expect(of('reconnecting')).toEqual([]);
    expect(of('close')).toEqual([{ code, reason }]);
    expect(store.get(ROOM)).toBe(reason === 'room_closed' ? undefined : SECRET);
  });

  it('does not reconnect after close(), emits nothing, and cancels a wait', async () => {
    const { client, timers, events } = await fakeClient();
    last().drop(1006);
    expect(timers.waiting.size).toBe(1);
    client.close();
    expect(timers.waiting.size).toBe(0);
    client.close();
    expect(events.filter((e) => e.event === 'close')).toEqual([]);
  });

  it('close() while connected closes the socket with 1000 and ignores what follows', async () => {
    const { client, timers, events } = await fakeClient();
    const socket = last();
    client.close();
    expect(socket.closedWith).toBe(1000);
    socket.drop(1006);
    socket.receive(state(1));
    expect(timers.waiting.size).toBe(0);
    expect(events.filter((e) => e.event === 'state' || e.event === 'close')).toEqual([]);
  });

  it('gives up when the constructor throws during a reconnection and no attempt is left', async () => {
    let built = 0;
    class Flaky extends FakeSocket {
      constructor(url: string) {
        super(url);
        if (++built > 1) throw new Error('boom');
      }
    }
    const { timers, of } = await fakeClient({ WebSocket: Flaky, reconnect: { maxAttempts: 1 } });
    last().drop(1006);
    timers.fire();
    expect(timers.waiting.size).toBe(0);
    expect(of('close')).toEqual([{ code: 1006, reason: 'reconnect_failed' }]);
  });

  it('rejects connect for invalid reconnect settings', async () => {
    for (const reconnect of [
      { initialDelayMs: -1 },
      { maxDelayMs: Number.NaN },
      { maxAttempts: 1.5 },
    ]) {
      await expect(
        connect({ url: 'ws://x', room: ROOM, WebSocket: FakeSocket, reconnect }),
      ).rejects.toThrow('The reconnect settings are not valid.');
    }
  });

  it('uses the global timers by default', async () => {
    vi.useFakeTimers();
    try {
      freshSockets();
      const pending = connect({
        url: 'ws://x',
        room: ROOM,
        WebSocket: FakeSocket,
        tokenStore: memoryTokenStore(),
      });
      last().welcome();
      const client = await pending;
      const reconnecting: unknown[] = [];
      client.on('reconnecting', (v) => reconnecting.push(v));
      last().drop(1006);
      expect(FakeSocket.all).toHaveLength(1);
      vi.advanceTimersByTime(500);
      expect(FakeSocket.all).toHaveLength(2);
      client.close();
      expect(reconnecting).toEqual([{ attempt: 1, delayMs: 500 }]);
      last().drop(1006);
      vi.advanceTimersByTime(60_000);
      expect(FakeSocket.all).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('history after a reconnection', () => {
  it('reads the pages one at a time, in order, then resumes with the current state', async () => {
    const { timers, of, events } = await fakeClient();
    last().receive(state(3));
    last().drop(1006);
    timers.fire();
    const socket = last();
    socket.welcome();
    expect(socket.sent[0]).toMatchObject({ type: 'hello', since: 3 });
    socket.receive(state(6));
    expect(of('state')).toHaveLength(1);
    socket.receive({ type: 'history', entries: [entry(4), entry(5)], next: 5 });
    expect(socket.sent.slice(1)).toEqual([{ type: 'history', from: 5 }]);
    expect(of('state')).toHaveLength(1);
    socket.receive({ type: 'history', entries: [entry(6)], next: null });
    expect(socket.sent).toHaveLength(2);
    const order = events.map((e) => e.event).filter((e) => e === 'history' || e === 'state');
    expect(order).toEqual(['state', 'history', 'history', 'state']);
    const entries = of('history').flatMap((h) => (h as { entries: { version: number }[] }).entries);
    expect(entries.map((e) => e.version)).toEqual([4, 5, 6]);
    expect((of('state')[1] as { version: number }).version).toBe(6);
  });

  it('asks since the last entry when the connection is lost again during the catch-up', async () => {
    const { timers, of } = await fakeClient();
    last().receive(state(3));
    last().drop(1006);
    timers.fire();
    last().welcome();
    last().receive(state(9));
    last().receive({ type: 'history', entries: [entry(4), entry(5)], next: 5 });
    last().drop(1006);
    timers.fire();
    last().open();
    expect(last().sent[0]).toMatchObject({ since: 5 });
    last().receive({ type: 'welcome', protocol: 1, seat: 1 });
    last().receive(state(9));
    last().receive({ type: 'history', entries: [entry(6), entry(9)], next: null });
    const versions = of('history').flatMap((h) =>
      (h as { entries: { version: number }[] }).entries.map((e) => e.version),
    );
    expect(versions).toEqual([4, 5, 6, 9]);
    expect(of('state').map((s) => (s as { version: number }).version)).toEqual([3, 9]);
  });

  it('resumes when the server answers unavailable, and still emits the error', async () => {
    const { timers, of } = await fakeClient();
    last().receive(state(3));
    last().drop(1006);
    timers.fire();
    last().welcome();
    last().receive(state(4));
    last().receive({ type: 'error', code: 'unavailable', message: 'later' });
    expect(of('state')).toHaveLength(2);
    expect(of('error')).toHaveLength(1);
  });

  it('does not ask for history without since, and passes other errors through', async () => {
    const { timers, of } = await fakeClient();
    last().drop(1006);
    timers.fire();
    last().welcome();
    last().receive(state(1));
    last().receive({ type: 'error', code: 'unavailable', message: 'x' });
    last().receive({ type: 'history', entries: [], next: null });
    expect(last().sent).toHaveLength(1);
    expect(of('state')).toHaveLength(1);
    expect(of('history')).toHaveLength(1);
  });

  it('joins again without since when no state was received, and plays only on the first state', async () => {
    const { client, timers, of } = await fakeClient();
    last().drop(1006);
    timers.fire();
    let played: Promise<unknown> | undefined;
    client.on('reconnected', () => {
      played = client.play({ type: 'add', n: 1 });
    });
    last().welcome();
    const outcome = (played ?? Promise.resolve()).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(last().sent).toEqual([{ type: 'hello', room: ROOM, token: SECRET }]);
    expect(await outcome).toMatchObject({ code: 'no_state' });
    last().receive(state(1));
    expect(of('state').map((s) => (s as { version: number }).version)).toEqual([1]);
    expect(client.state?.version).toBe(1);
    const next = client.play({ type: 'add', n: 1 });
    expect(last().sent).toEqual([
      { type: 'hello', room: ROOM, token: SECRET },
      { type: 'action', version: 1, action: { type: 'add', n: 1 } },
    ]);
    last().receive(state(2));
    expect((await next).version).toBe(2);
  });
});

describe('review fixes', () => {
  const room = (phase: string) => ({ type: 'room', room: { phase } });

  it('does not hold the states of a new match when the room came back to the lobby', async () => {
    const { timers, of } = await fakeClient();
    last().receive(state(3));
    last().drop(1006);
    timers.fire();
    last().welcome();
    last().receive(room('lobby'));
    last().receive(state(1));
    last().receive(state(2));
    expect(of('state').map((s) => (s as { version: number }).version)).toEqual([3, 1, 2]);
    expect(last().sent).toHaveLength(1);
  });

  it('ends the catch-up when the room goes back to the lobby meanwhile', async () => {
    const { timers, of } = await fakeClient();
    last().receive(state(3));
    last().drop(1006);
    timers.fire();
    last().welcome();
    last().receive(room('playing'));
    last().receive(state(5));
    expect(of('state')).toHaveLength(1);
    last().receive(room('lobby'));
    expect(of('state')).toHaveLength(2);
  });

  it('asks since the version of the last state, also after a rematch restarted the versions', async () => {
    const { timers } = await fakeClient();
    last().receive(state(40));
    last().receive(state(3));
    last().drop(1006);
    timers.fire();
    last().open();
    expect(last().sent[0]).toMatchObject({ since: 3 });
  });

  it('forgets the token when the room is closed', async () => {
    const { store, of } = await fakeClient();
    last().drop(1008, 'room_closed');
    expect(store.get(ROOM)).toBeUndefined();
    expect(of('close')).toEqual([{ code: 1008, reason: 'room_closed' }]);
  });
});

describe('the token stays secret', () => {
  it('appears in no URL, error, log or event, only in the hello', async () => {
    const out: unknown[] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void out.push(args));
    }
    const { timers, events } = await fakeClient({ reconnect: { maxAttempts: 2 } });
    last().drop(1006);
    timers.fire();
    last().open();
    last().drop(1006);
    timers.fire();
    last().open();
    last().receive({ type: 'error', code: 'bad_token', message: 'The token is not valid.' });
    const pending = connect({ url: 'ws://x', room: ROOM, token: SECRET, WebSocket: FakeSocket });
    last().open();
    last().receive({ type: 'error', code: 'bad_token', message: 'The token is not valid.' });
    const error = (await pending.catch((e: unknown) => e)) as ClientError;
    expect(error).toBeInstanceOf(ClientError);
    expect(error.message).not.toContain(SECRET);
    expect(JSON.stringify(out)).not.toContain(SECRET);
    expect(JSON.stringify(events)).not.toContain(SECRET);
    for (const socket of FakeSocket.all) expect(socket.url).not.toContain(SECRET);
    const hellos = FakeSocket.all.flatMap((socket) => socket.sent);
    expect(hellos.filter((m) => JSON.stringify(m).includes(SECRET))).toHaveLength(3);
  });
});

describe('close() from a listener', () => {
  it('arms no wait and opens no socket when a reconnecting listener closes', async () => {
    const { client, timers } = await fakeClient();
    const closing = vi.fn(() => {
      client.close();
    });
    client.on('reconnecting', closing);
    last().drop(1006);
    const armed = [...timers.waiting.values()];
    for (const { fn } of armed) fn();
    for (const socket of FakeSocket.all.slice(1)) socket.open();
    expect(FakeSocket.all).toHaveLength(1);
    // The first hello went out before any token existed.
    expect(FakeSocket.all.flatMap((s) => s.sent)).toEqual([{ type: 'hello', room: ROOM }]);
    expect(armed).toEqual([]);
    expect(closing).toHaveBeenCalledTimes(1);
    expect(closing).toHaveBeenCalledWith({ attempt: 1, delayMs: 500 });
  });

  it('does not emit reconnected when a seat listener closes during a reconnection', async () => {
    const { client, timers } = await fakeClient({}, { seat: 2, token: SECRET });
    const closing = vi.fn(() => {
      client.close();
    });
    client.on('seat', closing);
    last().drop(1006);
    timers.fire();
    last().welcome({ seat: 0 });
    const reconnected = vi.fn();
    client.on('reconnected', reconnected);
    expect(reconnected).not.toHaveBeenCalled();
    expect(closing).toHaveBeenCalledTimes(1);
    expect(closing).toHaveBeenCalledWith({ seat: 0 });
  });

  it('does not hand a held state to a late listener when a state listener closes', async () => {
    const { client, timers } = await fakeClient();
    last().receive(state(3));
    const closedOn: number[] = [];
    client.on('state', (value) => {
      const { version } = value as { version: number };
      if (version === 6) {
        closedOn.push(version);
        client.close();
      }
    });
    last().drop(1006);
    timers.fire();
    last().welcome();
    expect(last().sent[0]).toMatchObject({ type: 'hello', since: 3 });
    last().receive(state(6));
    last().receive(state(7));
    last().receive({ type: 'history', entries: [entry(4), entry(5), entry(6)], next: null });
    const late = vi.fn();
    client.on('state', late);
    expect(late).not.toHaveBeenCalled();
    expect(closedOn).toEqual([6]);
  });

  it('opens no socket when a wait that could not be cancelled fires after close()', async () => {
    const { client, timers } = await fakeClient({ clearTimeout: () => undefined });
    last().drop(1006);
    client.close();
    timers.fire();
    for (const socket of FakeSocket.all.slice(1)) socket.open();
    expect(FakeSocket.all).toHaveLength(1);
    // The first hello went out before any token existed.
    expect(FakeSocket.all.flatMap((s) => s.sent)).toEqual([{ type: 'hello', room: ROOM }]);
  });

  it('hands the held values to a first listener only until it closes', async () => {
    freshSockets();
    const pending = connect({
      url: 'ws://x',
      room: ROOM,
      WebSocket: FakeSocket,
      tokenStore: memoryTokenStore(),
    });
    last().welcome();
    const client = await pending;
    last().receive(state(1));
    last().receive(state(2));
    const seen: number[] = [];
    const closing = vi.fn((value: unknown) => {
      seen.push((value as { version: number }).version);
      client.close();
    });
    client.on('state', closing);
    expect(seen).toEqual([1]);
    expect(closing).toHaveBeenCalledTimes(1);
  });

  it('calls no other listener of the same event once a listener closes', async () => {
    const { client } = await fakeClient();
    const closing = vi.fn(() => {
      client.close();
    });
    const after = vi.fn();
    client.on('state', closing);
    client.on('state', after);
    last().receive(state(1));
    expect(closing).toHaveBeenCalledTimes(1);
    expect(after).not.toHaveBeenCalled();
  });

  it('asks for no more history when a history listener closes', async () => {
    const { client, timers } = await fakeClient();
    last().receive(state(3));
    const closing = vi.fn(() => {
      client.close();
    });
    client.on('history', closing);
    last().drop(1006);
    timers.fire();
    last().welcome();
    last().receive(state(9));
    last().receive({ type: 'history', entries: [entry(4), entry(5)], next: 6 });
    expect(closing).toHaveBeenCalledTimes(1);
    expect(last().sent).toEqual([{ type: 'hello', room: ROOM, token: SECRET, since: 3 }]);
    expect(last().closedWith).toBe(1000);
  });

  it('keeps client.state on the version a listener closed on, at the end of a catch-up', async () => {
    const { client, timers } = await fakeClient();
    last().receive(state(3));
    const closing = vi.fn((value: unknown) => {
      if ((value as { version: number }).version === 6) client.close();
    });
    client.on('state', closing);
    last().drop(1006);
    timers.fire();
    last().welcome();
    last().receive(state(6));
    last().receive(state(7));
    last().receive({ type: 'history', entries: [entry(4), entry(5), entry(6)], next: null });
    expect(closing).toHaveBeenCalledWith(expect.objectContaining({ version: 6 }));
    expect(client.state?.version).toBe(6);
  });

  it('sends no hello from a socket closed while it was connecting', async () => {
    const { client, timers } = await fakeClient();
    last().drop(1006);
    timers.fire();
    expect(FakeSocket.all).toHaveLength(2);
    const second = last();
    expect(second.sent).toEqual([]);
    client.close();
    expect(second.closedWith).toBe(1000);
    second.open();
    expect(second.sent).toEqual([]);
  });

  it('keeps client.room unset when a state listener closes as a lobby ends the catch-up', async () => {
    const { client, timers } = await fakeClient();
    last().receive(state(3));
    const closing = vi.fn((value: unknown) => {
      if ((value as { version: number }).version === 5) client.close();
    });
    client.on('state', closing);
    last().drop(1006);
    timers.fire();
    last().welcome();
    last().receive(state(5));
    last().receive({ type: 'room', room: { phase: 'lobby' } });
    expect(closing).toHaveBeenCalledTimes(1);
    expect(closing).toHaveBeenCalledWith(expect.objectContaining({ version: 5 }));
    expect(client.room).toBeNull();
  });
});

/* ----- Against a real runtime ----- */

/** A raw player: a socket that keeps what it receives. */
async function rawPlayer(url: string, hello: object) {
  const ws = new WebSocket(url);
  const received: ServerMessage[] = [];
  ws.on('message', (data: Buffer) =>
    received.push(JSON.parse(data.toString('utf8')) as ServerMessage),
  );
  await new Promise((resolve) => ws.once('open', resolve));
  ws.send(JSON.stringify(hello));
  cleanup.push(() => {
    ws.close();
  });
  const waitFor = async <T extends ServerMessage['type']>(
    type: T,
    test: (m: Extract<ServerMessage, { type: T }>) => boolean = () => true,
  ): Promise<Extract<ServerMessage, { type: T }>> => {
    for (let i = 0; i < 300; i++) {
      const found = received.find(
        (m) => m.type === type && test(m as Extract<ServerMessage, { type: T }>),
      );
      if (found !== undefined) return found as Extract<ServerMessage, { type: T }>;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`no ${type}`);
  };
  return {
    ws,
    received,
    waitFor,
    send: (m: object) => {
      ws.send(JSON.stringify(m));
    },
  };
}

/** A runtime and its server, which can be stopped and started again over the same storage. */
function platform(storage: Storage = memoryStorage()) {
  let port = 0;
  let stop: (() => Promise<void>) | undefined;
  const start = async () => {
    const runtime = createRuntime({
      game: counter,
      storage,
      room: { spectators: 2, provisional: 'everyone' },
      log: () => undefined,
    });
    await runtime.start();
    const route = createRoomHandler(runtime, { log: () => undefined });
    const server: Server = createServer((req, res) => {
      if (req.url === '/rooms') void route(req, res);
      else res.writeHead(404).end();
    });
    const transport = attachWebSocket(server, runtime);
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
    stop = async () => {
      await runtime.close();
      await transport.close();
      await new Promise<void>((resolve) =>
        server.close(() => {
          resolve();
        }),
      );
      stop = undefined;
    };
  };
  cleanup.push(async () => {
    await stop?.();
  });
  return {
    start,
    stop: async () => stop?.(),
    get http() {
      return `http://127.0.0.1:${String(port)}`;
    },
    get ws() {
      return `ws://127.0.0.1:${String(port)}/ws`;
    },
  };
}

function track(client: Client) {
  const events: { event: string; value: unknown }[] = [];
  for (const event of [
    'room',
    'state',
    'history',
    'error',
    'close',
    'reconnecting',
    'reconnected',
  ] as const) {
    client.on(event, (value: unknown) => events.push({ event, value }));
  }
  const waitFor = async (event: string, count = 1): Promise<void> => {
    for (let i = 0; i < 400; i++) {
      if (events.filter((e) => e.event === event).length >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`no ${event} event`);
  };
  const of = (event: string) => events.filter((e) => e.event === event).map((e) => e.value);
  return { events, waitFor, of };
}

describe('against a real runtime', () => {
  it('a seat cut for 3 moves gets the 3 views missed, in order and without repeats', async () => {
    const p = platform();
    await p.start();
    const { roomId, token } = await createRoom(p.http);
    const host = await rawPlayer(p.ws, { type: 'hello', room: roomId, token });
    await host.waitFor('welcome');
    const sockets: InstanceType<typeof WebSocket>[] = [];
    class Spy extends WebSocket {
      constructor(url: string) {
        super(url);
        sockets.push(this);
      }
    }
    const timers = fakeTimers();
    const store = memoryTokenStore();
    const guest = await connect({
      url: p.ws,
      room: roomId,
      WebSocket: Spy,
      tokenStore: store,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
    });
    cleanup.push(() => {
      guest.close();
    });
    expect(guest.seat).toBe(1);
    expect(store.get(roomId)).toBe(guest.token);
    const seen = track(guest);
    host.send({ type: 'start' });
    await seen.waitFor('state');
    const first = seen.of('state')[0] as { version: number };

    sockets[0]?.terminate();
    await seen.waitFor('reconnecting');
    let version = (await host.waitFor('state')).version;
    for (let n = 1; n <= 3; n++) {
      host.send({ type: 'action', version, action: { type: 'add', n: 1 } });
      version = (await host.waitFor('state', (m) => m.version > version)).version;
    }
    timers.fire();
    await seen.waitFor('state', 2);
    await seen.waitFor('reconnected');

    const entries = seen
      .of('history')
      .flatMap((h) => (h as Extract<ServerMessage, { type: 'history' }>).entries);
    expect(entries.map((e) => (e.view as { total: number }).total)).toEqual([1, 2, 3]);
    const versions = entries.map((e) => e.version);
    expect(versions).toEqual([...versions].sort((a, b) => a - b));
    expect(new Set(versions).size).toBe(3);
    expect(versions[0]).toBeGreaterThan(first.version);
    const current = seen.of('state')[1] as { version: number; view: { total: number } };
    expect(current.view.total).toBe(3);
    expect(current.version).toBe(versions[2]);
    const order = seen.events.map((e) => e.event).filter((e) => e === 'history' || e === 'state');
    expect(order).toEqual(['state', 'history', 'state']);
  });

  it('takes the same seat back and gets the current state after the runtime restarts', async () => {
    const p = platform(memoryStorage());
    await p.start();
    const { roomId, token } = await createRoom(p.http);
    const host = await rawPlayer(p.ws, { type: 'hello', room: roomId, token });
    await host.waitFor('welcome');
    const store = memoryTokenStore();
    const guest = await connect({
      url: p.ws,
      room: roomId,
      WebSocket,
      tokenStore: store,
      reconnect: { initialDelayMs: 20, maxDelayMs: 40 },
    });
    cleanup.push(() => {
      guest.close();
    });
    const seen = track(guest);
    host.send({ type: 'start' });
    await seen.waitFor('state');
    const started = await host.waitFor('state');
    host.send({ type: 'action', version: started.version, action: { type: 'add', n: 1 } });
    await seen.waitFor('state', 2);
    expect((seen.of('state')[1] as { view: { total: number } }).view.total).toBe(1);

    await p.stop();
    await seen.waitFor('reconnecting');
    await p.start();
    await seen.waitFor('reconnected');
    await seen.waitFor('state', 3);
    const states = seen.of('state') as { version: number; view: { total: number } }[];
    expect(states.at(-1)?.view.total).toBe(1);
    expect(guest.seat).toBe(1);
    expect(seen.of('close')).toEqual([]);
    expect(store.get(roomId)).toBe(guest.token);
    const rooms = seen.of('room') as Extract<ServerMessage, { type: 'room' }>[];
    expect(rooms.at(-1)?.room.phase).toBe('playing');
  });
});
