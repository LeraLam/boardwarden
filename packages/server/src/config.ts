/**
 * How a game's rooms behave. Each game may set any field; the others take
 * {@link DEFAULT_ROOM_CONFIG}. `createRuntime` refuses a value outside the ones each comment gives
 * with a `RangeError` naming it.
 */
export interface RoomConfig {
  /**
   * Who sees a provisional (still undoable) action: its author alone, or every viewer at once.
   */
  provisional: 'author-only' | 'everyone';
  /** The most spectators a room accepts, an integer from 0; `0` refuses them all. */
  spectators: number;
  /**
   * How long an awaited seat has to play before its `defaultAction` is played, from 1 to
   * 2147483647 milliseconds, or `null` for no limit.
   */
  turnTimeoutMs: number | null;
  /**
   * How long an awaited seat may stay disconnected before its `defaultAction` is played, from 1 to
   * 2147483647 milliseconds, or `null` to wait for it forever.
   */
  reconnectGraceMs: number | null;
  /** What happens when a seat leaves for good during a match: the match stops, or the seat plays its `defaultAction` until the end. */
  onLeave: 'stop' | 'default-actions';
  /** Who sets the options: the host alone, or proposals that every seat accepts. */
  optionsBy: 'host' | 'proposal';
  /** What a rematch keeps. */
  rematch: {
    /** Keep the options of the last match, or go back to the lobby to set them again. */
    options: 'keep' | 'renegotiate';
    /** Keep the seat order, or draw a new one. */
    seats: 'keep' | 'shuffle';
  };
}

/**
 * The default room settings: provisional actions seen by their author only, no spectators, no
 * time limits, a match stopped when a seat leaves, options set by the host, and rematches with
 * the same options and seats.
 */
export const DEFAULT_ROOM_CONFIG: Readonly<RoomConfig> = Object.freeze({
  provisional: 'author-only',
  spectators: 0,
  turnTimeoutMs: null,
  reconnectGraceMs: null,
  onLeave: 'stop',
  optionsBy: 'host',
  rematch: Object.freeze({ options: 'keep', seats: 'keep' }),
});

/**
 * The limits and lifetimes the runtime enforces, for every room and connection. Each one is an
 * integer, in the range its comment gives; `createRuntime` refuses any other value (`NaN`, a
 * fraction, an infinity) with a `RangeError` naming it, so that a mistyped setting never turns a
 * cap off. Counts go up to `Number.MAX_SAFE_INTEGER`; timer delays up to 2147483647 ms, the
 * longest delay of a Node.js timer.
 */
export interface Limits {
  /** The largest message a client may send, in UTF-8 bytes; a larger one closes the connection (`too_large`). From 1. */
  maxMessageBytes: number;
  /** The most messages a connection may send in one second; one more closes it (`rate_limited`). From 1. */
  maxMessagesPerSecond: number;
  /** How long a new connection has to join a room; then it is closed (`hello_timeout`). A timer delay, from 1 ms. */
  helloTimeoutMs: number;
  /** The most rooms the runtime keeps at once, the rooms restored by `start()` included. From 0. */
  maxRooms: number;
  /**
   * The most live rooms created from one address. The rooms restored by `start()` count toward
   * no address: addresses are never stored (GDPR). From 0.
   */
  maxRoomsPerAddress: number;
  /** The most rooms one address may create in a minute. From 0. */
  maxCreationsPerMinute: number;
  /** How long a room where no match was played is kept after its creation. From 1 ms. */
  pendingTtlMs: number;
  /** How long a room where a match was played is kept without activity. From 1 ms. */
  idleTtlMs: number;
  /** How often expired rooms are removed. A timer delay, from 1 ms. */
  sweepIntervalMs: number;
  /**
   * The most `defaultAction`s played in a row without an action of a player, before the match is
   * stopped. From 0.
   */
  maxAutoActions: number;
  /**
   * How long `close()` waits for the writes in progress before closing the connections anyway. A
   * timer delay, from 1 ms.
   */
  stopTimeoutMs: number;
  /** The most entries in one page of history. From 1. */
  maxHistoryEntries: number;
}

/**
 * The default limits: messages of at most 4096 bytes, 20 a second per connection, and 10 s to join
 * a room; at most 1000 rooms, 20 live rooms and 10 creations a minute per address; a room without
 * a match kept 1 hour, an idle one 24 hours, both swept every 10 minutes; at most 1000 automatic
 * actions in a row; 10 s for the writes in progress on `close()`; 200 entries in a page of
 * history.
 */
