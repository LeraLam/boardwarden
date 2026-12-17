import { createHash } from 'node:crypto';
import { BoardwardenError, defineGame } from '@boardwarden/core';
import { describe, expect, it } from 'vitest';
import { race } from '../../core/test/fixtures/race.js';
import {
  createRuntime,
  DEFAULT_LIMITS,
  memoryStorage,
  ROOM_ID,
  TOKEN,
  type CreateRoomResult,
  type Limits,
  type LogEntry,
  type Storage,
} from '../src/index.js';
import { fakeClock } from '../src/testing/index.js';
import { duel } from './fixtures/duel.js';

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

function setup(limits: Partial<Limits> = {}, storage: Storage = memoryStorage()) {
  const clock = fakeClock(1_000_000);
  const logs: LogEntry[] = [];
  const runtime = createRuntime({
    game: duel,
    storage,
    clock,
    limits,
    log: (entry) => logs.push(entry),
  });
  return { clock, storage, runtime, logs };
}

function created(result: CreateRoomResult): { roomId: string; token: string } {
  if ('refused' in result) throw new Error(`refused: ${result.refused}`);
  return result;
}

describe('createRoom', () => {
  it('returns a room id and a token, and stores only the hash of the token', async () => {
    const { runtime, storage, clock } = setup();
    const { roomId, token } = created(await runtime.createRoom({ address: '10.0.0.1' }));
    expect(roomId).toMatch(ROOM_ID);
    expect(token).toMatch(TOKEN);
    const rooms = await storage.listRooms();
    expect(rooms).toEqual([
      {
        id: roomId,
        game: 'duel',
        createdAt: clock.now(),
        lastActivity: clock.now(),
        owner: sha256(token),
        phase: 'lobby',
        host: 0,
        seats: [{ tokenHash: sha256(token), left: false }],
        options: undefined,
        proposal: null,
        match: null,
        matchNo: 0,
        rematch: [],
        ending: null,
      },
    ]);
    expect(JSON.stringify(rooms)).not.toContain(token);
  });

  it('draws ids and tokens from the injected randomBytes', async () => {
    const sizes: number[] = [];
    const runtime = createRuntime({
      game: duel,
      storage: memoryStorage(),
      clock: fakeClock(),
      randomBytes: (n) => {
        sizes.push(n);
        return new Uint8Array(n).fill(sizes.length);
      },
    });
    const result = created(await runtime.createRoom({ address: 'a' }));
    expect(sizes).toEqual([16, 32]);
    expect(result).toEqual({
      roomId: Buffer.alloc(16, 1).toString('base64url'),
      token: Buffer.alloc(32, 2).toString('base64url'),
    });
  });

  it('refuses the 21st live room of one address with per_address, not another address', async () => {
    const { runtime, clock } = setup();
    for (let i = 0; i < 20; i++) {
      if (i > 0 && i % 10 === 0) clock.advance(60_000);
      created(await runtime.createRoom({ address: '10.0.0.1' }));
    }
    clock.advance(60_000);
    expect(await runtime.createRoom({ address: '10.0.0.1' })).toEqual({ refused: 'per_address' });
    created(await runtime.createRoom({ address: '10.0.0.2' }));
  });

  it('refuses the 1001st room with full', async () => {
    const { runtime } = setup();
    expect(DEFAULT_LIMITS.maxRooms).toBe(1000);
    for (let i = 0; i < 1000; i++) {
      created(await runtime.createRoom({ address: `10.0.${String(i >> 8)}.${String(i & 255)}` }));
    }
    expect(await runtime.createRoom({ address: '10.9.9.9' })).toEqual({ refused: 'full' });
  });

  it('refuses the 11th creation in a minute with rate, and accepts again a minute later', async () => {
    const { runtime, clock } = setup();
    for (let i = 0; i < 10; i++) {
      created(await runtime.createRoom({ address: '10.0.0.1' }));
      clock.advance(1_000);
    }
    clock.advance(49_999);
    expect(await runtime.createRoom({ address: '10.0.0.1' })).toEqual({ refused: 'rate' });
    created(await runtime.createRoom({ address: '10.0.0.2' }));
    clock.advance(1);
    created(await runtime.createRoom({ address: '10.0.0.1' }));
  });

  it('reserves the caps before storing: concurrent creations never pass them', async () => {
    const { runtime } = setup({ maxRoomsPerAddress: 3 });
    const results = await Promise.all(
      Array.from({ length: 6 }, () => runtime.createRoom({ address: '10.0.0.1' })),
    );
    expect(results.filter((r) => 'roomId' in r)).toHaveLength(3);
    expect(results.filter((r) => 'refused' in r)).toEqual([
      { refused: 'per_address' },
      { refused: 'per_address' },
      { refused: 'per_address' },
    ]);

    const global = setup({ maxRooms: 2 });
    const all = await Promise.all(
      ['a', 'b', 'c', 'd'].map((address) => global.runtime.createRoom({ address })),
    );
    expect(all.filter((r) => 'roomId' in r)).toHaveLength(2);
    expect(all.filter((r) => 'refused' in r && r.refused === 'full')).toHaveLength(2);

    const rate = setup({ maxCreationsPerMinute: 2 });
    const burst = await Promise.all(
      Array.from({ length: 4 }, () => rate.runtime.createRoom({ address: '10.0.0.1' })),
    );
    expect(burst.filter((r) => 'roomId' in r)).toHaveLength(2);
    expect(burst.filter((r) => 'refused' in r && r.refused === 'rate')).toHaveLength(2);
  });

  it('releases the reservations when the storage fails, and rejects', async () => {
    const storage = memoryStorage();
    let failures = 1;
    const failing: Storage = {
      ...storage,
      saveRoom: (room) => {
        if (failures-- > 0) return Promise.reject(new Error('disk full'));
        return storage.saveRoom(room);
      },
    };
    const { runtime } = setup(
      { maxRooms: 1, maxRoomsPerAddress: 1, maxCreationsPerMinute: 1 },
      failing,
    );
    await expect(runtime.createRoom({ address: '10.0.0.1' })).rejects.toThrow('disk full');
    created(await runtime.createRoom({ address: '10.0.0.1' }));
    expect(await storage.listRooms()).toHaveLength(1);
  });
});

