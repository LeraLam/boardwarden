import { createServer, type IncomingMessage, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket, type ClientOptions } from 'ws';
import {
  createRuntime,
  ERROR_TEXT,
  memoryStorage,
  type Connection,
  type Limits,
  type Runtime,
  type ServerMessage,
} from '../../src/index.js';
import { attachWebSocket, type AttachWebSocketOptions } from '../../src/ws/index.js';
import { duel } from '../fixtures/duel.js';

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

/** An HTTP server on 127.0.0.1, on a free port, with a runtime of `duel` attached. */
async function serve(
  options: AttachWebSocketOptions = {},
  limits: Partial<Limits> = {},
  wrap: (runtime: Runtime) => Runtime = (runtime) => runtime,
) {
  const runtime = createRuntime({ game: duel, storage: memoryStorage(), limits });
  const server: Server = createServer((_req, res) => {
    res.writeHead(404).end();
  });
  const attached = attachWebSocket(server, wrap(runtime), options);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  cleanup.push(async () => {
    await runtime.close();
    await attached.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  });
  const url = (path = '/ws') => `ws://127.0.0.1:${String(port)}${path}`;
  return { runtime, server, attached, port, url, base: `http://127.0.0.1:${String(port)}` };
}

/** A client that keeps every message it receives, and how it was closed. */
interface Client {
  readonly socket: WebSocket;
  readonly messages: ServerMessage[];
  /** Settles with the close code and reason. */
  readonly closed: Promise<{ code: number; reason: string }>;
}

/** Opens a client; rejects with the HTTP status when the server refuses the upgrade. */
function open(url: string, options: ClientOptions = {}): Promise<Client> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, options);
    const messages: ServerMessage[] = [];
    const closed = new Promise<{ code: number; reason: string }>((done) => {
      socket.on('close', (code, reason) => {
        done({ code, reason: reason.toString() });
      });
    });
    socket.on('message', (data: Buffer) => {
      messages.push(JSON.parse(data.toString()) as ServerMessage);
    });
    socket.on('error', () => undefined);
    socket.on('unexpected-response', (_req, res) => {
      reject(new Error(String(res.statusCode)));
      socket.terminate();
    });
    socket.on('open', () => {
      cleanup.push(() => {
        socket.terminate();
      });
      resolve({ socket, messages, closed });
    });
  });
}

/** The HTTP status the server answers to an upgrade, 101 when the connection opens. */
async function status(url: string, options: ClientOptions = {}): Promise<number> {
  try {
    await open(url, options);
    return 101;
  } catch (error) {
    return Number((error as Error).message);
  }
}

const until = (check: () => boolean) => expect.poll(check, { timeout: 2000 }).toBe(true);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sends a message the runtime answers with an error, and waits for that answer. Frames are read
 * in order: once it is back, the server has read everything the client sent before it.
 */
function roundTrip(client: Client): Promise<void> {
  return new Promise((resolve, reject) => {
    const onClose = (code: number) => {
      reject(new Error(`closed with ${String(code)}`));
    };
    client.socket.once('close', onClose);
    client.socket.once('message', () => {
      client.socket.off('close', onClose);
      resolve();
    });
    client.socket.send('not json');
  });
}

/**
 * The sample key of RFC 6455 (section 1.3), computed rather than written out, so that a secret
 * scanner does not take it for a secret.
 */
const SAMPLE_KEY = Buffer.from('the sample nonce').toString('base64');

/** A raw upgrade request to `/ws`. */
const upgradeRequest = (port: number, path = '/ws'): string =>
  `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${String(port)}\r\nUpgrade: websocket\r\n` +
  `Connection: Upgrade\r\nSec-WebSocket-Key: ${SAMPLE_KEY}\r\n` +
  'Sec-WebSocket-Version: 13\r\n\r\n';

