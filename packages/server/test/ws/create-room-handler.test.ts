import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { connect } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createRuntime,
  ERROR_TEXT,
  memoryStorage,
  ROOM_ID,
  TOKEN,
  type Limits,
  type LogEntry,
  type Runtime,
  type Storage,
} from '../../src/index.js';
import { createRoomHandler, type CreateRoomHandlerOptions } from '../../src/ws/index.js';
import { duel } from '../fixtures/duel.js';

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => {
            resolve();
          });
        }),
    ),
  );
});

/** A runtime of `duel` whose log entries are kept in `logs`. */
function runtimeOf(limits: Partial<Limits> = {}, storage: Storage = memoryStorage()) {
  const logs: LogEntry[] = [];
  const runtime = createRuntime({ game: duel, storage, limits, log: (entry) => logs.push(entry) });
  return { runtime, logs };
}

/**
 * Serves `createRoomHandler(runtime, options)` on 127.0.0.1, on a free port. `done` holds the
 * promises the handler returned.
 */
async function serve(runtime: Runtime, options?: CreateRoomHandlerOptions) {
  const handler = createRoomHandler(runtime, options);
  const done: Promise<void>[] = [];
  const server = createServer((req, res) => {
    done.push(handler(req, res));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${String(port)}`;
  const post = (body: string, headers: Record<string, string> = {}) =>
    fetch(`${base}/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body,
    });
  return { base, port, post, done };
}

/** The status, the `Cache-Control` header and the JSON body of a response. */
async function answer(response: Response) {
  return {
    status: response.status,
    cacheControl: response.headers.get('cache-control'),
    body: await response.json(),
  };
}

