import { describe, expect, it } from 'vitest';
import { counter } from '../../core/test/fixtures/counter.js';
import {
  createRuntime,
  DEFAULT_LIMITS,
  memoryStorage,
  type Limits,
  type RoomConfig,
} from '../src/index.js';
import { join, lastRoom, setup } from './helpers.js';

/** The longest delay a Node.js timer accepts. */
const MAX_DELAY = 2_147_483_647;

function make(limits: Partial<Limits>, room: Partial<RoomConfig> = {}) {
  return createRuntime({ game: counter, storage: memoryStorage(), limits, room });
}

/** What a JavaScript host or `Number(process.env.X)` can pass where the types forbid it. */
const loose = (value: unknown): never => value as never;

describe('createRuntime refuses a limit out of its range, naming it', () => {
  it.each<[keyof Limits, number]>([
    // Counts from 0: a cap of 0 refuses everything, which fails closed.
    ['maxRooms', Number.NaN],
    ['maxRooms', -1],
    ['maxRoomsPerAddress', 1.5],
    ['maxCreationsPerMinute', Number.POSITIVE_INFINITY],
    ['maxAutoActions', -1],
    // Counts from 1: 0 would refuse every message, or make a history page empty forever.
    ['maxMessageBytes', 0],
    ['maxMessageBytes', Number.NaN],
    ['maxMessagesPerSecond', 0],
    ['maxMessagesPerSecond', 2.5],
    ['maxHistoryEntries', 0],
    // Timer delays, from 1 ms to the longest a Node.js timer accepts.
    ['helloTimeoutMs', 0],
    ['sweepIntervalMs', Number.NaN],
    ['sweepIntervalMs', MAX_DELAY + 1],
    ['stopTimeoutMs', -1_000],
    ['stopTimeoutMs', 0.5],
    // Lifetimes, from 1 ms.
    ['pendingTtlMs', 0],
    ['idleTtlMs', Number.NaN],
    ['idleTtlMs', Number.MAX_SAFE_INTEGER + 2],
  ])('limits.%s = %s', (name, value) => {
    expect(() => make({ [name]: value })).toThrow(RangeError);
    expect(() => make({ [name]: value })).toThrow(`limits.${name} must be an integer from`);
  });

  it('refuses a limit that is not a number', () => {
    expect(() => make({ maxRooms: loose('1000') })).toThrow(
      new RangeError('limits.maxRooms must be an integer from 0 to 9007199254740991.'),
    );
  });

  it('accepts each range end, and takes the default for a limit given as undefined', () => {
    const { limits } = make({
      maxRooms: 0,
      maxMessageBytes: 1,
      helloTimeoutMs: MAX_DELAY,
      idleTtlMs: Number.MAX_SAFE_INTEGER,
      maxHistoryEntries: loose(undefined),
    });
    expect(limits).toEqual({
      ...DEFAULT_LIMITS,
      maxRooms: 0,
      maxMessageBytes: 1,
      helloTimeoutMs: MAX_DELAY,
      idleTtlMs: Number.MAX_SAFE_INTEGER,
    });
  });
});

describe('createRuntime refuses a room setting out of its range, naming it', () => {
  it.each<[string, Partial<RoomConfig>]>([
    ['room.spectators', { spectators: -1 }],
    ['room.spectators', { spectators: 1.5 }],
    ['room.spectators', { spectators: Number.NaN }],
    ['room.turnTimeoutMs', { turnTimeoutMs: 0 }],
    ['room.turnTimeoutMs', { turnTimeoutMs: Number.NaN }],
    ['room.turnTimeoutMs', { turnTimeoutMs: MAX_DELAY + 1 }],
    ['room.reconnectGraceMs', { reconnectGraceMs: -1 }],
    ['room.reconnectGraceMs', { reconnectGraceMs: 2.5 }],
    ['room.provisional', { provisional: loose('nobody') }],
    ['room.onLeave', { onLeave: loose('pause') }],
    ['room.optionsBy', { optionsBy: loose(null) }],
    ['room.rematch', { rematch: loose(null) }],
    ['room.rematch.options', { rematch: loose({ seats: 'keep' }) }],
    ['room.rematch.seats', { rematch: loose({ options: 'keep', seats: 'random' }) }],
  ])('%s in %o', (name, room) => {
    expect(() => make({}, room)).toThrow(RangeError);
    expect(() => make({}, room)).toThrow(`${name} must be`);
  });

  it('accepts null delays and 0 spectators, and takes the default for a setting given as undefined', async () => {
    const { runtime } = setup(counter, {
      room: {
        spectators: 0,
        turnTimeoutMs: null,
        reconnectGraceMs: MAX_DELAY,
        optionsBy: loose(undefined),
      },
    });
    const created = await runtime.createRoom({ address: '10.0.0.1' });
    if ('refused' in created) throw new Error(created.refused);
    const host = await join(runtime, { room: created.roomId, token: created.token });
    expect(lastRoom(host)).toMatchObject({ optionsBy: 'host' });
  });
});
