import { BoardwardenError, defineGame, RNG_VERSION } from '@boardwarden/core';
import type { Seat } from '@boardwarden/core';
import { describe, expect, it } from 'vitest';
import { race } from '../../core/test/fixtures/race.js';
import { memoryStorage, PROTOCOL_VERSION, type ServerMessage, type Storage } from '../src/index.js';
import { connectFake } from '../src/testing/index.js';
import { duel } from './fixtures/duel.js';
import {
  clear,
  error,
  join,
  lastRoom,
  nth,
  openRoom,
  received,
  say,
  settle,
  setup,
  START,
} from './helpers.js';

const SEED = '0123456789abcdef0123456789abcdef';
const OTHER_SEED = 'fedcba9876543210fedcba9876543210';

/** The first `state` of a `duel` match, as `viewer` sees it. */
function duelStart(viewer: Seat | 'spectator'): ServerMessage {
  return {
    type: 'state',
    version: 0,
    view: 'hidden',
    awaiting: [
      { seat: 0, kind: 'pick' },
      { seat: 1, kind: 'pick' },
    ],
    legal: viewer === 'spectator' ? [] : [{ pick: 1 }, { pick: 2 }, { pick: 3 }],
    canUndo: false,
    result: { status: 'playing' },
  };
}

/** `race`, whose options also depend on the seat count: below 10, `target` needs 2 seats. */
const busyRace = defineGame({
  ...race,
  name: 'busy-race',
  parseOptions: (raw: unknown, seats: number) => {
    const options = race.parseOptions?.(raw, seats) ?? { target: 12 };
    if (seats > 2 && options.target < 10) {
      throw new BoardwardenError('invalid_options', 'target too low', 'raise the target');
    }
    return options;
  },
});

