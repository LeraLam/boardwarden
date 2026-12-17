import type { Clock } from './clock.js';
import type { ClientMessage } from './protocol.js';
import type { LogEntry } from './runtime.js';

/** The messages refused with `stopping` once the shutdown has begun: those that change a room. */
const REFUSED: ReadonlySet<ClientMessage['type']> = new Set([
  'hello',
  'action',
  'undo',
  'options',
  'accept',
  'start',
  'rematch',
  'leave',
]);

/** Whether a message of `type` is refused with `stopping` during the shutdown. */
export function refusedWhileStopping(type: ClientMessage['type']): boolean {
  return REFUSED.has(type);
}

/** What the shutdown needs from the runtime. */
export interface ShutdownContext {
  /** The clock: the `stopTimeoutMs` bound is armed through it. */
  readonly clock: Clock;
  /** How long to wait for the rooms' queues before closing the connections anyway. */
  readonly stopTimeoutMs: number;
  /** Receives the log entries. */
  readonly log: (entry: LogEntry) => void;
  /** Removes every timer of the runtime: the sweep, the hello timers, every room's timers. */
  disarm(): void;
  /** Settles once every room's queue has run the tasks queued so far. */
  drain(): Promise<void>;
  /** Closes every connection with `server_stopping`. */
  disconnect(): void;
}

/** The graceful shutdown of a runtime, for a redeploy. */
export interface Shutdown {
  /** Whether `close()` was called. */
  stopping(): boolean;
  /**
   * Stops the runtime, in this order: from now on `stopping()` is `true`; every timer is removed;
   * every room's queue is drained, so that a change being written is written and its messages
   * sent; then every connection is closed. Past `stopTimeoutMs`, the connections are closed
   * without waiting any longer, and `stop_timeout` is logged. Every call returns the same promise.
   */
  close(): Promise<void>;
}

/**
 * Creates the shutdown of a runtime. While it is stopping, the runtime refuses whatever would
 * change a room (see {@link refusedWhileStopping}) and arms no timer. A write still in progress
 * past the bound is not waited for: it may race the next runtime's writes (concurrent writers are
 * not supported by the storage).
 */
export function createShutdown(context: ShutdownContext): Shutdown {
  const { clock, log } = context;
  let stopping = false;
  let closing: Promise<void> | null = null;

  async function stop(): Promise<void> {
    context.disarm();
    let bound: unknown = null;
    const expired = new Promise<'expired'>((resolve) => {
      bound = clock.setTimeout(() => {
        resolve('expired');
      }, context.stopTimeoutMs);
    });
    const ended = await Promise.race([context.drain().then(() => 'drained' as const), expired]);
    clock.clearTimeout(bound);
    if (ended === 'expired') log({ level: 'error', event: 'stop_timeout' });
    context.disconnect();
  }

  return {
    stopping: () => stopping,
    close: () => {
      // Set before anything else runs: the timers removed and the queues drained see it.
      stopping = true;
      closing ??= stop();
      return closing;
    },
  };
}
