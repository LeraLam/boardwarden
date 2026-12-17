import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type RawData, type ServerOptions, type WebSocket } from 'ws';
import { checkInteger, MAX_DELAY_MS } from '../config.js';
import type { CloseReason } from '../protocol.js';
import type { Connection, Runtime } from '../runtime.js';
import { clientAddress, foreignOrigin } from './origin.js';

/** The settings of {@link attachWebSocket}. */
export interface AttachWebSocketOptions {
  /**
   * The path of the WebSocket endpoint, `'/ws'` by default; the query string is ignored. For an
   * upgrade request to another path, see {@link attachWebSocket}.
   */
  path?: string;
  /**
   * Whether a trusted proxy stands in front: the expected origin then takes its scheme from
   * `X-Forwarded-Proto`, and the client address comes from `X-Forwarded-For`. `false` by default.
   */
  trustProxy?: boolean;
  /**
   * The most WebSocket connections open at once, an integer from 0; one more is refused with 503.
   * `2500` by default.
   */
  maxConnections?: number;
  /**
   * How often each connection is pinged, in milliseconds; a connection that has not answered the
   * previous ping is cut. An integer from 1 to 2147483647; `30_000` by default.
   */
  pingIntervalMs?: number;
  /**
   * How long a connection the server closes has to answer the close frame before it is cut, in
   * milliseconds: so `close()` never waits long for a client that does not answer. An integer from
   * 1 to 2147483647; `1_000` by default.
   */
  closeTimeoutMs?: number;
}

/** The WebSocket close code of each close reason, the reason going as the close text. */
const CLOSE_CODES: Readonly<Record<CloseReason, number>> = {
  hello_timeout: 1008,
  too_large: 1009,
  rate_limited: 1008,
  refused: 1008,
  replaced: 1008,
  room_closed: 1008,
  server_stopping: 1001,
};

const DEFAULT_PATH = '/ws';
const DEFAULT_MAX_CONNECTIONS = 2500;
const DEFAULT_PING_INTERVAL_MS = 30_000;
const DEFAULT_CLOSE_TIMEOUT_MS = 1_000;

/** The reason phrase of each status an upgrade request may be refused with. */
const STATUS_TEXT = {
  403: 'Forbidden',
  404: 'Not Found',
  503: 'Service Unavailable',
} as const;

/**
 * Refuses an upgrade request with a bare HTTP response, then destroys the socket once the
 * response is written: `end()` alone closes only our side, and the socket would stay open as
 * long as the client keeps its own. Same pattern as `abortHandshake` in `ws`.
 */
