/**
 * @packageDocumentation
 * `@boardwarden/server/testing`: tools to test a runtime without network or real time: a
 * simulated clock, fake connections, a whole match played by simulated clients, and the leak
 * test of every message sent.
 */

import type { CloseReason, ServerMessage } from '../protocol.js';
import type { Connection, ConnectionHandler, Runtime } from '../runtime.js';

/** A fake connection: it records what the runtime sends and how it closes it. */
export interface FakeConnection extends Connection {
  /** Every message sent, in order (also those sent after `close`). */
  readonly sent: ServerMessage[];
  /** The reason of the first `close`, or `null` while open. */
  readonly closedWith: CloseReason | null;
}

/**
 * A fake connection from `address`. It does not call the handler's `closed()` when it is
 * closed: call it yourself to simulate a client that goes away.
 *
 * @param address - The client address, `'127.0.0.1'` by default.
 */
export function fakeConnection(address = '127.0.0.1'): FakeConnection {
  const sent: ServerMessage[] = [];
  let closedWith: CloseReason | null = null;
  return {
    address,
    sent,
    get closedWith() {
      return closedWith;
    },
    send: (message) => {
      sent.push(message);
    },
    close: (reason) => {
      closedWith ??= reason;
    },
  };
}

/**
 * Connects a fake connection to `runtime`.
 *
 * @param runtime - The runtime to connect to.
 * @param address - The client address, `'127.0.0.1'` by default.
 * @returns The connection, and the handler to send it messages (`handler.message(JSON.stringify(m))`).
 */
export function connectFake(
  runtime: Runtime,
  address?: string,
): {
  /** The fake connection. */
  connection: FakeConnection;
  /** The handler the runtime returned for it. */
  handler: ConnectionHandler;
} {
  const connection = fakeConnection(address);
  return { connection, handler: runtime.connect(connection) };
}

export { fakeClock } from './fake-clock.js';
export type { FakeClock } from './fake-clock.js';
export { simulateMatch } from './simulate.js';
export type { SimulationOptions, SimulationReport } from './simulate.js';
export { assertNoMessageLeaks, checkMessageLeaks } from './leaks.js';
export type { LeakReport } from './leaks.js';
