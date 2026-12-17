import { readdir, readFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { removeTempDirs, tempDir } from './fixtures.js';

const EXAMPLE = fileURLToPath(new URL('./example/server.ts', import.meta.url));
const SERVER_README = fileURLToPath(new URL('../../server/README.md', import.meta.url));

afterEach(async () => {
  await removeTempDirs();
});

describe('the example of the README of @boardwarden/server', () => {
  it('is in the README word for word', async () => {
    const [readme, example] = await Promise.all([
      readFile(SERVER_README, 'utf8'),
      readFile(EXAMPLE, 'utf8'),
    ]);
    expect(readme.replaceAll('\r\n', '\n')).toContain(
      `\`\`\`ts\n${example.replaceAll('\r\n', '\n')}\`\`\`\n`,
    );
  });

  it('serves rooms over HTTP and WebSocket, and stops on SIGTERM', async () => {
    const dir = await tempDir();
    // Nobody else listens to SIGTERM in the test process: emitting it below reaches the example only.
    expect(process.listenerCount('SIGTERM')).toBe(0);
    const env = { DATA_DIR: process.env.DATA_DIR, PORT: process.env.PORT, HOST: process.env.HOST };
    process.env.DATA_DIR = dir;
    process.env.PORT = '0';
    Reflect.deleteProperty(process.env, 'HOST');
    let server: Server;
    try {
      ({ server } = await import('./example/server.js'));
    } finally {
      for (const [key, value] of Object.entries(env)) {
        if (value === undefined) Reflect.deleteProperty(process.env, key);
        else process.env[key] = value;
      }
    }
    if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
    const { address, port } = server.address() as AddressInfo;
    // Without HOST, loopback only.
    expect(address).toBe('127.0.0.1');

    const created = await fetch(`http://127.0.0.1:${String(port)}/rooms`, {
      method: 'POST',
      body: '{}',
    });
    expect(created.status).toBe(201);
    const { roomId, token } = (await created.json()) as { roomId: string; token: string };
    expect(await readdir(`${dir}/rooms`)).toEqual([`${roomId}.json`]);

    const socket = new WebSocket(`ws://127.0.0.1:${String(port)}/ws`);
    const closed = new Promise<number>((resolve) => socket.on('close', resolve));
    const welcome = new Promise<unknown>((resolve) => {
      socket.once('message', (data: Buffer) => {
        resolve(JSON.parse(data.toString()));
      });
    });
    await new Promise((resolve) => socket.once('open', resolve));
    socket.send(JSON.stringify({ type: 'hello', room: roomId, token }));
    expect(await welcome).toEqual({ type: 'welcome', protocol: 1, seat: 0 });

    const serverClosed = new Promise((resolve) => server.once('close', resolve));
    process.emit('SIGTERM', 'SIGTERM');
    expect(await closed).toBe(1001);
    await serverClosed;
  });
});