describe('lobby in host mode', () => {
  it('refuses options from a seat other than the host with not_host', async () => {
    const { runtime } = setup(race);
    const room = await openRoom(runtime, 2);
    say(room.at(1).handler, { type: 'options', options: { target: 20 } });
    await settle();
    expect(room.at(1).connection.sent).toEqual([error('not_host')]);
    expect(room.at(0).connection.sent).toEqual([]);
  });

  it('refuses options that parseOptions rejects, and changes nothing', async () => {
    const { runtime, storage } = setup(race);
    const room = await openRoom(runtime, 2, { target: 20 });
    const before = await storage.listRooms();
    say(room.at(0).handler, { type: 'options', options: { target: 99 } });
    await settle();
    expect(room.at(0).connection.sent).toEqual([error('invalid_options')]);
    expect(room.at(1).connection.sent).toEqual([]);
    expect(await storage.listRooms()).toEqual(before);
  });

  it('sends room with the new options to everyone, and stores them', async () => {
    const { runtime, storage, clock } = setup(race);
    const room = await openRoom(runtime, 2);
    clock.advance(1_000);
    say(room.at(0).handler, { type: 'options', options: { target: 20 } });
    await settle();
    for (const seat of [0, 1]) {
      expect(room.at(seat).connection.sent).toEqual([
        {
          type: 'room',
          room: expect.objectContaining({ you: seat, options: { target: 20 } }) as unknown,
        },
      ]);
    }
    const [record] = await storage.listRooms();
    expect(record?.options).toEqual({ target: 20 });
    expect(record?.lastActivity).toBe(START + 1_000);
  });

  it('keeps the options as sent, not as the game normalises them', async () => {
    const { runtime } = setup(race);
    const room = await openRoom(runtime, 2);
    const options = { target: 20, colour: 'blue' };
    say(room.at(0).handler, { type: 'options', options });
    await settle();
    expect(lastRoom(room.at(1))?.options).toEqual(options);
  });

  it('answers unavailable when the options cannot be stored, and changes nothing', async () => {
    const storage = memoryStorage();
    let broken = false;
    const flaky: Storage = {
      ...storage,
      saveRoom: (record) =>
        broken ? Promise.reject(new Error('disk full')) : storage.saveRoom(record),
    };
    const { runtime, logs } = setup(race, { storage: flaky });
    const room = await openRoom(runtime, 2);
    broken = true;
    say(room.at(0).handler, { type: 'options', options: { target: 20 } });
    await settle();
    expect(room.at(0).connection.sent).toEqual([error('unavailable')]);
    expect(room.at(1).connection.sent).toEqual([]);
    expect(logs).toEqual([expect.objectContaining({ level: 'error', event: 'save_room_failed' })]);
    broken = false;
    say(room.at(1).handler, { type: 'leave' });
    await settle();
    expect(lastRoom(room.at(0))?.options).toBeUndefined();
  });

  it('refuses start with fewer than seats.min seats with not_enough_seats', async () => {
    const { runtime } = setup(duel);
    const room = await openRoom(runtime, 1);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    expect(room.at(0).connection.sent).toEqual([error('not_enough_seats')]);
  });

  it('refuses start from a seat other than the host with not_host', async () => {
    const { runtime } = setup(duel);
    const room = await openRoom(runtime, 2);
    say(room.at(1).handler, { type: 'start' });
    await settle();
    expect(room.at(1).connection.sent).toEqual([error('not_host')]);
    expect(room.at(0).connection.sent).toEqual([]);
  });

  it('starts the match: room then state to each seat, and the journal without the seed', async () => {
    const { runtime, storage, clock } = setup(duel);
    const room = await openRoom(runtime, 2);
    clock.advance(5_000);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    for (const seat of [0, 1]) {
      const sent = room.at(seat).connection.sent;
      expect(sent).toEqual([
        {
          type: 'room',
          room: expect.objectContaining({ phase: 'playing', matchNo: 1, you: seat }) as unknown,
        },
        duelStart(seat),
      ]);
    }
    const stored = await storage.readMatch(`${room.roomId}-1`);
    expect(stored?.header).toEqual({
      format: 1,
      game: 'duel',
      gameVersion: '1.0.0',
      rngVersion: RNG_VERSION,
      seats: 2,
      options: undefined,
      startedAt: new Date(START + 5_000).toISOString(),
    });
    expect(stored?.header).not.toHaveProperty('seed');
    expect(stored?.seed).toMatch(/^[0-9a-f]{32}$/);
    expect(stored?.lines).toEqual([]);
    const [record] = await storage.listRooms();
    expect(record).toMatchObject({
      phase: 'playing',
      match: `${room.roomId}-1`,
      matchNo: 1,
      lastActivity: START + 5_000,
    });
  });

  it('makes the default seed from 16 random bytes in hexadecimal', async () => {
    const { runtime, storage } = setup(duel, {
      randomBytes: (n) => new Uint8Array(n).fill(0xab),
    });
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    expect((await storage.readMatch(`${room.roomId}-1`))?.seed).toBe('ab'.repeat(16));
  });

  it('parses the options again with the real seat count, and stays in the lobby on refusal', async () => {
    const { runtime, storage } = setup(busyRace);
    const room = await openRoom(runtime, 3, { target: 5 });
    say(room.at(0).handler, { type: 'start' });
    await settle();
    expect(room.at(0).connection.sent).toEqual([error('invalid_options')]);
    expect(room.at(1).connection.sent).toEqual([]);
    expect((await storage.listRooms())[0]?.phase).toBe('lobby');
    expect(await storage.readMatch(`${room.roomId}-1`)).toBeNull();
  });

  it('starts with the options the game parsed, and keeps the raw ones in the room', async () => {
    const { runtime, storage } = setup(race);
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    expect((await storage.readMatch(`${room.roomId}-1`))?.header.options).toEqual({ target: 12 });
    expect(lastRoom(room.at(0))?.options).toBeUndefined();
  });

  it('answers unknown_proposal to accept, since the host mode has no proposals', async () => {
    const { runtime } = setup(race);
    const room = await openRoom(runtime, 2);
    say(room.at(1).handler, { type: 'accept', n: 1 });
    await settle();
    expect(room.at(1).connection.sent).toEqual([error('unknown_proposal')]);
  });

  it('refuses options and start from a spectator with not_host', async () => {
    const { runtime } = setup(duel, { room: { spectators: 1 } });
    const room = await openRoom(runtime, 2);
    const watcher = await join(runtime, { room: room.roomId, spectator: true });
    clear([watcher]);
    say(watcher.handler, { type: 'options', options: null });
    say(watcher.handler, { type: 'start' });
    say(watcher.handler, { type: 'accept', n: 1 });
    await settle();
    expect(watcher.connection.sent).toEqual([
      error('not_host'),
      error('not_host'),
      error('not_host'),
    ]);
  });
});

