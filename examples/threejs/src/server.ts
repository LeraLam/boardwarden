import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, sep } from 'node:path';
import { createRuntime, memoryStorage } from '@boardwarden/server';
import { attachWebSocket, createRoomHandler } from '@boardwarden/server/ws';
import { game } from './game.js';

/** The settings of {@link startExampleServer}. */
export interface ExampleServerOptions {
  /** The address to listen on. `127.0.0.1` by default: the example is not meant to be exposed. */
  host?: string;
  /** The port to listen on; `0` picks a free one. `8080` by default. */
  port?: number;
  /** The folder of the built page, served for every other path. Nothing is served without it. */
  webDir?: string;
}

/** A running example server. */
export interface ExampleServer {
  /** The address it listens on. */
  readonly host: string;
  /** The port it listens on. */
  readonly port: number;
  /** The HTTP address, for `createRoom`. */
  readonly url: string;
  /** The WebSocket address, for `connect`. */
  readonly wsUrl: string;
  /** Stops the transport, the runtime and the HTTP server. */
  close(): Promise<void>;
}

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

/** Reads a file of the page; `null` for a path that leaves `webDir` or a file that is not there. */
async function readPage(
  webDir: string,
  urlPath: string,
): Promise<{ body: Buffer; type: string } | null> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  const relative = normalize(decoded === '/' ? '/index.html' : decoded);
  if (relative.split(sep).includes('..') || decoded.includes('\0')) return null;
  const type = TYPES[extname(relative)];
  if (type === undefined) return null;
  try {
    return { body: await readFile(join(webDir, relative)), type };
  } catch {
    return null;
  }
}

/**
 * Starts the example: a Boardwarden runtime for tic-tac-toe on memory storage, its WebSocket
 * endpoint, `POST /rooms`, and, with `webDir`, the built page.
 *
 * @param options - Optional settings.
 * @returns The running server.
 */
export async function startExampleServer(
  options: ExampleServerOptions = {},
): Promise<ExampleServer> {
  const host = options.host ?? '127.0.0.1';
  const { webDir } = options;
  const runtime = createRuntime({ game, storage: memoryStorage() });
  await runtime.start();
  const createRoom = createRoomHandler(runtime);
  const serve = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    if (path === '/rooms') {
      await createRoom(req, res);
      return;
    }
    const page = webDir === undefined || req.method !== 'GET' ? null : await readPage(webDir, path);
    if (page === null) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    res
      .writeHead(200, { 'Content-Type': page.type, 'X-Content-Type-Options': 'nosniff' })
      .end(page.body);
  };
  const server = createServer((req, res) => {
    void serve(req, res);
  });
  const transport = attachWebSocket(server, runtime);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 8080, host, resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    host,
    port,
    url: `http://${host}:${String(port)}`,
    wsUrl: `ws://${host}:${String(port)}/ws`,
    close: async () => {
      await transport.close();
      await runtime.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) =>
        server.close(() => {
          resolve();
        }),
      );
    },
  };
}
