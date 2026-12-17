import { describe, expect, it } from 'vitest';
import { counter } from '../../core/test/fixtures/counter.js';
import {
  memoryStorage,
  PROTOCOL_VERSION,
  type JournalLine,
  type RoomRecord,
  type Runtime,
  type Storage,
} from '../src/index.js';
import { duel } from './fixtures/duel.js';
import {
  clear,
  error,
  join,
  journal,
  lastRoom,
  nth,
  openRoom,
  received,
  say,
  settle,
  setup,
  START,
  type Client,
} from './helpers.js';

const ADD_1 = { type: 'add', n: 1 };

/** Opens a room of `seats` seats, starts its match, and clears what the seats received. */
async function started(runtime: Runtime, seats = 2) {
  const room = await openRoom(runtime, seats);
  say(room.at(0).handler, { type: 'start' });
  await settle();
  clear(room.clients);
  return room;
}

/**
 * Plays a `duel` match from its start to its end (seat 0 picks 3, then seat 1, shown version 1,
 * picks 1), and clears the messages.
 */
async function finishDuel(room: { at: (seat: number) => Client; clients: Client[] }) {
  say(room.at(0).handler, { type: 'action', version: 0, action: { pick: 3 } });
  await settle();
  say(room.at(1).handler, { type: 'action', version: 1, action: { pick: 1 } });
  await settle();
  expect(lastRoom(room.at(0))?.phase).toBe('over');
  clear(room.clients);
}

/** The end line `stopped / reason` of a match at `version`, at `at`. */
function stopped(version: number, reason: string, at = START): JournalLine {
  return {
    t: 'end',
    version,
    outcome: { status: 'stopped', reason } as Extract<JournalLine, { t: 'end' }>['outcome'],
    endedAt: new Date(at).toISOString(),
  };
}

describe('leaving during a match', () => {
  it("with onLeave 'stop', ends the match stopped / left", async () => {
    const { runtime, storage } = setup(counter);
    const room = await started(runtime);
    say(room.at(1).handler, { type: 'leave' });
    await settle();
    expect(await journal(storage, room.roomId)).toEqual([stopped(0, 'left')]);
    expect(lastRoom(room.at(0))).toMatchObject({
      phase: 'over',
      ending: { status: 'stopped', reason: 'left' },
      seats: [
        { connected: true, left: false },
        { connected: false, left: true },
      ],
    });
    expect(received(room.at(1).connection, 'room')).toHaveLength(1);
    expect(room.at(1).connection.closedWith).toBeNull();
    expect((await storage.listRooms())[0]).toMatchObject({
      phase: 'over',
      ending: { status: 'stopped', reason: 'left' },
    });
    const back = await join(runtime, { room: room.roomId, token: nth(room.tokens, 1) });
    expect(back.connection.sent).toEqual([error('seat_left')]);
    expect(back.connection.closedWith).toBeNull();
  });

  it("with 'default-actions', plays the defaultAction of the seat that left each time it is awaited", async () => {
    const { runtime, storage } = setup(counter, { room: { onLeave: 'default-actions' } });
    const room = await started(runtime);
    say(room.at(1).handler, { type: 'leave' });
    await settle();
    expect(await journal(storage, room.roomId)).toEqual([]);
    expect(lastRoom(room.at(0))).toMatchObject({ phase: 'playing', host: 0 });
    say(room.at(0).handler, { type: 'action', version: 0, action: { type: 'pass' } });
    await settle();
    expect(await journal(storage, room.roomId)).toEqual([
      { t: 'action', seat: 0, action: { type: 'pass' }, version: 1 },
      ...Array.from({ length: 10 }, (_, i) => ({
        t: 'action',
        seat: 1,
        action: ADD_1,
        version: i + 2,
        auto: 'left',
      })),
      {
        t: 'end',
        version: 11,
        outcome: { status: 'over', ranking: [[1], [0]], reason: 'target' },
        endedAt: new Date(START).toISOString(),
      },
    ]);
    expect(lastRoom(room.at(0))?.phase).toBe('over');
    const back = await join(runtime, { room: room.roomId, token: nth(room.tokens, 1) });
    expect(back.connection.sent).toEqual([error('seat_left')]);
    say(room.at(0).handler, { type: 'rematch' });
    await settle();
    expect(received(room.at(0).connection, 'error').at(-1)).toEqual(error('no_rematch'));
  });

  it("with 'default-actions', stops the match stopped / left once every seat has left", async () => {
    const { runtime, storage } = setup(counter, { room: { onLeave: 'default-actions' } });
    const room = await started(runtime);
    say(room.at(1).handler, { type: 'leave' });
    say(room.at(0).handler, { type: 'leave' });
    await settle();
    expect(await journal(storage, room.roomId)).toEqual([stopped(0, 'left')]);
    expect((await storage.listRooms())[0]).toMatchObject({
      phase: 'over',
      ending: { status: 'stopped', reason: 'left' },
      seats: [{ left: true }, { left: true }],
    });
  });

  it('hands the host over to the smallest remaining seat', async () => {
    const { runtime } = setup(counter, { room: { onLeave: 'default-actions' } });
    const room = await started(runtime, 3);
    say(room.at(0).handler, { type: 'leave' });
    await settle();
    expect(lastRoom(room.at(1))?.host).toBe(1);
  });

  it('retries the end of the match at the next event when the end line cannot be written', async () => {
    const inner = memoryStorage();
    let broken = false;
    const storage: Storage = {
      ...inner,
      appendLine: (id, line, expected) =>
        broken ? Promise.reject(new Error('disk full')) : inner.appendLine(id, line, expected),
    };
    const { runtime, logs } = setup(counter, { storage });
    const room = await started(runtime);
    broken = true;
    say(room.at(1).handler, { type: 'leave' });
    await settle();
    expect(lastRoom(room.at(0))?.phase).toBe('playing');
    expect(logs.map((entry) => entry.event)).toEqual(['end_match_failed']);
    broken = false;
    room.at(0).handler.closed();
    await settle();
    expect(await journal(storage, room.roomId)).toEqual([stopped(0, 'left')]);
    expect((await storage.listRooms())[0]?.phase).toBe('over');
  });
});