describe('lobby in proposal mode', () => {
  const proposal = { room: { optionsBy: 'proposal' } } as const;

  it('turns options into proposal 1, accepted by its author', async () => {
    const { runtime, storage } = setup(race, proposal);
    const room = await openRoom(runtime, 2);
    say(room.at(1).handler, { type: 'options', options: { target: 20 } });
    await settle();
    const expected = { n: 1, options: { target: 20 }, by: 1, accepted: [1] };
    for (const seat of [0, 1]) {
      expect(room.at(seat).connection.sent).toEqual([
        {
          type: 'room',
          room: expect.objectContaining({
            phase: 'lobby',
            optionsBy: 'proposal',
            proposal: expected,
          }) as unknown,
        },
      ]);
    }
    expect((await storage.listRooms())[0]?.proposal).toEqual(expected);
  });

  it('refuses a proposal that parseOptions rejects', async () => {
    const { runtime } = setup(race, proposal);
    const room = await openRoom(runtime, 2);
    say(room.at(1).handler, { type: 'options', options: { target: 2 } });
    await settle();
    expect(room.at(1).connection.sent).toEqual([error('invalid_options')]);
    expect(room.at(0).connection.sent).toEqual([]);
  });

  it('answers unknown_proposal to accept of another number', async () => {
    const { runtime } = setup(race, proposal);
    const room = await openRoom(runtime, 3);
    say(room.at(0).handler, { type: 'options', options: { target: 20 } });
    await settle();
    clear(room.clients);
    say(room.at(1).handler, { type: 'accept', n: 2 });
    await settle();
    expect(room.at(1).connection.sent).toEqual([error('unknown_proposal')]);
    expect(room.at(0).connection.sent).toEqual([]);
  });

  it('records an accept, and ignores the same accept sent twice', async () => {
    const { runtime } = setup(race, proposal);
    const room = await openRoom(runtime, 3);
    say(room.at(0).handler, { type: 'options', options: { target: 20 } });
    say(room.at(2).handler, { type: 'accept', n: 1 });
    await settle();
    expect(lastRoom(room.at(1))?.proposal?.accepted).toEqual([0, 2]);
    clear(room.clients);
    say(room.at(2).handler, { type: 'accept', n: 1 });
    say(room.at(0).handler, { type: 'accept', n: 1 });
    await settle();
    expect(room.clients.map((c) => c.connection.sent)).toEqual([[], [], []]);
  });

  it('resets the accepts to the author alone on a new proposal', async () => {
    const { runtime } = setup(race, proposal);
    const room = await openRoom(runtime, 3);
    say(room.at(0).handler, { type: 'options', options: { target: 20 } });
    say(room.at(1).handler, { type: 'accept', n: 1 });
    say(room.at(2).handler, { type: 'options', options: { target: 25 } });
    await settle();
    expect(lastRoom(room.at(0))?.proposal).toEqual({
      n: 2,
      options: { target: 25 },
      by: 2,
      accepted: [2],
    });
  });

  it('starts once every seat accepted the last proposal, without start', async () => {
    const { runtime, storage } = setup(race, proposal);
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'options', options: { target: 20 } });
    await settle();
    clear(room.clients);
    say(room.at(1).handler, { type: 'accept', n: 1 });
    await settle();
    for (const seat of [0, 1]) {
      expect(room.at(seat).connection.sent.map((m) => m.type)).toEqual(['room', 'room', 'state']);
      expect(lastRoom(room.at(seat))).toMatchObject({
        phase: 'playing',
        matchNo: 1,
        options: { target: 20 },
        proposal: null,
      });
      expect(received(room.at(seat).connection, 'state')[0]?.version).toBe(0);
    }
    expect((await storage.readMatch(`${room.roomId}-1`))?.header.options).toEqual({
      target: 20,
    });
  });

  it('does not start before seats.min is reached, even when every seat accepted', async () => {
    const { runtime } = setup(race, proposal);
    const room = await openRoom(runtime, 1);
    say(room.at(0).handler, { type: 'options', options: { target: 20 } });
    await settle();
    expect(lastRoom(room.at(0))?.phase).toBe('lobby');
    const guest = await join(runtime, { room: room.roomId });
    expect(lastRoom(guest)?.phase).toBe('lobby');
    say(guest.handler, { type: 'accept', n: 1 });
    await settle();
    expect(lastRoom(guest)?.phase).toBe('playing');
  });

  it('refuses start with not_host', async () => {
    const { runtime } = setup(race, proposal);
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    expect(room.at(0).connection.sent).toEqual([error('not_host')]);
  });

  it('sends invalid_options to the last proposer when the real seat count refuses the options', async () => {
    const { runtime } = setup(busyRace, proposal);
    const room = await openRoom(runtime, 3);
    say(room.at(1).handler, { type: 'options', options: { target: 5 } });
    say(room.at(0).handler, { type: 'accept', n: 1 });
    say(room.at(2).handler, { type: 'accept', n: 1 });
    await settle();
    expect(received(room.at(1).connection, 'error')).toEqual([error('invalid_options')]);
    expect(received(room.at(2).connection, 'error')).toEqual([]);
    expect(lastRoom(room.at(2))).toMatchObject({
      phase: 'lobby',
      proposal: { accepted: [0, 1, 2] },
    });
  });
});