describe('attachWebSocket', () => {
  it('lets a client create a room, join it and receive welcome', async () => {
    const { runtime, url } = await serve();
    const created = await runtime.createRoom({ address: '127.0.0.1' });
    if ('refused' in created) throw new Error(created.refused);
    const client = await open(url());
    client.socket.send(
      JSON.stringify({ type: 'hello', room: created.roomId, token: created.token }),
    );
    await until(() => client.messages.length > 0);
    expect(client.messages[0]).toMatchObject({ type: 'welcome', protocol: 1, seat: 0 });
  });

  it('accepts no Origin and the server’s own origin, and refuses a foreign one with 403', async () => {
    const { url, base } = await serve();
    expect(await status(url())).toBe(101);
    expect(await status(url(), { origin: base })).toBe(101);
    expect(await status(url(), { origin: 'http://elsewhere.example' })).toBe(403);
    expect(await status(url(), { origin: base.replace('http:', 'https:') })).toBe(403);
  });

  it('checks the origin against X-Forwarded-Proto behind a trusted proxy', async () => {
    const { url, base } = await serve({ trustProxy: true });
    const https = base.replace('http:', 'https:');
    const headers = { 'x-forwarded-proto': 'https' };
    expect(await status(url(), { origin: https, headers })).toBe(101);
    expect(await status(url(), { origin: base, headers })).toBe(403);
  });

  it('refuses a connection over maxConnections with 503', async () => {
    const { url } = await serve({ maxConnections: 1 });
    await open(url());
    expect(await status(url())).toBe(503);
  });

  it('serves the path given, and leaves the other paths to the other upgrade listeners', async () => {
    const { server, url } = await serve({ path: '/play' });
    const seen: (string | undefined)[] = [];
    server.on('upgrade', (req: IncomingMessage, socket: Duplex) => {
      seen.push(req.url);
      if (req.url === '/other')
        socket.end('HTTP/1.1 418 I am a teapot\r\nContent-Length: 0\r\n\r\n');
    });
    expect(await status(url('/play'))).toBe(101);
    expect(await status(url('/play?x=1'))).toBe(101);
    expect(await status(url('/other'))).toBe(418);
    // Every request reaches the other listener; only the one to another path is its to answer.
    expect(seen).toEqual(['/play', '/play?x=1', '/other']);
  });

  it('answers 404 to another path when no other upgrade listener is there', async () => {
    const { url } = await serve();
    expect(await status(url('/other'))).toBe(404);
  });

  it('closes with 1009 a message over the runtime’s maxMessageBytes', async () => {
    const { url } = await serve();
    const client = await open(url());
    client.socket.send('x'.repeat(4000));
    await until(() => client.messages.length > 0);
    expect(client.messages[0]).toMatchObject({ type: 'error', code: 'bad_message' });
    client.socket.send('x'.repeat(5000));
    expect((await client.closed).code).toBe(1009);
  });

  it('takes the message limit from the runtime', async () => {
    const { url } = await serve({}, { maxMessageBytes: 100 });
    const client = await open(url());
    client.socket.send('x'.repeat(101));
    expect((await client.closed).code).toBe(1009);
  });

  it('hands binary messages over as text', async () => {
    const { url } = await serve();
    const client = await open(url());
    client.socket.send(Buffer.from('not json'), { binary: true });
    await until(() => client.messages.length > 0);
    expect(client.messages[0]).toEqual({
      type: 'error',
      code: 'bad_message',
      message: ERROR_TEXT.bad_message,
    });
  });

  it('maps the runtime’s close reasons to close codes, with the reason as text', async () => {
    const { runtime, url } = await serve();
    const refused = await open(url());
    refused.socket.send(JSON.stringify({ type: 'hello', room: 'a'.repeat(22) }));
    expect(await refused.closed).toEqual({ code: 1008, reason: 'refused' });
    const stopping = await open(url());
    await runtime.close();
    expect(await stopping.closed).toEqual({ code: 1001, reason: 'server_stopping' });
  });

  it('gives the client address to the runtime, from X-Forwarded-For behind a trusted proxy', async () => {
    const addresses: string[] = [];
    const spy = (runtime: Runtime): Runtime => ({
      ...runtime,
      connect: (connection: Connection) => {
        addresses.push(connection.address);
        return runtime.connect(connection);
      },
    });
    const headers = { 'x-forwarded-for': '198.51.100.1, 192.0.2.4' };
    const behind = await serve({ trustProxy: true }, {}, spy);
    await open(behind.url(), { headers });
    const direct = await serve({}, {}, spy);
    await open(direct.url(), { headers });
    expect(addresses).toEqual(['192.0.2.4', '127.0.0.1']);
  });

  it('terminates a client that does not answer pings, after two intervals', async () => {
    // Only the heartbeat's interval is faked: sockets and every other timer stay real, and each
    // tick happens when the test says so, however loaded the machine is.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    cleanup.push(() => {
      vi.useRealTimers();
    });
    const { url } = await serve({ pingIntervalMs: 100 });
    const silent = await open(url(), { autoPong: false });
    const polite = await open(url());
    const pinged = (client: Client): Promise<void> =>
      new Promise((resolve, reject) => {
        client.socket.once('ping', () => {
          resolve();
        });
        client.socket.once('close', (code: number) => {
          reject(new Error(`closed with ${String(code)} instead of being pinged`));
        });
      });
    const tick = async (): Promise<void> => {
      const pings = [pinged(silent), pinged(polite)].filter(
        (_, i) => [silent, polite][i]?.socket.readyState === WebSocket.OPEN,
      );
      await vi.advanceTimersByTimeAsync(100);
      await Promise.all(pings);
      // The pong goes before this message on the same socket: once the answer is back, the
      // server has seen the pong.
      await roundTrip(polite);
    };

    // The first tick only pings.
    await tick();
    expect(silent.socket.readyState).toBe(WebSocket.OPEN);
    // The second one terminates the client that did not answer.
    const second = pinged(polite);
    await vi.advanceTimersByTimeAsync(100);
    expect((await silent.closed).code).toBe(1006);
    // The client that answers every ping is never cut.
    await second;
    await roundTrip(polite);
    await tick();
    await tick();
    expect(polite.socket.readyState).toBe(WebSocket.OPEN);
  });

  it('close() closes every client with 1001 and stops accepting connections', async () => {
    const { attached, url } = await serve();
    const client = await open(url());
    await attached.close();
    expect(await client.closed).toEqual({ code: 1001, reason: 'server_stopping' });
    await expect(attached.close()).resolves.toBeUndefined();
  });

  it('close() cuts a client that does not answer the close frame after closeTimeoutMs', async () => {
    const { attached, port } = await serve({ closeTimeoutMs: 100 });
    // A raw client: it completes the handshake, then never answers anything.
    const socket = connect({ port, host: '127.0.0.1', allowHalfOpen: true });
    socket.on('error', () => undefined);
    cleanup.push(() => {
      socket.destroy();
    });
    let response = '';
    socket.on('data', (data: Buffer) => {
      response += data.toString('latin1');
    });
    const ended = new Promise((resolve) => socket.once('end', resolve));
    await new Promise<void>((resolve) => socket.once('connect', resolve));
    socket.write(upgradeRequest(port));
    await until(() => response.startsWith('HTTP/1.1 101 '));
    const before = Date.now();
    await attached.close();
    // ws would wait 30 s for the client's close frame.
    expect(Date.now() - before).toBeLessThan(2000);
    // The server's side of the socket is gone.
    await ended;
  });

  it('close() removes its upgrade listener, so that a later adapter is the only one', async () => {
    const { server, attached, url } = await serve();
    expect(server.listenerCount('upgrade')).toBe(1);
    await attached.close();
    expect(server.listenerCount('upgrade')).toBe(0);
    const runtime = createRuntime({ game: duel, storage: memoryStorage() });
    const again = attachWebSocket(server, runtime);
    cleanup.push(async () => {
      await runtime.close();
      await again.close();
    });
    expect(await status(url())).toBe(101);
    expect(await status(url('/other'))).toBe(404);
  });

  it('survives a socket error right after a refusal', async () => {
    const uncaught: unknown[] = [];
    const onUncaught = (error: unknown) => uncaught.push(error);
    process.on('uncaughtException', onUncaught);
    cleanup.push(() => {
      process.off('uncaughtException', onUncaught);
    });
    const { server, port, base } = await serve({ maxConnections: 0 });
    // Called after the adapter's listener: the error arrives once the refusal is written.
    server.on('upgrade', (_req: IncomingMessage, socket: Duplex) => {
      socket.emit('error', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }));
    });
    const socket = connect({ port, host: '127.0.0.1' });
    socket.on('error', () => undefined);
    // Read the answer, so that the end of the socket is seen.
    socket.resume();
    cleanup.push(() => {
      socket.destroy();
    });
    const closed = new Promise((resolve) => socket.once('close', resolve));
    await new Promise<void>((resolve) => socket.once('connect', resolve));
    socket.write(upgradeRequest(port));
    await closed;
    await sleep(50);
    expect(uncaught).toEqual([]);
    expect((await fetch(base)).status).toBe(404);
  });

  for (const [status, options, path] of [
    [503, { maxConnections: 0 }, '/ws'],
    [404, {}, '/other'],
  ] as const) {
    it(`closes the socket of a refused upgrade (${String(status)}) even when the client keeps its side open`, async () => {
      const { port, server } = await serve(options);
      const socket = connect({ port, host: '127.0.0.1', allowHalfOpen: true });
      socket.on('error', () => undefined);
      cleanup.push(() => {
        socket.destroy();
      });
      let response = '';
      socket.on('data', (data: Buffer) => {
        response += data.toString('latin1');
      });
      const ended = new Promise((resolve) => socket.once('end', resolve));
      await new Promise<void>((resolve) => socket.once('connect', resolve));
      socket.write(upgradeRequest(port, path));
      await ended;
      expect(response).toMatch(new RegExp(`^HTTP/1\\.1 ${String(status)} `));
      const count = () =>
        new Promise<number>((resolve) => {
          server.getConnections((_error, n) => {
            resolve(n);
          });
        });
      await expect.poll(count, { timeout: 2000 }).toBe(0);
    });
  }
});

describe('attachWebSocket options', () => {
  it.each<[keyof AttachWebSocketOptions, number, string]>([
    ['maxConnections', Number.NaN, 'from 0 to 9007199254740991'],
    ['maxConnections', -1, 'from 0 to 9007199254740991'],
    ['maxConnections', 2.5, 'from 0 to 9007199254740991'],
    ['pingIntervalMs', 0, 'from 1 to 2147483647'],
    ['pingIntervalMs', Number.NaN, 'from 1 to 2147483647'],
    ['pingIntervalMs', 2_147_483_648, 'from 1 to 2147483647'],
    ['closeTimeoutMs', 0, 'from 1 to 2147483647'],
    ['closeTimeoutMs', -1, 'from 1 to 2147483647'],
    ['closeTimeoutMs', 0.5, 'from 1 to 2147483647'],
  ])('refuses %s = %s with a RangeError naming it, before listening', (name, value, range) => {
    const runtime = createRuntime({ game: duel, storage: memoryStorage() });
    const server = createServer();
    expect(() => attachWebSocket(server, runtime, { [name]: value })).toThrow(
      new RangeError(`${name} must be an integer ${range}.`),
    );
    expect(server.listenerCount('upgrade')).toBe(0);
  });
});
