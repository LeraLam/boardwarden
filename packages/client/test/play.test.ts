import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createRuntime, memoryStorage, type ServerMessage } from '@boardwarden/server';
import { attachWebSocket, createRoomHandler } from '@boardwarden/server/ws';
import { counter } from '../../core/test/fixtures/counter.js';
import {
  ClientError,
  connect,
  createRoom,
  memoryTokenStore,
  type Client,
  type WebSocketLike,
} from '../src/index.js';

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

/** A WebSocket the test drives by hand. */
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
    // Nothing to close.
  }
  receive(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

const last = (): FakeSocket => FakeSocket.all[FakeSocket.all.length - 1] ?? new FakeSocket('');

const stateOf = (version: number, extra: object = {}) => ({
  type: 'state',
  version,
  view: { total: version },
  awaiting: [{ seat: 1, kind: 'play' }],
  legal: [{ type: 'pass' }],
  canUndo: false,
  result: { status: 'playing' },
  ...extra,
});

async function fake(reconnect: false | object = false) {
  FakeSocket.all = [];
  const pending = connect({
    url: 'ws://example.test/ws',
    room: 'R'.repeat(22),
    WebSocket: FakeSocket,
    tokenStore: memoryTokenStore(),
    reconnect,
    setTimeout: () => 0,
    clearTimeout: () => undefined,
  });
  last().onopen?.();
  last().receive({ type: 'welcome', protocol: 1, seat: 1, token: 'T'.repeat(22) });
  const client = await pending;
  const socket = last();
  const sentActions = () => socket.sent.filter((m) => m.type !== 'hello');
  return { client, socket, sentActions };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('client.state', () => {
  it('is null before the first state, then holds the last state received', async () => {
    const { client, socket } = await fake();
    expect(client.state).toBeNull();
    socket.receive(stateOf(2, { canUndo: true }));
    expect(client.state).toEqual({
      version: 2,
      view: { total: 2 },
      awaiting: [{ seat: 1, kind: 'play' }],
      legal: [{ type: 'pass' }],
      canUndo: true,
      result: { status: 'playing' },
    });
  });
});

describe('play and undo', () => {
  it('play sends the version of the last state and resolves on the next state', async () => {
    const { client, socket, sentActions } = await fake();
    socket.receive(stateOf(2));
    const done = client.play({ type: 'pass' });
    expect(sentActions()).toEqual([{ type: 'action', version: 2, action: { type: 'pass' } }]);
    socket.receive(stateOf(3));
    expect((await done).version).toBe(3);
    expect(client.state?.version).toBe(3);
  });

  it('undo sends { type: undo, version } and resolves on the next state', async () => {
    const { client, socket, sentActions } = await fake();
    socket.receive(stateOf(4, { canUndo: true }));
    const done = client.undo();
    expect(sentActions()).toEqual([{ type: 'undo', version: 4 }]);
    socket.receive(stateOf(5));
    expect((await done).version).toBe(5);
  });

  it('rejects with the code of an error, and a later play works', async () => {
    const { client, socket, sentActions } = await fake();
    socket.receive(stateOf(2));
    const refused = client.play({ type: 'nope' }).catch((e: unknown) => e);
    socket.receive({ type: 'error', code: 'illegal_action', message: 'x' });
    const error = (await refused) as ClientError;
    expect(error).toBeInstanceOf(ClientError);
    expect(error.code).toBe('illegal_action');
    const again = client.play({ type: 'pass' });
    expect(sentActions()).toHaveLength(2);
    socket.receive(stateOf(3));
    await again;
  });

  it('accepts a version that jumps (2 then 5) and sends the next move with 5', async () => {
    const { client, socket, sentActions } = await fake();
    socket.receive(stateOf(2));
    const first = client.play({ type: 'pass' });
    socket.receive(stateOf(5));
    await first;
    const second = client.play({ type: 'pass' });
    expect(sentActions()[1]).toEqual({ type: 'action', version: 5, action: { type: 'pass' } });
    socket.receive(stateOf(6));
    await second;
  });

  it('rejects with the local code busy, sending nothing, while a move is in flight', async () => {
    const { client, socket, sentActions } = await fake();
    socket.receive(stateOf(2));
    const first = client.play({ type: 'pass' });
    for (const second of [client.play({ type: 'pass' }), client.undo()]) {
      const error = (await second.catch((e: unknown) => e)) as ClientError;
      expect(error).toBeInstanceOf(ClientError);
      expect(error.code).toBe('busy');
    }
    expect(sentActions()).toHaveLength(1);
    socket.receive(stateOf(3));
    await first;
  });

  it('rejects with no_state before the first state, sending nothing', async () => {
    const { client, sentActions } = await fake();
    const error = (await client.play({ type: 'pass' }).catch((e: unknown) => e)) as ClientError;
    expect(error.code).toBe('no_state');
    expect(sentActions()).toEqual([]);
  });

  it('on stale_version sends nothing by itself, rejects, and exposes the state the server sent', async () => {
    const { client, socket, sentActions } = await fake();
    socket.receive(stateOf(2));
    const refused = client.play({ type: 'pass' }).catch((e: unknown) => e);
    socket.receive({ type: 'error', code: 'stale_version', message: 'x' });
    await settle();
    // The rejection waits for the state that follows, so a retry never reuses the old version.
    expect(client.state?.version).toBe(2);
    socket.receive(stateOf(7));
    const error = (await refused) as ClientError;
    expect(error.code).toBe('stale_version');
    expect(client.state?.version).toBe(7);
    expect(sentActions()).toHaveLength(1);
  });

  it('rejects with disconnected, queueing nothing, while the connection is lost', async () => {
    const { client, socket, sentActions } = await fake({ initialDelayMs: 100 });
    socket.receive(stateOf(2));
    socket.onclose?.({ code: 1006, reason: '' });
    const error = (await client.play({ type: 'pass' }).catch((e: unknown) => e)) as ClientError;
    expect(error.code).toBe('disconnected');
    const undo = (await client.undo().catch((e: unknown) => e)) as ClientError;
    expect(undo.code).toBe('disconnected');
    // Nothing was queued or sent on the lost connection.
    expect(sentActions()).toEqual([]);
  });

  it('rejects a move in flight with disconnected when the connection is lost', async () => {
    const { client, socket } = await fake({ initialDelayMs: 100 });
    socket.receive(stateOf(2));
    const inFlight = client.play({ type: 'pass' }).catch((e: unknown) => e);
    socket.onclose?.({ code: 1006, reason: '' });
    expect(((await inFlight) as ClientError).code).toBe('disconnected');
  });

  it('rejects with disconnected after close(), sending nothing', async () => {
    const { client, socket, sentActions } = await fake();
    socket.receive(stateOf(2));
    client.close();
    const error = (await client.play({ type: 'pass' }).catch((e: unknown) => e)) as ClientError;
    expect(error.code).toBe('disconnected');
    expect(sentActions()).toEqual([]);
  });
});

/* ----- Against a real runtime ----- */

async function deploy(): Promise<{ http: string; ws: string }> {
  const runtime = createRuntime({
    game: counter,
    storage: memoryStorage(),
    room: { spectators: 2 },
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

/** The host starts the match through a raw socket (room commands are not in the client yet). */
async function startMatch(url: string, room: string, token: string): Promise<void> {
  const ws = new WebSocket(url);
  await new Promise((resolve) => ws.once('open', resolve));
  const state = new Promise<void>((resolve) => {
    ws.on('message', (data: Buffer) => {
      if ((JSON.parse(data.toString('utf8')) as ServerMessage).type === 'state') resolve();
    });
  });
  ws.send(JSON.stringify({ type: 'hello', room, token }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  ws.send(JSON.stringify({ type: 'start' }));
  await state;
  await new Promise<void>((resolve) => {
    ws.once('close', () => {
      resolve();
    });
    ws.close();
  });
}

async function until(test: () => boolean): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (test()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('condition not reached');
}

interface Counter {
  readonly total: number;
}

describe('against a real runtime', () => {
  it('two seats play a whole counter match to the end with the client alone', async () => {
    const p = await deploy();
    const { roomId, token } = await createRoom(p.http);
    // The guest takes seat 1 while the lobby is open, then the host starts the match.
    const guest = await connect<Counter>({
      url: p.ws,
      room: roomId,
      WebSocket,
      tokenStore: memoryTokenStore(),
    });
    await startMatch(p.ws, roomId, token);
    const host = await connect<Counter>({
      url: p.ws,
      room: roomId,
      token,
      WebSocket,
      tokenStore: memoryTokenStore(),
    });
    cleanup.push(() => {
      host.close();
      guest.close();
    });
    expect(guest.seat).toBe(1);
    const players = [host, guest];
    await until(() => players.every((c) => c.state !== null));

    for (let step = 0; step < 40; step++) {
      await until(
        () =>
          players.some((c) => (c.state?.legal.length ?? 0) > 0) ||
          players.every((c) => c.state?.result.status === 'over'),
      );
      const mover = players.find((c) => (c.state?.legal.length ?? 0) > 0);
      if (mover === undefined) break;
      const adding = step % 2 === 0;
      await mover.play(adding ? { type: 'add', n: 2 } : { type: 'pass' });
    }

    await until(() => players.every((c) => c.state?.result.status === 'over'));
    for (const c of players) expect(c.state?.legal).toEqual([]);
    expect(host.state?.view.total).toBeGreaterThanOrEqual(10);
  });

  it('stale_version on a real server: nothing is resent, the play rejects, the state is the server one', async () => {
    const p = await deploy();
    const { roomId, token } = await createRoom(p.http);
    // The guest's connection delays the `state` messages (a busy page) until `release()`: the
    // seat's view changes on the server between the choice of the move and its sending.
    const gate: { held: string[] | null } = { held: null };
    let deliver: ((text: string) => void) | undefined;
    const sent: string[] = [];
    class Gated implements WebSocketLike {
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: unknown }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: ((event: { code: number; reason: string }) => void) | null = null;
      readonly inner: WebSocket;
      constructor(url: string) {
        this.inner = new WebSocket(url);
        deliver = (text) => this.onmessage?.({ data: text });
        this.inner.on('open', () => this.onopen?.());
        this.inner.on('message', (data: Buffer) => {
          const text = data.toString('utf8');
          if (gate.held !== null && text.includes('"type":"state"')) gate.held.push(text);
          else this.onmessage?.({ data: text });
        });
        this.inner.on('close', (code: number, reason: Buffer) =>
          this.onclose?.({ code, reason: reason.toString('utf8') }),
        );
      }
      send(data: string): void {
        sent.push(data);
        this.inner.send(data);
      }
      close(code?: number): void {
        this.inner.close(code);
      }
    }
    const takeHeld = (): string[] => {
      const taken = gate.held ?? [];
      gate.held = null;
      return taken;
    };
    const guest = await connect<Counter>({
      url: p.ws,
      room: roomId,
      WebSocket: Gated,
      tokenStore: memoryTokenStore(),
    });
    await startMatch(p.ws, roomId, token);
    const host = await connect<Counter>({
      url: p.ws,
      room: roomId,
      token,
      WebSocket,
      tokenStore: memoryTokenStore(),
    });
    cleanup.push(() => {
      host.close();
      guest.close();
    });
    await until(() => guest.state !== null && host.state !== null);
    const seen = guest.state?.version ?? -1;

    gate.held = [];
    // A `pass` is final, so the guest is shown it at once (an `add` stays the author's until then).
    await host.play({ type: 'pass' });
    await until(() => (gate.held?.length ?? 0) === 1);
    expect(guest.state?.version).toBe(seen);

    const refused = guest.play({ type: 'pass' }).catch((e: unknown) => e);
    // The server refuses the old version and sends the state again: two states are held now.
    await until(() => (gate.held?.length ?? 0) === 2);
    expect(sent.filter((m) => m.includes('"action"'))).toHaveLength(1);
    const queued = takeHeld();
    for (const text of queued) deliver?.(text);

    const error = (await refused) as ClientError;
    expect(error).toBeInstanceOf(ClientError);
    expect(error.code).toBe('stale_version');
    expect(guest.state?.version).toBe(
      (JSON.parse(queued[0] ?? '{}') as { version: number }).version,
    );
    expect(guest.state?.view.total).toBe(0);
    // Still one `action` on the wire: the client never resent anything by itself.
    expect(sent.filter((m) => m.includes('"action"'))).toHaveLength(1);
  });
});

export type { Client };