describe('messages in the wrong phase', () => {
  it('answers not_playing to action and undo in the lobby', async () => {
    const { runtime } = setup(duel);
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'action', version: 0, action: { pick: 1 } });
    say(room.at(0).handler, { type: 'undo', version: 0 });
    await settle();
    expect(room.at(0).connection.sent).toEqual([error('not_playing'), error('not_playing')]);
  });

  it('answers not_lobby to options, accept and start during a match', async () => {
    const { runtime } = setup(duel);
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    clear(room.clients);
    say(room.at(0).handler, { type: 'options', options: null });
    say(room.at(1).handler, { type: 'accept', n: 1 });
    say(room.at(0).handler, { type: 'start' });
    await settle();
    expect(room.at(0).connection.sent).toEqual([error('not_lobby'), error('not_lobby')]);
    expect(room.at(1).connection.sent).toEqual([error('not_lobby')]);
  });

  it('answers not_playing to history', async () => {
    const { runtime } = setup(duel);
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'history', from: 0 });
    await settle();
    expect(room.at(0).connection.sent).toEqual([error('not_playing')]);
  });
});

describe('the seed of a match', () => {
  async function firstStates(seed: string) {
    const { runtime } = setup(race, { newSeed: () => seed });
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    return room.clients.map((client) => received(client.connection, 'state'));
  }

  it('gives the same first state with the same injected seed, and another with another', async () => {
    const first = await firstStates(SEED);
    expect(first.map((states) => states.length)).toEqual([1, 1]);
    expect(await firstStates(SEED)).toEqual(first);
    const other = await firstStates(OTHER_SEED);
    expect(other).not.toEqual(first);
  });

  it('stores the injected seed with the match', async () => {
    const { runtime, storage } = setup(race, { newSeed: () => SEED });
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    expect((await storage.readMatch(`${room.roomId}-1`))?.seed).toBe(SEED);
  });
});

