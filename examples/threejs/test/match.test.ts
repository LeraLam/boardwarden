import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, createRoom, memoryTokenStore, type Client } from '@boardwarden/client';
import { afterEach, describe, expect, it } from 'vitest';
import type { Action, Board } from '../src/game.js';
import { startExampleServer, type ExampleServer } from '../src/server.js';

const open: ExampleServer[] = [];
afterEach(async () => {
  for (const server of open.splice(0)) await server.close();
});

async function serve(): Promise<ExampleServer> {
  const server = await startExampleServer({ port: 0 });
  open.push(server);
  return server;
}

describe('example server', () => {
  it('listens on 127.0.0.1 by default', async () => {
    const server = await serve();
    expect(server.host).toBe('127.0.0.1');
    expect(server.port).toBeGreaterThan(0);
  });

  it('plays a whole match between two clients', async () => {
    const { url, wsUrl } = await serve();
    const { roomId, token } = await createRoom(url);
    const host = await connect<{ board: Board }, Action>({
      url: wsUrl,
      room: roomId,
      token,
      tokenStore: memoryTokenStore(),
    });
    const guest = await connect<{ board: Board }, Action>({
      url: wsUrl,
      room: roomId,
      tokenStore: memoryTokenStore(),
    });
    expect([host.seat, guest.seat]).toEqual([0, 1]);

    await host.start();
    await waitFor(() => host.state !== null && guest.state !== null);

    const clients: Client<{ board: Board }, Action>[] = [host, guest];
    for (let turn = 0; turn < 5; turn++) {
      await waitFor(() => clients.some((c) => (c.state?.legal.length ?? 0) > 0));
      const mover = clients.find((c) => (c.state?.legal.length ?? 0) > 0);
      if (mover?.state == null) throw new Error('No seat can play');
      // Seat 0 plays the top row, seat 1 the middle row: seat 0 wins on its third move.
      const wanted =
        mover.seat === 0 ? [0, 1, 2][Math.floor(turn / 2)] : [3, 4][Math.floor(turn / 2)];
      const action = mover.state.legal.find((a) => a.cell === wanted);
      if (action === undefined) throw new Error(`Cell ${String(wanted)} is not legal`);
      await mover.play(action);
    }
    await waitFor(
      () => host.state?.result.status === 'over' && guest.state?.result.status === 'over',
    );
    expect(host.state?.result).toMatchObject({ status: 'over', ranking: [[0], [1]] });
    expect(guest.state?.legal).toEqual([]);
    host.close();
    guest.close();
  });

  it('serves the built page, and nothing outside its folder', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bw-web-'));
    await writeFile(join(dir, 'index.html'), '<!doctype html><title>x</title>');
    const server = await startExampleServer({ port: 0, webDir: dir });
    open.push(server);
    const page = await fetch(`${server.url}/`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect((await fetch(`${server.url}/..%2f..%2fetc%2fpasswd`)).status).toBe(404);
    expect((await fetch(`${server.url}/missing.js`)).status).toBe(404);
    expect((await fetch(`${server.url}/rooms`)).status).toBe(405);
  });
});

async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condition(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(condition()).toBe(true);
}