function refuse(socket: Duplex, status: keyof typeof STATUS_TEXT): void {
  const text = STATUS_TEXT[status];
  socket.once('finish', () => socket.destroy());
  socket.end(
    `HTTP/1.1 ${String(status)} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  );
}

/**
 * An error of a socket during the upgrade (a client that resets the connection, say). After the
 * `upgrade` event, the HTTP server no longer watches the socket: without this listener, such an
 * error would be caught by no one and would stop the process, and every match with it.
 */
function onSocketError(this: Duplex): void {
  this.destroy();
}

/**
 * Serves `runtime` over WebSocket on `server` with the `ws` library. Each upgrade request to the
 * path is checked, in this order: a foreign `Origin` is refused with 403, and a connection over
 * `maxConnections` with 503. Each connection accepted is handed to `runtime.connect`, its
 * messages as text (a binary message is decoded as UTF-8), and a message over
 * `runtime.limits.maxMessageBytes` closes it with code 1009.
 *
 * An upgrade request to another path is left to the server's other `upgrade` listeners when
 * there are any at the time of the request; else it is refused with 404 and its socket is
 * destroyed, so that no socket stays open with nobody to close it. A host may add its own
 * `upgrade` listener after this call, as long as it does so before requests arrive.
 *
 * The runtime's close reasons go out as close codes: `server_stopping` 1001, `too_large` 1009,
 * any other 1008, with the reason as the close text. A connection that has not answered a ping by
 * the next one is cut, so a client gone without closing is noticed within two intervals. A
 * connection the server closes and that does not answer the close frame within `closeTimeoutMs`
 * is cut.
 *
 * @param server - The HTTP server whose upgrade requests to serve.
 * @param runtime - The runtime the connections are handed to.
 * @param options - Optional settings.
 * @throws {RangeError} When `maxConnections`, `pingIntervalMs` or `closeTimeoutMs` is out of its
 * range, naming it; nothing is attached then.
 * @returns `close()`, which removes its `upgrade` listener from `server`, stops accepting
 * connections and closes every open one with 1001 (`server_stopping`); its promise settles once
 * they are all closed, within about `closeTimeoutMs`. It does not close the runtime.
 */
export function attachWebSocket(
  server: Server,
  runtime: Runtime,
  options: AttachWebSocketOptions = {},
): {
  /** Stops serving the WebSocket endpoint, as described under `@returns`; the runtime stays open. */
  close(): Promise<void>;
} {
  const path = options.path ?? DEFAULT_PATH;
  const trustProxy = options.trustProxy ?? false;
  const maxConnections = checkInteger(
    'maxConnections',
    options.maxConnections ?? DEFAULT_MAX_CONNECTIONS,
    0,
  );
  const pingIntervalMs = checkInteger(
    'pingIntervalMs',
    options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS,
    1,
    MAX_DELAY_MS,
  );
  const closeTimeoutMs = checkInteger(
    'closeTimeoutMs',
    options.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS,
    1,
    MAX_DELAY_MS,
  );
  // `closeTimeout` is an option of `ws` 8.23.1 that `@types/ws` 8.18 does not declare yet.
  // Without it, `ws` waits 30 s for the close frame of a client that does not answer.
  const settings: ServerOptions & { closeTimeout: number } = {
    noServer: true,
    maxPayload: runtime.limits.maxMessageBytes,
    closeTimeout: closeTimeoutMs,
  };
  const wss = new WebSocketServer(settings);
  /** `false` once a connection was pinged and has not answered yet. */
  const alive = new WeakMap<WebSocket, boolean>();

  function accept(ws: WebSocket, req: IncomingMessage): void {
    const connection: Connection = {
      address: clientAddress(req, trustProxy),
      // A message sent once the connection is closing is dropped by `ws`.
      send: (message) => {
        ws.send(JSON.stringify(message));
      },
      close: (reason) => {
        ws.close(CLOSE_CODES[reason], reason);
      },
    };
    const handler = runtime.connect(connection);
    alive.set(ws, true);
    ws.on('pong', () => alive.set(ws, true));
    // `binaryType` is `'nodebuffer'`: every message, fragmented or not, is one Buffer.
    ws.on('message', (data: RawData) => {
      handler.message((data as Buffer).toString('utf8'));
    });
    ws.on('close', () => {
      handler.closed();
    });
    // A message too large or an invalid frame: `ws` closes the connection itself, then `close`.
    ws.on('error', () => undefined);
  }

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (alive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
  }, pingIntervalMs);
  heartbeat.unref();

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const ours = req.url?.split('?')[0] === path;
    // Another path is another listener's; with none, nobody would ever close its socket.
    if (!ours && server.listenerCount('upgrade') > 1) return;
    // The `noServer` pattern of `ws`: this listener comes first, and goes only when `ws` takes
    // the socket over with its own.
    socket.on('error', onSocketError);
    if (!ours) {
      refuse(socket, 404);
      return;
    }
    if (foreignOrigin(req, trustProxy)) {
      refuse(socket, 403);
      return;
    }
    if (wss.clients.size >= maxConnections) {
      refuse(socket, 503);
      return;
    }
    socket.removeListener('error', onSocketError);
    wss.handleUpgrade(req, socket, head, (ws) => {
      accept(ws, req);
    });
  };
  server.on('upgrade', onUpgrade);

  let closing: Promise<void> | null = null;
  return {
    close() {
      closing ??= new Promise((resolve) => {
        clearInterval(heartbeat);
        server.off('upgrade', onUpgrade);
        for (const ws of wss.clients) ws.close(CLOSE_CODES.server_stopping, 'server_stopping');
        wss.close(() => {
          resolve();
        });
      });
      return closing;
    },
  };
}