describe('leaving the lobby', () => {
  it('marks the seat left, tells everyone, and lets the connection go', async () => {
    const { runtime, storage } = setup(race);
    const room = await openRoom(runtime, 3);
    say(room.at(1).handler, { type: 'leave' });
    await settle();
    const seats = [
      { connected: true, left: false },
      { connected: false, left: true },
      { connected: true, left: false },
    ];
    expect(room.at(1).connection.sent).toEqual([
      { type: 'room', room: expect.objectContaining({ you: 1, seats }) as unknown },
    ]);
    for (const seat of [0, 2]) {
      expect(room.at(seat).connection.sent).toEqual([
        { type: 'room', room: expect.objectContaining({ you: seat, seats }) as unknown },
      ]);
    }
    expect((await storage.listRooms())[0]?.seats.map((s) => s.left)).toEqual([false, true, false]);
    expect(room.at(1).connection.closedWith).toBeNull();
    clear(room.clients);
    say(room.at(1).handler, { type: 'start' });
    await settle();
    expect(room.at(1).connection.sent).toEqual([error('not_joined')]);
    room.at(1).handler.closed();
    await settle();
    expect(room.at(0).connection.sent).toEqual([]);
  });

  it('closes a seat or spectator that left and sends no hello within helloTimeoutMs', async () => {
    const { runtime, clock } = setup(duel, { room: { spectators: 1 } });
    const room = await openRoom(runtime, 2);
    const watcher = await join(runtime, { room: room.roomId, spectator: true });
    say(room.at(1).handler, { type: 'leave' });
    say(watcher.handler, { type: 'leave' });
    await settle();
    clock.advance(9_999);
    expect(room.at(1).connection.closedWith).toBeNull();
    expect(watcher.connection.closedWith).toBeNull();
    clock.advance(1);
    expect(room.at(1).connection.closedWith).toBe('hello_timeout');
    expect(watcher.connection.closedWith).toBe('hello_timeout');
    expect(room.at(0).connection.closedWith).toBeNull();
  });

  it('lets a connection that left join again before helloTimeoutMs', async () => {
    const { runtime, clock } = setup(duel);
    const room = await openRoom(runtime, 2);
    say(room.at(1).handler, { type: 'leave' });
    await settle();
    clock.advance(5_000);
    say(room.at(1).handler, { type: 'hello', room: room.roomId });
    await settle();
    expect(received(room.at(1).connection, 'welcome')[0]?.seat).toBe(1);
    expect(clock.pending()).toBe(0);
    clock.advance(10_000);
    expect(room.at(1).connection.closedWith).toBeNull();
  });

  it('hands the host over to the smallest remaining seat', async () => {
    const { runtime } = setup(race);
    const room = await openRoom(runtime, 3);
    say(room.at(1).handler, { type: 'leave' });
    say(room.at(0).handler, { type: 'leave' });
    await settle();
    expect(lastRoom(room.at(2))?.host).toBe(2);
  });

  it('refuses the token of a left seat with seat_left, and keeps the connection open', async () => {
    const { runtime } = setup(race);
    const room = await openRoom(runtime, 2);
    say(room.at(1).handler, { type: 'leave' });
    await settle();
    const back = await join(runtime, { room: room.roomId, token: nth(room.tokens, 1) });
    expect(back.connection.sent).toEqual([error('seat_left')]);
    expect(back.connection.closedWith).toBeNull();
  });

  it('frees a place for a newcomer when a seat leaves a full room, under seats.max', async () => {
    const { runtime, storage } = setup(duel);
    const room = await openRoom(runtime, 2);
    say(room.at(1).handler, { type: 'leave' });
    await settle();
    const newcomer = await join(runtime, { room: room.roomId });
    expect(received(newcomer.connection, 'welcome')[0]?.seat).toBe(1);
    expect(lastRoom(room.at(0))?.seats).toEqual([
      { connected: true, left: false },
      { connected: true, left: false },
    ]);
    expect((await storage.listRooms())[0]?.seats).toHaveLength(2);
    const full = await join(runtime, { room: room.roomId });
    expect(full.connection.sent).toEqual([error('room_full')]);
  });

  it('keeps the seat list within seats.max over repeated hello and leave', async () => {
    const { runtime, storage } = setup(duel);
    const room = await openRoom(runtime, 1);
    const looper = connectFake(runtime);
    const seats: Seat[] = [];
    for (let round = 0; round < 10; round++) {
      say(looper.handler, { type: 'hello', room: room.roomId });
      await settle();
      seats.push(received(looper.connection, 'welcome').at(-1)?.seat as Seat);
      expect((await storage.listRooms())[0]?.seats.length).toBeLessThanOrEqual(2);
      say(looper.handler, { type: 'leave' });
      await settle();
      expect((await storage.listRooms())[0]?.seats.length).toBeLessThanOrEqual(2);
    }
    expect(seats).toEqual(Array.from({ length: 10 }, () => 1));
  });

  it('compacts the left seats before seating a newcomer, with welcome to the moved seats', async () => {
    const { runtime, storage } = setup(race);
    const room = await openRoom(runtime, 4);
    const hashes = (await storage.listRooms())[0]?.seats.map((s) => s.tokenHash) ?? [];
    say(room.at(1).handler, { type: 'leave' });
    await settle();
    clear(room.clients);
    const newcomer = await join(runtime, { room: room.roomId });
    expect(room.at(0).connection.sent.map((m) => m.type)).toEqual(['room']);
    for (const [old, seat] of [
      [2, 1],
      [3, 2],
    ] as const) {
      const { sent } = room.at(old).connection;
      expect(sent.map((m) => m.type)).toEqual(['welcome', 'room']);
      expect(sent[0]).toEqual({ type: 'welcome', protocol: PROTOCOL_VERSION, seat });
      expect(lastRoom(room.at(old))?.you).toBe(seat);
    }
    expect(received(newcomer.connection, 'welcome')[0]?.seat).toBe(3);
    const [record] = await storage.listRooms();
    expect(record?.seats.slice(0, 3).map((s) => s.tokenHash)).toEqual([
      hashes[0],
      hashes[2],
      hashes[3],
    ]);
    expect(record?.seats.map((s) => s.left)).toEqual([false, false, false, false]);

    const gone = await join(runtime, { room: room.roomId, token: nth(room.tokens, 1) });
    expect(gone.connection.sent).toEqual([error('bad_token')]);
    expect(gone.connection.closedWith).toBe('refused');
    const back = await join(runtime, { room: room.roomId, token: nth(room.tokens, 3) });
    expect(back.connection.sent[0]).toEqual({
      type: 'welcome',
      protocol: PROTOCOL_VERSION,
      seat: 2,
    });
  });

  it('renumbers the host and the proposal on compaction', async () => {
    const { runtime } = setup(race, { room: { optionsBy: 'proposal' } });
    const room = await openRoom(runtime, 4);
    say(room.at(3).handler, { type: 'options', options: { target: 20 } });
    say(room.at(2).handler, { type: 'accept', n: 1 });
    say(room.at(0).handler, { type: 'leave' });
    await settle();
    const newcomer = await join(runtime, { room: room.roomId });
    expect(lastRoom(newcomer)).toMatchObject({
      you: 3,
      host: 0,
      proposal: { n: 1, options: { target: 20 }, by: 2, accepted: [1, 2] },
    });
  });

  it('drops the proposal of a seat that left on compaction', async () => {
    const { runtime } = setup(race, { room: { optionsBy: 'proposal' } });
    const room = await openRoom(runtime, 4);
    say(room.at(3).handler, { type: 'options', options: { target: 20 } });
    say(room.at(3).handler, { type: 'leave' });
    await settle();
    const newcomer = await join(runtime, { room: room.roomId });
    expect(lastRoom(newcomer)).toMatchObject({ you: 3, proposal: null });
  });

  it('makes a newcomer the host of a room every seat has left', async () => {
    const { runtime } = setup(duel);
    const room = await openRoom(runtime, 1);
    say(room.at(0).handler, { type: 'leave' });
    await settle();
    const newcomer = await join(runtime, { room: room.roomId });
    expect(lastRoom(newcomer)).toMatchObject({ you: 1, host: 1 });
  });

  it('drops the left seats at start, keeps the order, and sends welcome to the moved seats', async () => {
    const { runtime, storage } = setup(race);
    const room = await openRoom(runtime, 4);
    const hashes = (await storage.listRooms())[0]?.seats.map((s) => s.tokenHash) ?? [];
    say(room.at(1).handler, { type: 'leave' });
    await settle();
    clear(room.clients);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    expect(room.at(0).connection.sent.map((m) => m.type)).toEqual(['room', 'state']);
    expect(room.at(1).connection.sent).toEqual([]);
    for (const [old, seat] of [
      [2, 1],
      [3, 2],
    ] as const) {
      const { sent } = room.at(old).connection;
      expect(sent.map((m) => m.type)).toEqual(['welcome', 'room', 'state']);
      expect(sent[0]).toEqual({ type: 'welcome', protocol: PROTOCOL_VERSION, seat });
      expect(lastRoom(room.at(old))).toMatchObject({ you: seat, phase: 'playing' });
    }
    expect(lastRoom(room.at(0))?.seats).toHaveLength(3);
    const [record] = await storage.listRooms();
    expect(record?.seats.map((s) => s.tokenHash)).toEqual([hashes[0], hashes[2], hashes[3]]);
    expect(record?.host).toBe(0);
    expect((await storage.readMatch(`${room.roomId}-1`))?.header.seats).toBe(3);

    const back = await join(runtime, { room: room.roomId, token: nth(room.tokens, 3) });
    expect(back.connection.sent[0]).toEqual({
      type: 'welcome',
      protocol: PROTOCOL_VERSION,
      seat: 2,
    });
  });

  it('renumbers the host when an earlier seat left', async () => {
    const { runtime, storage } = setup(race);
    const room = await openRoom(runtime, 3);
    say(room.at(0).handler, { type: 'leave' });
    await settle();
    say(room.at(1).handler, { type: 'start' });
    await settle();
    expect(lastRoom(room.at(1))).toMatchObject({ phase: 'playing', you: 0, host: 0 });
    expect((await storage.listRooms())[0]?.host).toBe(0);
  });

  it('starts a proposal that every remaining seat accepted when a seat leaves', async () => {
    const { runtime } = setup(race, { room: { optionsBy: 'proposal' } });
    const room = await openRoom(runtime, 3);
    say(room.at(0).handler, { type: 'options', options: { target: 20 } });
    say(room.at(1).handler, { type: 'accept', n: 1 });
    say(room.at(2).handler, { type: 'leave' });
    await settle();
    expect(lastRoom(room.at(0))).toMatchObject({ phase: 'playing', seats: [{}, {}] });
    expect(received(room.at(2).connection, 'state')).toEqual([]);
  });

  it('answers unavailable when the departure cannot be stored, and keeps the seat', async () => {
    const storage = memoryStorage();
    let broken = false;
    const flaky: Storage = {
      ...storage,
      saveRoom: (record) =>
        broken ? Promise.reject(new Error('disk full')) : storage.saveRoom(record),
    };
    const { runtime } = setup(race, { storage: flaky });
    const room = await openRoom(runtime, 2);
    broken = true;
    say(room.at(1).handler, { type: 'leave' });
    await settle();
    expect(room.at(1).connection.sent).toEqual([error('unavailable')]);
    expect(room.at(0).connection.sent).toEqual([]);
    broken = false;
    say(room.at(1).handler, { type: 'leave' });
    await settle();
    expect(lastRoom(room.at(0))?.seats[1]).toEqual({ connected: false, left: true });
  });

  it('lets a spectator go, in the lobby and during a match', async () => {
    const { runtime } = setup(duel, { room: { spectators: 2 } });
    const room = await openRoom(runtime, 2);
    const early = await join(runtime, { room: room.roomId, spectator: true });
    const late = await join(runtime, { room: room.roomId, spectator: true });
    clear([...room.clients, early, late]);
    say(early.handler, { type: 'leave' });
    await settle();
    expect(early.connection.sent).toEqual([
      {
        type: 'room',
        room: expect.objectContaining({ you: 'spectator', spectators: 1 }) as unknown,
      },
    ]);
    expect(lastRoom(room.at(0))?.spectators).toBe(1);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    say(late.handler, { type: 'leave' });
    await settle();
    expect(lastRoom(room.at(1))).toMatchObject({ phase: 'playing', spectators: 0 });
  });
});