describe('createRoomHandler', () => {
  it('creates a room: 201 with exactly the room id and the token, not cached', async () => {
    const { runtime } = runtimeOf();
    const { post } = await serve(runtime);
    const response = await post('{}');
    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['roomId', 'token']);
    expect(body.roomId).toMatch(ROOM_ID);
    expect(body.token).toMatch(TOKEN);
  });

  it('passes the options on to the runtime', async () => {
    const { runtime } = runtimeOf();
    // duel has no parseOptions: any options are refused, so they did reach the runtime.
    const { post } = await serve(runtime);
    expect(await answer(await post('{"options":{"rounds":3}}'))).toEqual({
      status: 400,
      cacheControl: 'no-store',
      body: { error: ERROR_TEXT.invalid_options },
    });
  });

  it('answers 405 to any method but POST, before anything else', async () => {
    const { runtime } = runtimeOf();
    const { base } = await serve(runtime);
    for (const method of ['GET', 'PUT', 'DELETE']) {
      const response = await fetch(`${base}/rooms`, {
        method,
        headers: { origin: 'http://elsewhere.example' },
      });
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('POST');
      expect(await response.json()).toEqual({ error: 'Only POST is allowed here.' });
    }
  });

  it('answers 403 to a foreign origin, before reading the body or counting the request', async () => {
    const { runtime } = runtimeOf({ maxCreationsPerMinute: 1 });
    const { post, base } = await serve(runtime);
    const foreign = { origin: 'http://elsewhere.example' };
    for (const body of ['{}', 'x'.repeat(5000)]) {
      expect(await answer(await post(body, foreign))).toEqual({
        status: 403,
        cacheControl: 'no-store',
        body: { error: 'This origin is not allowed.' },
      });
    }
    // Neither refusal counted toward the rate: the server's own origin still creates a room.
    expect((await post('{}', { origin: base })).status).toBe(201);
  });

  it('answers 413 to a body over 1024 bytes, and accepts 1024 bytes', async () => {
    const { runtime } = runtimeOf();
    const { post } = await serve(runtime);
    expect((await post(`{}${' '.repeat(1022)}`)).status).toBe(201);
    expect(await answer(await post(`{}${' '.repeat(1023)}`))).toEqual({
      status: 413,
      cacheControl: 'no-store',
      body: { error: 'The request body is too large.' },
    });
  });

  it('takes the body limit from maxBodyBytes', async () => {
    const { runtime } = runtimeOf();
    const { post } = await serve(runtime, { maxBodyBytes: 10 });
    expect((await post(`{}${' '.repeat(8)}`)).status).toBe(201);
    expect((await post(`{}${' '.repeat(9)}`)).status).toBe(413);
  });

  it('answers 400 to unreadable JSON and to anything but an object with at most options', async () => {
    const { runtime } = runtimeOf();
    const { post } = await serve(runtime);
    for (const body of [
      '',
      '{',
      'null',
      '[]',
      '"options"',
      '{"options":1,"seats":2}',
      '{"room":"x"}',
      '{"__proto__":{"polluted":true}}',
    ]) {
      expect(await answer(await post(body))).toEqual({
        status: 400,
        cacheControl: 'no-store',
        body: { error: 'The request is not valid. Send a JSON object with only an options field.' },
      });
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('answers 503 when the server holds maxRooms rooms', async () => {
    const { runtime } = runtimeOf({ maxRooms: 1 });
    const { post } = await serve(runtime);
    expect((await post('{}')).status).toBe(201);
    expect(await answer(await post('{}'))).toEqual({
      status: 503,
      cacheControl: 'no-store',
      body: { error: 'The server holds too many rooms. Try again later.' },
    });
  });

  it('answers 429 when the address holds maxRoomsPerAddress rooms', async () => {
    const { runtime } = runtimeOf({ maxRoomsPerAddress: 1 });
    const { post } = await serve(runtime);
    expect((await post('{}')).status).toBe(201);
    expect(await answer(await post('{}'))).toEqual({
      status: 429,
      cacheControl: 'no-store',
      body: { error: 'Too many rooms are open from this address. Try again later.' },
    });
  });

  it('answers 429 when the address made maxCreationsPerMinute requests in the minute', async () => {
    const { runtime } = runtimeOf({ maxCreationsPerMinute: 1 });
    const { post } = await serve(runtime);
    expect((await post('{}')).status).toBe(201);
    expect(await answer(await post('{}'))).toEqual({
      status: 429,
      cacheControl: 'no-store',
      body: { error: 'Too many rooms were created from this address. Try again in a minute.' },
    });
  });

  it('answers 503 when the runtime is stopping', async () => {
    const { runtime } = runtimeOf();
    const stopping: Runtime = {
      ...runtime,
      createRoom: () => Promise.resolve({ refused: 'stopping' }),
    };
    const { post } = await serve(stopping);
    expect(await answer(await post('{}'))).toEqual({
      status: 503,
      cacheControl: 'no-store',
      body: { error: 'The server is restarting. Try again in a moment.' },
    });
  });

  it('answers 503 with a fixed text when the room cannot be saved, and logs the error', async () => {
    const storage = memoryStorage();
    const secret = new Error('disk /var/lib/rooms is full');
    const { runtime } = runtimeOf({}, { ...storage, saveRoom: () => Promise.reject(secret) });
    const logs: LogEntry[] = [];
    const { post } = await serve(runtime, { log: (entry) => logs.push(entry) });
    const response = await post('{}');
    const text = await response.text();
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(JSON.parse(text)).toEqual({ error: 'The room could not be created. Try again later.' });
    expect(text).not.toContain('disk');
    expect(logs).toEqual([{ level: 'error', event: 'create_room_failed', error: secret }]);
  });

  it('answers 503 and resolves when the room cannot be saved and log throws', async () => {
    const storage = memoryStorage();
    const { runtime } = runtimeOf({}, { ...storage, saveRoom: () => Promise.reject(new Error()) });
    const { post, done } = await serve(runtime, {
      log: () => {
        throw new Error('the logger failed');
      },
    });
    expect(await answer(await post('{}'))).toEqual({
      status: 503,
      cacheControl: 'no-store',
      body: { error: 'The room could not be created. Try again later.' },
    });
    await expect(Promise.all(done)).resolves.toEqual([undefined]);
  });

  it('logs with console.error by default', async () => {
    const { runtime } = runtimeOf();
    const failing: Runtime = { ...runtime, createRoom: () => Promise.reject(new Error('boom')) };
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      errors.push(...args);
    };
    try {
      const { post } = await serve(failing);
      expect((await post('{}')).status).toBe(503);
    } finally {
      console.error = original;
    }
    expect(errors).toEqual([
      { level: 'error', event: 'create_room_failed', error: new Error('boom') },
    ]);
  });

  it('counts per X-Forwarded-For behind a trusted proxy only', async () => {
    const behind = await serve(runtimeOf({ maxRoomsPerAddress: 1 }).runtime, { trustProxy: true });
    expect((await behind.post('{}', { 'x-forwarded-for': '198.51.100.1' })).status).toBe(201);
    expect((await behind.post('{}', { 'x-forwarded-for': '198.51.100.1' })).status).toBe(429);
    expect((await behind.post('{}', { 'x-forwarded-for': '203.0.113.7' })).status).toBe(201);

    const direct = await serve(runtimeOf({ maxRoomsPerAddress: 1 }).runtime);
    expect((await direct.post('{}', { 'x-forwarded-for': '198.51.100.1' })).status).toBe(201);
    expect((await direct.post('{}', { 'x-forwarded-for': '203.0.113.7' })).status).toBe(429);
  });

  it('checks the origin against X-Forwarded-Proto behind a trusted proxy', async () => {
    const { runtime } = runtimeOf();
    const { post, port } = await serve(runtime, { trustProxy: true });
    const https = `https://127.0.0.1:${String(port)}`;
    expect((await post('{}', { origin: https, 'x-forwarded-proto': 'https' })).status).toBe(201);
  });

  it('settles without answering when the client goes away in the middle of the body', async () => {
    const { runtime } = runtimeOf();
    let created = 0;
    const counting: Runtime = {
      ...runtime,
      createRoom: (request) => {
        created++;
        return runtime.createRoom(request);
      },
    };
    const { port, done } = await serve(counting);
    const socket = connect({ port, host: '127.0.0.1' });
    socket.on('error', () => undefined);
    await new Promise<void>((resolve) => socket.once('connect', resolve));
    socket.write(
      'POST /rooms HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\n' +
        'Content-Length: 100\r\n\r\n{"opt',
    );
    await expect.poll(() => done.length).toBe(1);
    socket.destroy();
    await expect(done[0]).resolves.toBeUndefined();
    expect(created).toBe(0);
  });
});

describe('createRoomHandler options', () => {
  it.each([0, -1, 1.5, Number.NaN])('refuses maxBodyBytes = %s with a RangeError', (value) => {
    const { runtime } = runtimeOf();
    expect(() => createRoomHandler(runtime, { maxBodyBytes: value })).toThrow(
      new RangeError('maxBodyBytes must be an integer from 1 to 9007199254740991.'),
    );
  });
});
