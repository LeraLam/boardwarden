import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createRuntime, memoryStorage, type ServerMessage } from '@boardwarden/server';
import { attachWebSocket, createRoomHandler } from '@boardwarden/server/ws';
import { counter } from '../../core/test/fixtures/counter.js';
import { ClientError, connect, createRoom, type Client } from '../src/index.js';

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

/** A real runtime of `counter` behind an HTTP server on 127.0.0.1, on an ephemeral port. */
async function deploy(): Promise<{ http: string; ws: string }> {
  const runtime = createRuntime({
    game: counter,
    storage: memoryStorage(),
    room: { spectators: 2 },
    log: () => undefined,
  });
  await runtime.start();
  const createRoomRoute = createRoomHandler(runtime, { log: () => undefined });
  const server: Server = createServer((req, res) => {
    if (req.url === '/rooms') void createRoomRoute(req, res);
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

/** Collects the events of `client` and lets a test wait for the next one of a kind. */
function record(client: Client) {
  const events: { event: string; value: unknown }[] = [];
  for (const event of ['room', 'state', 'history', 'error', 'close'] as const) {
    client.on(event, (value: unknown) => events.push({ event, value }));
  }
  const waitFor = async (event: string): Promise<unknown> => {
    for (let i = 0; i < 200; i++) {
      const found = events.find((e) => e.event === event);
      if (found !== undefined) return found.value;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`no ${event} event`);
  };
  return { events, waitFor };
}

describe('createRoom', () => {
  it('creates a room and returns its id and the host token', async () => {
    const { http } = await deploy();
    const created = await createRoom(http);
    expect(created.roomId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(typeof created.token).toBe('string');
  });

  it('accepts options, and rejects with the HTTP status and the error of the response', async () => {
    const { http } = await deploy();
    const error = await createRoom(http, { options: { bogus: true } }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ClientError);
    expect((error as ClientError).status).toBe(400);
    expect((error as ClientError).message).toBe(
      'The options are not valid for this game. Send valid options.',
    );
  });

  it('rejects with the status on a 4xx without a JSON body', async () => {
    const { http } = await deploy();
    const error = await createRoom(`${http}/nowhere`).catch((e: unknown) => e);
    expect((error as ClientError).status).toBe(404);
  });

  it('ignores a trailing slash of the base URL', async () => {
    const { http } = await deploy();
    await expect(createRoom(`${http}/`)).resolves.toHaveProperty('roomId');
  });
});

describe('connect', () => {
  it('joins with the host token and resolves on welcome', async () => {
    const { http, ws } = await deploy();
    const { roomId, token } = await createRoom(http);
    const client = await connect({ url: ws, room: roomId, token, WebSocket });
    cleanup.push(() => {
      client.close();
    });
    expect(client.seat).toBe(0);
    expect(client.token).toBeUndefined();
  });

  it('takes a free seat and gets a token; spectators get none', async () => {
    const { http, ws } = await deploy();
    const { roomId, token } = await createRoom(http);
    const host = await connect({ url: ws, room: roomId, token, WebSocket });
    const guest = await connect({ url: ws, room: roomId, WebSocket });
    const watcher = await connect({ url: ws, room: roomId, spectator: true, WebSocket });
    cleanup.push(
      () => {
        host.close();
      },
      () => {
        guest.close();
      },
      () => {
        watcher.close();
      },
    );
    expect(guest.seat).toBe(1);
    expect(typeof guest.token).toBe('string');
    expect(watcher.seat).toBe('spectator');
    expect(watcher.token).toBeUndefined();
  });

  it('uses the global WebSocket when none is given', async () => {
    const { http, ws } = await deploy();
    const { roomId, token } = await createRoom(http);
    const client = await connect({ url: ws, room: roomId, token });
    cleanup.push(() => {
      client.close();
    });
    expect(client.seat).toBe(0);
  });

  it('emits one typed event per server message', async () => {
    const { http, ws } = await deploy();
    const { roomId, token } = await createRoom(http);
    const host = await connect({ url: ws, room: roomId, token, WebSocket });
    const seen = record(host);
    cleanup.push(() => {
      host.close();
    });
    const room = (await seen.waitFor('room')) as Extract<ServerMessage, { type: 'room' }>;
    expect(room.type).toBe('room');
    expect(room.room.phase).toBe('lobby');
  });

  it('rejects with the code room_not_found for an unknown room', async () => {
    const { ws } = await deploy();
    const error = await connect({ url: ws, room: 'A'.repeat(22), WebSocket }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ClientError);
    expect((error as ClientError).code).toBe('room_not_found');
  });

  it('rejects with the code bad_token for a wrong token', async () => {
    const { http, ws } = await deploy();
    const { roomId } = await createRoom(http);
    const error = await connect({
      url: ws,
      room: roomId,
      token: 'B'.repeat(43),
      WebSocket,
    }).catch((e: unknown) => e);
    expect((error as ClientError).code).toBe('bad_token');
  });

  it('rejects when the connection cannot be opened', async () => {
    const error = await connect({
      url: 'ws://127.0.0.1:1/ws',
      room: 'A'.repeat(22),
      WebSocket,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ClientError);
    expect((error as ClientError).code).toBeUndefined();
  });

  it('emits close with the code and the reason when the server closes', async () => {
    const { http, ws } = await deploy();
    const { roomId, token } = await createRoom(http);
    const first = await connect({ url: ws, room: roomId, token, WebSocket });
    const seen = record(first);
    // The same token again takes the seat over: the first connection is closed as replaced.
    const second = await connect({ url: ws, room: roomId, token, WebSocket });
    cleanup.push(() => {
      second.close();
    });
    expect(await seen.waitFor('close')).toEqual({ code: 1008, reason: 'replaced' });
  });

  it('close() closes with 1000 and no event follows', async () => {
    const { http, ws } = await deploy();
    const { roomId, token } = await createRoom(http);
    const closes: number[] = [];
    // Resolved by the close of the socket, however long the closing handshake takes. The client's
    // own `close` handler runs in the same dispatch, so its events are all in once this resolves.
    let socketClosed: () => void = () => undefined;
    const closed = new Promise<void>((resolve) => {
      socketClosed = resolve;
    });
    const sockets: InstanceType<typeof WebSocket>[] = [];
    class Spy extends WebSocket {
      constructor(url: string) {
        super(url);
        sockets.push(this);
        this.on('close', (code: number) => {
          closes.push(code);
          socketClosed();
        });
      }
    }
    const client = await connect({ url: ws, room: roomId, token, WebSocket: Spy });
    const seen = record(client);
    client.close();
    await closed;
    expect(closes).toEqual([1000]);
    expect(seen.events.filter((e) => e.event === 'close')).toEqual([]);
    client.close();
  });

  it('stops delivering an event once its listener is removed', async () => {
    const { http, ws } = await deploy();
    const { roomId, token } = await createRoom(http);
    const client = await connect({ url: ws, room: roomId, token, WebSocket });
    cleanup.push(() => {
      client.close();
    });
    const kept: unknown[] = [];
    const removed: unknown[] = [];
    client.on('room', (m) => kept.push(m));
    const off = client.on('room', (m) => removed.push(m));
    off();
    // A guest sits down: the room changes, and the host is sent the new room.
    const guest = await connect({ url: ws, room: roomId, WebSocket });
    cleanup.push(() => {
      guest.close();
    });
    for (let i = 0; i < 100 && kept.length < 2; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(kept.length).toBeGreaterThanOrEqual(2);
    expect(removed).toEqual([]);
  });

  it('keeps the messages that come before a listener, for the first listener of the event', async () => {
    const { http, ws } = await deploy();
    const { roomId, token } = await createRoom(http);
    const client = await connect({ url: ws, room: roomId, token, WebSocket });
    // `client.room` is set as the `room` arrives, while no listener of `room` exists yet.
    await vi.waitFor(() => {
      expect(client.room).not.toBeNull();
    });
    const got: unknown[] = [];
    client.on('room', (m) => got.push(m));
    expect(got).toEqual([{ type: 'room', room: client.room }]);
    client.close();
  });
});

describe('edge cases', () => {
  it('rejects createRoom when the answer is not a room', async () => {
    const ok = (body: string) => () => Promise.resolve(new Response(body, { status: 201 }));
    await expect(createRoom('http://x', { fetch: ok('{}') })).rejects.toThrow(ClientError);
    await expect(createRoom('http://x', { fetch: ok('nope') })).rejects.toThrow(
      'The server did not answer with a room.',
    );
  });

  it('rejects when no WebSocket is available', async () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
    Object.defineProperty(globalThis, 'WebSocket', { value: undefined, configurable: true });
    try {
      await expect(connect({ url: 'ws://x', room: 'r' })).rejects.toThrow('No WebSocket');
    } finally {
      if (saved !== undefined) Object.defineProperty(globalThis, 'WebSocket', saved);
    }
  });

  it('rejects when the constructor refuses the address', async () => {
    await expect(connect({ url: 'not a url', room: 'r', WebSocket })).rejects.toThrow(
      'The WebSocket address is not valid.',
    );
  });

  it('ignores messages that are not JSON text', async () => {
    const { WebSocketServer } = await import('ws');
    const raw = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    cleanup.push(
      () =>
        new Promise<void>((resolve) => {
          raw.close(() => {
            resolve();
          });
        }),
    );
    await new Promise((resolve) => raw.once('listening', resolve));
    raw.on('connection', (socket) => {
      socket.on('message', () => {
        socket.send('not json');
        socket.send(Buffer.from('binary'));
        socket.send(JSON.stringify({ type: 'welcome', protocol: 1, seat: 0 }));
        socket.send('not json');
        socket.send(JSON.stringify({ type: 'diff' }));
      });
    });
    const { port } = raw.address() as AddressInfo;
    const client = await connect({
      url: `ws://127.0.0.1:${String(port)}`,
      room: 'r',
      WebSocket,
    });
    expect(client.seat).toBe(0);
    client.close();
  });
});