describe('joining a room with a match', () => {
  it('refuses a hello without token outside the lobby with room_full', async () => {
    const { runtime } = setup(race);
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    const late = await join(runtime, { room: room.roomId });
    expect(late.connection.sent).toEqual([error('room_full')]);
    expect(late.connection.closedWith).toBeNull();
  });

  it('sends state right after welcome and room to a seat that comes back', async () => {
    const { runtime } = setup(duel);
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    room.at(1).handler.closed();
    await settle();
    const back = await join(runtime, { room: room.roomId, token: nth(room.tokens, 1) });
    expect(back.connection.sent).toEqual([
      { type: 'welcome', protocol: PROTOCOL_VERSION, seat: 1 },
      {
        type: 'room',
        room: expect.objectContaining({ you: 1, phase: 'playing', matchNo: 1 }) as unknown,
      },
      duelStart(1),
    ]);
  });

  it('starts with a seat away, which gets its new seat and the state when it comes back', async () => {
    const { runtime } = setup(race, { newSeed: () => SEED });
    const room = await openRoom(runtime, 3);
    say(room.at(1).handler, { type: 'leave' });
    room.at(2).handler.closed();
    await settle();
    say(room.at(0).handler, { type: 'start' });
    await settle();
    expect(room.at(2).connection.sent.map((m) => m.type)).toEqual(['room']);
    expect(lastRoom(room.at(0))?.seats).toEqual([
      { connected: true, left: false },
      { connected: false, left: false },
    ]);
    const back = await join(runtime, { room: room.roomId, token: nth(room.tokens, 2) });
    expect(back.connection.sent.map((m) => m.type)).toEqual(['welcome', 'room', 'state']);
    expect(back.connection.sent[0]).toEqual({
      type: 'welcome',
      protocol: PROTOCOL_VERSION,
      seat: 1,
    });
    expect(received(back.connection, 'state')[0]?.legal).toEqual([]);
  });

  it('sends state to a spectator who joins during the match', async () => {
    const { runtime } = setup(duel, { room: { spectators: 1, provisional: 'everyone' } });
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    const watcher = await join(runtime, { room: room.roomId, spectator: true });
    expect(watcher.connection.sent.map((m) => m.type)).toEqual(['welcome', 'room', 'state']);
    expect(watcher.connection.sent[2]).toEqual(duelStart('spectator'));
  });
});