describe('createRoom options', () => {
  it('accepts only absent options for a game without parseOptions', async () => {
    const { runtime, storage } = setup();
    expect(await runtime.createRoom({ address: 'a', options: { pick: 3 } })).toEqual({
      refused: 'invalid_options',
    });
    expect(await runtime.createRoom({ address: 'a', options: null })).toEqual({
      refused: 'invalid_options',
    });
    created(await runtime.createRoom({ address: 'a', options: undefined }));
    expect(await storage.listRooms()).toHaveLength(1);
  });

  it('checks options with parseOptions and seats.min, and keeps them raw', async () => {
    const seen: number[] = [];
    const parseRace = race.parseOptions?.bind(race);
    if (parseRace === undefined) throw new Error('race has parseOptions');
    const spied = defineGame({
      ...race,
      parseOptions: (raw: unknown, seats: number) => {
        seen.push(seats);
        return parseRace(raw, seats);
      },
    });
    const storage = memoryStorage();
    const runtime = createRuntime({ game: spied, storage, clock: fakeClock() });
    expect(await runtime.createRoom({ address: 'a', options: { target: 100 } })).toEqual({
      refused: 'invalid_options',
    });
    const options = { target: 20 };
    created(await runtime.createRoom({ address: 'a', options }));
    options.target = 25;
    expect(seen).toEqual([2, 2]);
    expect((await storage.listRooms()).map((room) => room.options)).toEqual([{ target: 20 }]);
  });

  it('logs a parseOptions that throws something other than invalid_options', async () => {
    const broken = defineGame({
      ...race,
      parseOptions: (raw: unknown) => {
        if (raw === 'boom') throw new TypeError('bug in the game');
        throw new BoardwardenError('invalid_options', 'no', 'no');
      },
    });
    const logs: LogEntry[] = [];
    const runtime = createRuntime({
      game: broken,
      storage: memoryStorage(),
      clock: fakeClock(),
      log: (entry) => logs.push(entry),
    });
    expect(await runtime.createRoom({ address: 'a', options: 'x' })).toEqual({
      refused: 'invalid_options',
    });
    expect(logs).toEqual([]);
    expect(await runtime.createRoom({ address: 'a', options: 'boom' })).toEqual({
      refused: 'invalid_options',
    });
    expect(logs).toEqual([
      { level: 'error', event: 'parse_options_failed', error: new TypeError('bug in the game') },
    ]);
  });
});

describe('createRuntime', () => {
  it('exposes the limits, defaults merged with the given ones', () => {
    const { runtime } = setup({ maxRooms: 5 });
    expect(runtime.limits).toEqual({ ...DEFAULT_LIMITS, maxRooms: 5 });
    expect(DEFAULT_LIMITS).toEqual({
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
  });

  it('starts with an empty restore report', async () => {
    const { runtime } = setup();
    expect(await runtime.start()).toEqual({ restored: 0, stopped: [] });
  });
});
