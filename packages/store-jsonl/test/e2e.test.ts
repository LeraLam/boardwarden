import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  createRuntime,
  ERROR_TEXT,
  type ClientMessage,
  type LogEntry,
  type ServerMessage,
  type Storage,
} from '@boardwarden/server';
import { attachWebSocket, createRoomHandler } from '@boardwarden/server/ws';
import { counter } from '../../core/test/fixtures/counter.js';
import { jsonlStorage } from '../src/index.js';
import { removeTempDirs, tempDir } from './fixtures.js';

const ADD_2 = { type: 'add', n: 2 } as const;
const PASS = { type: 'pass' } as const;

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
  await removeTempDirs();
});

/** A promise and the function that settles it. */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * `storage`, whose next `appendLine` waits once `holdNext()` is called: `entered` settles when
 * that write begins, and the write goes on after `release()`.
 */
function holdable(storage: Storage) {
  let next: { entered: () => void; gate: Promise<void> } | null = null;
  return {
    storage: {
      ...storage,
      appendLine: async (...args: Parameters<Storage['appendLine']>) => {
        const held = next;
        next = null;
        if (held !== null) {
          held.entered();
          await held.gate;
        }
        return storage.appendLine(...args);
      },
    } satisfies Storage,
    holdNext() {
      const entered = deferred();
      const gate = deferred();
      next = { entered: entered.resolve, gate: gate.promise };
      return { entered: entered.promise, release: gate.resolve };
    },
  };
}

/**
 * A server as a host deploys it: a runtime of `counter` on `storage`, started, an HTTP server on
 * 127.0.0.1 (port 0) with `POST /rooms` and the WebSocket endpoint `/ws`.
 */
async function deploy(storage: Storage, logs: LogEntry[]) {
  const runtime = createRuntime({ game: counter, storage, log: (entry) => logs.push(entry) });
  const restored = await runtime.start();
  const createRoom = createRoomHandler(runtime, { log: (entry) => logs.push(entry) });
  const server = createServer((req, res) => {
    if (req.url === '/rooms') void createRoom(req, res);
    else res.writeHead(404).end();
  });
  const transport = attachWebSocket(server, runtime);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  let stopped: Promise<void> | null = null;
  /** The graceful stop of a redeploy: the runtime, then the transport, then the HTTP server. */
  const stop = (): Promise<void> =>
    (stopped ??= (async () => {
      await runtime.close();
      await transport.close();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    })());
  cleanup.push(stop);
  return {
    runtime,
    restored,
    stop,
    http: `http://127.0.0.1:${String(port)}`,
    ws: `ws://127.0.0.1:${String(port)}/ws`,
  };
}

/** A WebSocket client that reads the messages it receives one by one, in order. */
interface Client {
  send(message: ClientMessage): void;
  /** The next message received, waited for if need be. */
  next(): Promise<ServerMessage>;
  /** The next message, which must be of `type`. */
  take<T extends ServerMessage['type']>(type: T): Promise<Extract<ServerMessage, { type: T }>>;
  /** Settles with the close code and reason. */
  readonly closed: Promise<{ code: number; reason: string }>;
  /** The messages received and not taken yet. */
  readonly unread: readonly ServerMessage[];
}

function open(url: string): Promise<Client> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const unread: ServerMessage[] = [];
    const waiting: ((message: ServerMessage) => void)[] = [];
    const closed = new Promise<{ code: number; reason: string }>((done) => {
      socket.on('close', (code, reason) => {
        done({ code, reason: reason.toString() });
      });
    });
    socket.on('message', (data: Buffer) => {
      const message = JSON.parse(data.toString()) as ServerMessage;
      const waiter = waiting.shift();
      if (waiter === undefined) unread.push(message);
      else waiter(message);
    });
    socket.on('error', reject);
    const next = (): Promise<ServerMessage> => {
      const message = unread.shift();
      if (message !== undefined) return Promise.resolve(message);
      return new Promise((done) => waiting.push(done));
    };
    socket.on('open', () => {
      cleanup.push(() => {
        socket.terminate();
      });
      resolve({
        send: (message) => {
          socket.send(JSON.stringify(message));
        },
        next,
        async take(type) {
          const message = await next();
          expect(message.type).toBe(type);
          return message as Extract<ServerMessage, { type: typeof type }>;
        },
        closed,
        unread,
      });
    });
  });
}