export const DEFAULT_LIMITS: Readonly<Limits> = Object.freeze({
  maxMessageBytes: 4096,
  maxMessagesPerSecond: 20,
  helloTimeoutMs: 10_000,
  maxRooms: 1000,
  maxRoomsPerAddress: 20,
  maxCreationsPerMinute: 10,
  pendingTtlMs: 3_600_000,
  idleTtlMs: 86_400_000,
  sweepIntervalMs: 600_000,
  maxAutoActions: 1000,
  stopTimeoutMs: 10_000,
  maxHistoryEntries: 200,
});

/** The longest delay a Node.js timer accepts, in milliseconds: a longer one fires after 1 ms. */
export const MAX_DELAY_MS = 2_147_483_647;

/**
 * Checks a setting given by the host.
 *
 * @param name - The setting, as the error names it.
 * @returns `value`, an integer from `min` to `max`.
 * @throws {RangeError} When `value` is not such an integer: `NaN` (what `Number()` returns for an
 * unset variable), a fraction, an infinity or anything that is not a number.
 */
export function checkInteger(
  name: string,
  value: unknown,
  min: number,
  max: number = Number.MAX_SAFE_INTEGER,
): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer from ${String(min)} to ${String(max)}.`);
  }
  return value;
}

/** Checks that `value` is one of `allowed`. */
function checkOneOf(name: string, value: unknown, allowed: readonly string[]): void {
  if (!allowed.includes(value as string)) {
    throw new RangeError(`${name} must be one of ${allowed.map((v) => `'${v}'`).join(', ')}.`);
  }
}

/** The fields of `given` that are not `undefined`: a field given as `undefined` takes its default. */
function defined<T extends object>(given: Partial<T> | undefined): Partial<T> {
  return Object.fromEntries(
    Object.entries(given ?? {}).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

/** The range of each limit: the counts from 0 or 1, the timer delays, the lifetimes. */
const LIMIT_RANGES: Readonly<Record<keyof Limits, readonly [min: number, max: number]>> = {
  maxMessageBytes: [1, Number.MAX_SAFE_INTEGER],
  maxMessagesPerSecond: [1, Number.MAX_SAFE_INTEGER],
  helloTimeoutMs: [1, MAX_DELAY_MS],
  maxRooms: [0, Number.MAX_SAFE_INTEGER],
  maxRoomsPerAddress: [0, Number.MAX_SAFE_INTEGER],
  maxCreationsPerMinute: [0, Number.MAX_SAFE_INTEGER],
  pendingTtlMs: [1, Number.MAX_SAFE_INTEGER],
  idleTtlMs: [1, Number.MAX_SAFE_INTEGER],
  sweepIntervalMs: [1, MAX_DELAY_MS],
  maxAutoActions: [0, Number.MAX_SAFE_INTEGER],
  stopTimeoutMs: [1, MAX_DELAY_MS],
  maxHistoryEntries: [1, Number.MAX_SAFE_INTEGER],
};

/**
 * The limits in force: {@link DEFAULT_LIMITS} merged with `given`, each checked against its range
 * (see {@link Limits}).
 *
 * @throws {RangeError} Naming the first limit out of its range.
 */
export function resolveLimits(given: Partial<Limits> | undefined): Readonly<Limits> {
  const limits: Limits = { ...DEFAULT_LIMITS, ...defined(given) };
  for (const name of Object.keys(LIMIT_RANGES) as (keyof Limits)[]) {
    const [min, max] = LIMIT_RANGES[name];
    checkInteger(`limits.${name}`, limits[name], min, max);
  }
  return Object.freeze(limits);
}

/**
 * The room settings in force: {@link DEFAULT_ROOM_CONFIG} merged with `given`, each checked (see
 * {@link RoomConfig}).
 *
 * @throws {RangeError} Naming the first setting out of its range.
 */
export function resolveRoomConfig(given: Partial<RoomConfig> | undefined): Readonly<RoomConfig> {
  const config: RoomConfig = { ...DEFAULT_ROOM_CONFIG, ...defined(given) };
  checkOneOf('room.provisional', config.provisional, ['author-only', 'everyone']);
  checkInteger('room.spectators', config.spectators, 0);
  for (const name of ['turnTimeoutMs', 'reconnectGraceMs'] as const) {
    if (config[name] !== null) checkInteger(`room.${name}`, config[name], 1, MAX_DELAY_MS);
  }
  checkOneOf('room.onLeave', config.onLeave, ['stop', 'default-actions']);
  checkOneOf('room.optionsBy', config.optionsBy, ['host', 'proposal']);
  const rematch: unknown = config.rematch;
  if (typeof rematch !== 'object' || rematch === null) {
    throw new RangeError('room.rematch must be an object with options and seats.');
  }
  checkOneOf('room.rematch.options', config.rematch.options, ['keep', 'renegotiate']);
  checkOneOf('room.rematch.seats', config.rematch.seats, ['keep', 'shuffle']);
  return config;
}