describe('a start that fails', () => {
  function flakyStorage() {
    const storage = memoryStorage();
    const broken = { createMatch: false, saveRoom: false };
    const flaky: Storage = {
      ...storage,
      createMatch: (id, header, seed) =>
        broken.createMatch
          ? Promise.reject(new Error('disk full'))
          : storage.createMatch(id, header, seed),
      saveRoom: (record) =>
        broken.saveRoom ? Promise.reject(new Error('disk full')) : storage.saveRoom(record),
    };
    return { storage: flaky, broken };
  }

  it('answers unavailable when the journal cannot be created, and stays in the lobby', async () => {
    const { storage, broken } = flakyStorage();
    const { runtime, logs } = setup(duel, { storage });
    const room = await openRoom(runtime, 2);
    broken.createMatch = true;
    say(room.at(0).handler, { type: 'start' });
    await settle();
    expect(room.at(0).connection.sent).toEqual([error('unavailable')]);
    expect(room.at(1).connection.sent).toEqual([]);
    expect(logs).toEqual([
      expect.objectContaining({ level: 'error', event: 'create_match_failed' }),
    ]);
    expect((await storage.listRooms())[0]?.phase).toBe('lobby');
    broken.createMatch = false;
    say(room.at(0).handler, { type: 'start' });
    await settle();
    expect(lastRoom(room.at(1))).toMatchObject({ phase: 'playing', matchNo: 1 });
  });

  it('answers unavailable when the room cannot be stored, and never reuses the match id', async () => {
    const { storage, broken } = flakyStorage();
    const { runtime, logs } = setup(duel, { storage });
    const room = await openRoom(runtime, 2);
    broken.saveRoom = true;
    say(room.at(0).handler, { type: 'start' });
    await settle();
    expect(room.at(0).connection.sent).toEqual([error('unavailable')]);
    expect(room.at(1).connection.sent).toEqual([]);
    expect(logs).toEqual([expect.objectContaining({ level: 'error', event: 'save_room_failed' })]);
    broken.saveRoom = false;
    say(room.at(0).handler, { type: 'start' });
    await settle();
    expect(lastRoom(room.at(1))).toMatchObject({ phase: 'playing', matchNo: 2 });
    expect((await storage.listRooms())[0]?.match).toBe(`${room.roomId}-2`);
  });

  it('answers unavailable when the match cannot start, and logs', async () => {
    const { runtime, logs, storage } = setup(duel, { newSeed: () => 'not a seed' });
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    expect(room.at(0).connection.sent).toEqual([error('unavailable')]);
    expect(logs).toEqual([
      expect.objectContaining({ level: 'error', event: 'start_match_failed' }),
    ]);
    expect(await storage.readMatch(`${room.roomId}-1`)).toBeNull();
  });
});