/** What a seat of `counter` is shown, but its version. */
function shown(
  seat: number,
  view: { total: number; active: number; winner?: number },
  canUndo = false,
) {
  const playing = view.winner === undefined;
  return {
    type: 'state',
    view: { total: view.total, active: view.active, seats: 2, winner: view.winner ?? null },
    awaiting: playing ? [{ seat: view.active, kind: 'play' }] : [],
    legal: playing && seat === view.active ? [{ type: 'add', n: 1 }, ADD_2, PASS] : [],
    canUndo,
  };
}

/** Plays `action` for `client` at `version`, and checks the state each client then receives. */
async function play(
  client: Client,
  version: number,
  action: unknown,
  expected: readonly [Client, unknown][],
): Promise<void> {
  client.send({ type: 'action', version, action });
  for (const [to, state] of expected) expect(await to.next()).toMatchObject(state as object);
}

describe('a match over WebSocket, with a redeploy in the middle', () => {
  it('plays, stops cleanly during a move, restores the match and plays it to the end', async () => {
    const dir = await tempDir();
    const logs: LogEntry[] = [];
    const first = holdable(jsonlStorage({ dir, log: (entry) => logs.push(entry) }));
    const before = await deploy(first.storage, logs);
    expect(before.restored).toEqual({ restored: 0, stopped: [] });

    // The room is created over HTTP; the host joins with its token, the guest takes seat 1.
    const created = await fetch(`${before.http}/rooms`, { method: 'POST', body: '{}' });
    expect(created.status).toBe(201);
    const { roomId, token: hostToken } = (await created.json()) as {
      roomId: string;
      token: string;
    };
    const host = await open(before.ws);
    host.send({ type: 'hello', room: roomId, token: hostToken });
    expect(await host.take('welcome')).toEqual({ type: 'welcome', protocol: 1, seat: 0 });
    expect((await host.take('room')).room).toMatchObject({ phase: 'lobby', you: 0, host: 0 });
    const guest = await open(before.ws);
    guest.send({ type: 'hello', room: roomId });
    const welcome = await guest.take('welcome');
    expect(welcome).toMatchObject({ seat: 1, token: expect.any(String) as unknown });
    const guestToken = welcome.token ?? '';
    await guest.take('room');
    await host.take('room');

    host.send({ type: 'start' });
    for (const [client, seat] of [
      [host, 0],
      [guest, 1],
    ] as const) {
      expect((await client.take('room')).room).toMatchObject({ phase: 'playing', matchNo: 1 });
      expect(await client.next()).toMatchObject({
        ...shown(seat, { total: 0, active: 0 }),
        version: 0,
      });
    }

    // Each seat adds 2 then passes; an add is undoable, so only its author sees it at once.
    await play(host, 0, ADD_2, [
      [host, { ...shown(0, { total: 2, active: 0 }, true), version: 1 }],
    ]);
    await play(host, 1, PASS, [
      [host, { ...shown(0, { total: 2, active: 1 }), version: 2 }],
      [guest, { ...shown(1, { total: 2, active: 1 }), version: 2 }],
    ]);
    await play(guest, 2, ADD_2, [
      [guest, { ...shown(1, { total: 4, active: 1 }, true), version: 3 }],
    ]);
    await play(guest, 3, PASS, [
      [guest, { ...shown(1, { total: 4, active: 0 }), version: 4 }],
      [host, { ...shown(0, { total: 4, active: 0 }), version: 4 }],
    ]);
    // The host's provisional add: the guest is shown nothing until the host passes.
    await play(host, 4, ADD_2, [
      [host, { ...shown(0, { total: 6, active: 0 }, true), version: 5 }],
    ]);
    await play(host, 5, PASS, [
      [host, { ...shown(0, { total: 6, active: 1 }), version: 6 }],
      [guest, { ...shown(1, { total: 6, active: 1 }), version: 6 }],
    ]);

    // A redeploy while the guest plays: its add is being written when the runtime stops, and
    // the pass it sends right behind, at the version its add makes, gets `stopping`.
    const write = first.holdNext();
    guest.send({ type: 'action', version: 6, action: ADD_2 });
    await write.entered;
    const stopping = before.stop();
    guest.send({ type: 'action', version: 7, action: PASS });
    expect(await guest.next()).toEqual({
      type: 'error',
      code: 'stopping',
      message: ERROR_TEXT.stopping,
    });
    write.release();
    await stopping;
    // The move being written is written, and its author is shown it before the close.
    expect(await guest.next()).toMatchObject({
      ...shown(1, { total: 8, active: 1 }, true),
      version: 7,
    });
    expect(await guest.closed).toEqual({ code: 1001, reason: 'server_stopping' });
    expect(await host.closed).toEqual({ code: 1001, reason: 'server_stopping' });
    expect(host.unread).toEqual([]);
    expect(guest.unread).toEqual([]);

    // The new version of the server, on the same folder.
    const after = await deploy(jsonlStorage({ dir, log: (entry) => logs.push(entry) }), logs);
    expect(after.restored).toEqual({ restored: 1, stopped: [] });

    // Each seat comes back with its token and the version of the last state it received: it is
    // shown that state again, at the same version, then the history after it (nothing new).
    const host2 = await open(after.ws);
    host2.send({ type: 'hello', room: roomId, token: hostToken, since: 6 });
    expect(await host2.take('welcome')).toEqual({ type: 'welcome', protocol: 1, seat: 0 });
    expect((await host2.take('room')).room).toMatchObject({ phase: 'playing', you: 0 });
    expect(await host2.next()).toMatchObject({
      ...shown(0, { total: 6, active: 1 }),
      version: 6,
    });
    expect(await host2.next()).toEqual({ type: 'history', entries: [], next: null });
    const guest2 = await open(after.ws);
    guest2.send({ type: 'hello', room: roomId, token: guestToken, since: 7 });
    expect(await guest2.take('welcome')).toEqual({ type: 'welcome', protocol: 1, seat: 1 });
    expect((await guest2.take('room')).room).toMatchObject({ phase: 'playing', you: 1 });
    expect(await guest2.next()).toMatchObject({
      ...shown(1, { total: 8, active: 1 }, true),
      version: 7,
    });
    expect(await guest2.next()).toEqual({ type: 'history', entries: [], next: null });
    expect((await host2.take('room')).room.seats).toEqual([
      { connected: true, left: false },
      { connected: true, left: false },
    ]);

    // The guest sends its pass again, and it goes through; the host then wins.
    await play(guest2, 7, PASS, [
      [guest2, { ...shown(1, { total: 8, active: 0 }), version: 8 }],
      [host2, { ...shown(0, { total: 8, active: 0 }), version: 8 }],
    ]);
    const over = { status: 'over', ranking: [[0], [1]], reason: 'target' };
    host2.send({ type: 'action', version: 8, action: ADD_2 });
    for (const [client, seat] of [
      [host2, 0],
      [guest2, 1],
    ] as const) {
      expect((await client.take('room')).room).toMatchObject({ phase: 'over', ending: over });
      expect(await client.next()).toMatchObject({
        ...shown(seat, { total: 10, active: 0, winner: 0 }),
        version: 9,
        result: over,
      });
    }

    // The guest's history after its first state: the host's provisional add (version 5) is not in it.
    guest2.send({ type: 'history', from: 0 });
    const history = await guest2.take('history');
    expect(history.next).toBeNull();
    expect(history.entries.map((entry) => entry.version)).toEqual([2, 3, 4, 6, 7, 8, 9]);

    // The journal on disk: every move once, the pass refused during the stop written only
    // after the restart, the end line last, and never the seed.
    const matchId = `${roomId}-1`;
    const text = await readFile(join(dir, 'matches', `${matchId}.jsonl`), 'utf8');
    const lines = text
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines[0]).toMatchObject({ game: 'counter', seats: 2 });
    expect(lines.slice(1, -1)).toEqual(
      [
        [0, ADD_2],
        [0, PASS],
        [1, ADD_2],
        [1, PASS],
        [0, ADD_2],
        [0, PASS],
        [1, ADD_2],
        [1, PASS],
        [0, ADD_2],
      ].map(([seat, action], i) => ({ t: 'action', seat, action, version: i + 1 })),
    );
    expect(lines.at(-1)).toMatchObject({ t: 'end', version: 9, outcome: over });
    const seed = await readFile(join(dir, 'matches', `${matchId}.seed`), 'utf8');
    expect(seed.length).toBeGreaterThan(0);
    expect(text).not.toContain(seed);

    await after.stop();
    expect(await host2.closed).toEqual({ code: 1001, reason: 'server_stopping' });
    expect(logs).toEqual([]);
  });
});