describe('rematch', () => {
  it("with options 'keep', starts match 2 once every seat asked, and not before", async () => {
    const { runtime, storage } = setup(duel);
    const room = await started(runtime);
    await finishDuel(room);
    say(room.at(0).handler, { type: 'rematch' });
    await settle();
    expect(lastRoom(room.at(1))).toMatchObject({ phase: 'over', matchNo: 1, rematch: [0] });
    expect(received(room.at(1).connection, 'state')).toEqual([]);
    expect(await storage.readMatch(`${room.roomId}-2`)).toBeNull();
    say(room.at(0).handler, { type: 'rematch' });
    await settle();
    expect(lastRoom(room.at(1))?.rematch).toEqual([0]);
    say(room.at(1).handler, { type: 'rematch' });
    await settle();
    for (const seat of [0, 1]) {
      expect(lastRoom(room.at(seat))).toMatchObject({
        phase: 'playing',
        matchNo: 2,
        rematch: [],
        ending: null,
      });
      expect(received(room.at(seat).connection, 'state').at(-1)).toMatchObject({
        version: 0,
        view: 'hidden',
      });
    }
    expect(await storage.readMatch(`${room.roomId}-2`)).toMatchObject({ lines: [] });
    expect((await storage.listRooms())[0]).toMatchObject({
      phase: 'playing',
      match: `${room.roomId}-2`,
      matchNo: 2,
    });
    say(room.at(1).handler, { type: 'action', version: 0, action: { pick: 2 } });
    await settle();
    expect(await journal(storage, room.roomId, 2)).toEqual([
      { t: 'action', seat: 1, action: { pick: 2 }, version: 1 },
    ]);
  });

  it('is refused in the lobby, during a match, and to a spectator', async () => {
    const { runtime } = setup(duel, { room: { spectators: 1 } });
    const room = await openRoom(runtime, 2);
    const watcher = await join(runtime, { room: room.roomId, spectator: true });
    clear(room.clients);
    say(room.at(0).handler, { type: 'rematch' });
    await settle();
    expect(room.at(0).connection.sent).toEqual([error('not_playing')]);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    clear([...room.clients, watcher]);
    say(room.at(0).handler, { type: 'rematch' });
    await settle();
    expect(room.at(0).connection.sent).toEqual([error('not_lobby')]);
    await finishDuel(room);
    clear([watcher]);
    say(watcher.handler, { type: 'rematch' });
    await settle();
    expect(watcher.connection.sent).toEqual([error('no_rematch')]);
  });

  it('is refused with no_rematch once a seat left after the end', async () => {
    const { runtime } = setup(duel);
    const room = await started(runtime);
    await finishDuel(room);
    say(room.at(0).handler, { type: 'rematch' });
    say(room.at(1).handler, { type: 'leave' });
    await settle();
    expect(lastRoom(room.at(0))).toMatchObject({ phase: 'over', host: 0 });
    clear(room.clients);
    say(room.at(0).handler, { type: 'rematch' });
    await settle();
    expect(room.at(0).connection.sent).toEqual([error('no_rematch')]);
    const back = await join(runtime, { room: room.roomId, token: nth(room.tokens, 1) });
    expect(back.connection.sent).toEqual([error('seat_left')]);
  });

  it("with seats 'shuffle', draws the seat order with randomInt and sends every seat its new seat", async () => {
    const draws: number[] = [];
    const picks = [2, 0, 0];
    const { runtime, storage } = setup(counter, {
      room: { rematch: { options: 'keep', seats: 'shuffle' } },
      randomInt: (max) => {
        draws.push(max);
        return picks[draws.length - 1] ?? 0;
      },
    });
    const room = await started(runtime, 3);
    for (let version = 0; version < 5; version++) {
      say(room.at(0).handler, { type: 'action', version, action: { type: 'add', n: 2 } });
    }
    await settle();
    clear(room.clients);
    for (const client of room.clients) say(client.handler, { type: 'rematch' });
    await settle();
    expect(draws).toEqual([3, 2, 1]);
    // New order [2, 0, 1]: old seat 0 is now seat 1, old 1 is now 2, old 2 is now 0.
    const expected = [1, 2, 0];
    const seats = room.clients.map((client) => received(client.connection, 'welcome'));
    expect(seats).toEqual(
      expected.map((seat) => [{ type: 'welcome', protocol: PROTOCOL_VERSION, seat }]),
    );
    expect(
      seats
        .flat()
        .map((welcome) => welcome.seat)
        .sort(),
    ).toEqual([0, 1, 2]);
    room.clients.forEach((client, old) => {
      expect(lastRoom(client)).toMatchObject({
        phase: 'playing',
        matchNo: 2,
        you: nth(expected, old),
        host: 1,
      });
    });
    expect((await storage.readMatch(`${room.roomId}-2`))?.header.seats).toBe(3);
    for (const client of room.clients) client.handler.closed();
    await settle();
    for (const [old, token] of room.tokens.entries()) {
      const back = await join(runtime, { room: room.roomId, token });
      expect(received(back.connection, 'welcome')).toEqual([
        { type: 'welcome', protocol: PROTOCOL_VERSION, seat: nth(expected, old) },
      ]);
    }
  });

  it("with options 'renegotiate', goes back to the lobby without a proposal, and sends no old state", async () => {
    const { runtime, storage } = setup(duel, {
      room: { rematch: { options: 'renegotiate', seats: 'keep' } },
    });
    const room = await started(runtime);
    await finishDuel(room);
    say(room.at(0).handler, { type: 'rematch' });
    say(room.at(1).handler, { type: 'rematch' });
    await settle();
    expect(lastRoom(room.at(0))).toMatchObject({
      phase: 'lobby',
      matchNo: 1,
      proposal: null,
      rematch: [],
    });
    expect(received(room.at(0).connection, 'state')).toEqual([]);
    expect(received(room.at(0).connection, 'welcome')).toEqual([]);
    expect(await storage.readMatch(`${room.roomId}-2`)).toBeNull();
    room.at(1).handler.closed();
    await settle();
    const back = await join(runtime, { room: room.roomId, token: nth(room.tokens, 1) });
    expect(back.connection.sent.map((message) => message.type)).toEqual(['welcome', 'room']);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    expect(lastRoom(back)).toMatchObject({ phase: 'playing', matchNo: 2 });
    expect(received(back.connection, 'state')).toHaveLength(1);
  });

  it("with options 'renegotiate' and seats 'shuffle', goes back to the lobby in a new seat order", async () => {
    const { runtime } = setup(duel, {
      room: { rematch: { options: 'renegotiate', seats: 'shuffle' } },
      randomInt: (max) => max - 1,
    });
    const room = await started(runtime);
    await finishDuel(room);
    say(room.at(0).handler, { type: 'rematch' });
    say(room.at(1).handler, { type: 'rematch' });
    await settle();
    expect(received(room.at(0).connection, 'welcome')).toEqual([
      { type: 'welcome', protocol: PROTOCOL_VERSION, seat: 1 },
    ]);
    expect(received(room.at(1).connection, 'welcome')).toEqual([
      { type: 'welcome', protocol: PROTOCOL_VERSION, seat: 0 },
    ]);
    expect(lastRoom(room.at(0))).toMatchObject({ phase: 'lobby', you: 1, host: 1 });
    say(room.at(0).handler, { type: 'start' });
    await settle();
    expect(lastRoom(room.at(1))).toMatchObject({ phase: 'playing', you: 0, matchNo: 2 });
  });

  it('starts on a rematch sent again after a start that failed', async () => {
    const inner = memoryStorage();
    let broken = false;
    const storage: Storage = {
      ...inner,
      createMatch: (id, header, seed) =>
        broken ? Promise.reject(new Error('disk full')) : inner.createMatch(id, header, seed),
    };
    const { runtime } = setup(duel, { storage });
    const room = await started(runtime);
    await finishDuel(room);
    broken = true;
    say(room.at(0).handler, { type: 'rematch' });
    say(room.at(1).handler, { type: 'rematch' });
    await settle();
    expect(received(room.at(1).connection, 'error')).toEqual([error('unavailable')]);
    expect(lastRoom(room.at(0))).toMatchObject({ phase: 'over', rematch: [0, 1] });
    broken = false;
    say(room.at(1).handler, { type: 'rematch' });
    await settle();
    expect(lastRoom(room.at(0))).toMatchObject({ phase: 'playing', matchNo: 2 });
  });

  it('answers unavailable when the request or the return to the lobby cannot be stored', async () => {
    const inner = memoryStorage();
    let refuse: ((record: RoomRecord) => boolean) | null = null;
    const storage: Storage = {
      ...inner,
      saveRoom: (record) =>
        refuse?.(record) === true ? Promise.reject(new Error('disk full')) : inner.saveRoom(record),
    };
    const { runtime } = setup(duel, {
      storage,
      room: { rematch: { options: 'renegotiate', seats: 'keep' } },
    });
    const room = await started(runtime);
    await finishDuel(room);
    refuse = (record) => record.rematch.length > 0;
    say(room.at(0).handler, { type: 'rematch' });
    await settle();
    expect(room.at(0).connection.sent).toEqual([error('unavailable')]);
    expect(room.at(1).connection.sent).toEqual([]);
    refuse = (record) => record.phase === 'lobby';
    say(room.at(0).handler, { type: 'rematch' });
    say(room.at(1).handler, { type: 'rematch' });
    await settle();
    expect(received(room.at(1).connection, 'error')).toEqual([error('unavailable')]);
    expect(lastRoom(room.at(0))).toMatchObject({ phase: 'over', rematch: [0, 1] });
    refuse = null;
    say(room.at(1).handler, { type: 'rematch' });
    await settle();
    expect(lastRoom(room.at(0))).toMatchObject({ phase: 'lobby', rematch: [] });
  });
});
