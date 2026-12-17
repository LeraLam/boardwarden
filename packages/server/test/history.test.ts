import { canonical, defineGame } from '@boardwarden/core';
import { describe, expect, it } from 'vitest';
import { counter, type CounterState } from '../../core/test/fixtures/counter.js';
import { memoryStorage, type ServerMessage, type Storage } from '../src/index.js';
import { connectFake } from '../src/testing/index.js';
import { duel } from './fixtures/duel.js';
import {
  error,
  join,
  journal,
  nth,
  openRoom,
  received,
  say,
  settle,
  setup,
  type Client,
} from './helpers.js';

const ADD_1 = { type: 'add', n: 1 };
const ADD_2 = { type: 'add', n: 2 };
const PASS = { type: 'pass' };

type HistoryMessage = Extract<ServerMessage, { type: 'history' }>;
type Entry = HistoryMessage['entries'][number];

/**
 * The history a connection witnessed: the views of the `state` messages it received, without
 * consecutive repeats, after version `since` (ruling F31).
 */
function witnessed(client: Client, since: number): Entry[] {
  const entries: Entry[] = [];
  let last: string | null = null;
  for (const { version, view } of received(client.connection, 'state')) {
    const key = canonical(view);
    if (key === last) continue;
    last = key;
    entries.push({ version, view });
  }
  return entries.filter((entry) => entry.version > since);
}

/** The history pages a client received. */
const pages = (client: Client): HistoryMessage[] => received(client.connection, 'history');

/** A `counter` view, for the entries written by hand. */
const view = (fields: Partial<CounterState>): CounterState => ({
  total: 0,
  active: 0,
  seats: 2,
  winner: null,
  ...fields,
});

/**
 * A two-seat `counter` match, author-only, watched by a spectator: seat 0 adds 1 and undoes it,
 * adds 2 and passes; seat 1 adds 1 and passes; seat 0 adds 1, still provisional. Its seats and
 * spectator stayed connected throughout: they are the witnesses.
 */
async function played(storage: Storage = memoryStorage(), maxHistoryEntries?: number) {
  const env = setup(counter, {
    storage,
    room: { spectators: 2 },
    ...(maxHistoryEntries === undefined ? {} : { limits: { maxHistoryEntries } }),
  });
  const room = await openRoom(env.runtime, 2);
  const watcher = await join(env.runtime, { room: room.roomId, spectator: true });
  say(room.at(0).handler, { type: 'start' });
  await settle();
  const host = room.at(0).handler;
  const guest = room.at(1).handler;
  say(host, { type: 'action', version: 0, action: ADD_1 });
  say(host, { type: 'undo', version: 1 });
  say(host, { type: 'action', version: 2, action: ADD_2 });
  say(host, { type: 'action', version: 3, action: PASS });
  say(guest, { type: 'action', version: 4, action: ADD_1 });
  say(guest, { type: 'action', version: 5, action: PASS });
  say(host, { type: 'action', version: 6, action: ADD_1 });
  await settle();
  return { ...env, ...room, watcher };
}

describe('the history of a seat', () => {
  it('is what the seat saw while connected, its provisional states included, at the same versions', async () => {
    const { runtime, roomId, tokens, at } = await played();
    const seat0 = witnessed(at(0), 0);
    const seat1 = witnessed(at(1), 0);
    expect(seat0).toEqual([
      { version: 1, view: view({ total: 1 }) },
      { version: 2, view: view({}) },
      { version: 3, view: view({ total: 2 }) },
      { version: 4, view: view({ total: 2, active: 1 }) },
      { version: 6, view: view({ total: 3 }) },
      { version: 7, view: view({ total: 4 }) },
    ]);
    // Seat 1 never saw seat 0's provisional actions, nor the versions they made: a seat is sent
    // a version only when what it is shown changes, so its versions skip the hidden ones.
    expect(seat1).toEqual([
      { version: 4, view: view({ total: 2, active: 1 }) },
      { version: 5, view: view({ total: 3, active: 1 }) },
      { version: 6, view: view({ total: 3 }) },
    ]);

    const back1 = await join(runtime, { room: roomId, token: nth(tokens, 1), since: 0 });
    expect(back1.connection.sent.map((message) => message.type)).toEqual([
      'welcome',
      'room',
      'state',
      'history',
    ]);
    expect(pages(back1)).toEqual([{ type: 'history', entries: seat1, next: null }]);
    const back0 = await join(runtime, { room: roomId, token: nth(tokens, 0), since: 0 });
    expect(pages(back0)).toEqual([{ type: 'history', entries: seat0, next: null }]);
  });

  it('starts after since, and answers a history request the same way', async () => {
    const { runtime, roomId, tokens, at } = await played();
    const seat0 = witnessed(at(0), 3);
    const back = await join(runtime, { room: roomId, token: nth(tokens, 0), since: 3 });
    expect(pages(back)).toEqual([{ type: 'history', entries: seat0, next: null }]);
    say(back.handler, { type: 'history', from: 3 });
    await settle();
    expect(pages(back)).toEqual([
      { type: 'history', entries: seat0, next: null },
      { type: 'history', entries: seat0, next: null },
    ]);
  });

  it('is the same after a restart, recomputed from the journal', async () => {
    const storage = memoryStorage();
    const first = await played(storage);
    const seat0 = witnessed(first.at(0), 0);
    const seat1 = witnessed(first.at(1), 0);
    const spectator = witnessed(first.watcher, 0);
    await first.runtime.close();

    const { runtime } = setup(counter, { storage, room: { spectators: 2 } });
    expect(await runtime.start()).toEqual({ restored: 1, stopped: [] });
    const back0 = await join(runtime, {
      room: first.roomId,
      token: nth(first.tokens, 0),
      since: 0,
    });
    const back1 = await join(runtime, {
      room: first.roomId,
      token: nth(first.tokens, 1),
      since: 0,
    });
    const late = await join(runtime, { room: first.roomId, spectator: true, since: 0 });
    expect(pages(back0)).toEqual([{ type: 'history', entries: seat0, next: null }]);
    expect(pages(back1)).toEqual([{ type: 'history', entries: seat1, next: null }]);
    expect(pages(late)).toEqual([{ type: 'history', entries: spectator, next: null }]);
  });

  it('gives a spectator the views of the spectators', async () => {
    const { runtime, roomId, watcher } = await played();
    const seen = witnessed(watcher, 0);
    expect(seen).toEqual([
      { version: 4, view: view({ total: 2, active: 1 }) },
      { version: 6, view: view({ total: 3 }) },
    ]);
    const late = await join(runtime, { room: roomId, spectator: true });
    say(late.handler, { type: 'history', from: 0 });
    await settle();
    expect(pages(late)).toEqual([{ type: 'history', entries: seen, next: null }]);
  });

  it('comes in pages of maxHistoryEntries', async () => {
    const { at } = await played(memoryStorage(), 2);
    const seat0 = witnessed(at(0), 0);
    say(at(0).handler, { type: 'history', from: 0 });
    await settle();
    say(at(0).handler, { type: 'history', from: 2 });
    await settle();
    for (const from of [4, 7, 100]) {
      say(at(0).handler, { type: 'history', from });
      await settle();
    }
    expect(pages(at(0))).toEqual([
      { type: 'history', entries: seat0.slice(0, 2), next: 2 },
      { type: 'history', entries: seat0.slice(2, 4), next: 4 },
      { type: 'history', entries: seat0.slice(4), next: null },
      { type: 'history', entries: [], next: null },
      { type: 'history', entries: [], next: null },
    ]);
  });

  it('follows the journal after a rollback, its rollback line included', async () => {
    const { runtime, storage, roomId, at } = await played();
    await runtime.rollback(roomId, 2);
    await settle();
    expect((await journal(storage, roomId)).at(-1)).toEqual({ t: 'rollback', to: 2, version: 8 });
    say(at(0).handler, { type: 'history', from: 0 });
    say(at(1).handler, { type: 'history', from: 0 });
    await settle();
    const seat0 = witnessed(at(0), 0);
    const seat1 = witnessed(at(1), 0);
    expect(seat0.at(-1)).toEqual({ version: 8, view: view({}) });
    expect(seat1.at(-1)).toEqual({ version: 8, view: view({}) });
    expect(pages(at(0))).toEqual([{ type: 'history', entries: seat0, next: null }]);
    expect(pages(at(1))).toEqual([{ type: 'history', entries: seat1, next: null }]);
  });

  it('of a stopped match ends with its last state', async () => {
    const { runtime, roomId, at } = await played();
    await runtime.stop(roomId);
    say(at(1).handler, { type: 'history', from: 0 });
    await settle();
    const seat1 = witnessed(at(1), 0);
    expect(seat1.at(-1)?.version).toBe(6);
    expect(pages(at(1))).toEqual([{ type: 'history', entries: seat1, next: null }]);
  });

  it('drops the repeated views of a seat whose state changed elsewhere (duel)', async () => {
    const { runtime } = setup(duel);
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    say(room.at(0).handler, { type: 'action', version: 0, action: { pick: 2 } });
    await settle();
    say(room.at(1).handler, { type: 'action', version: 1, action: { pick: 3 } });
    await settle();
    // Seat 1 received 'hidden' twice: its awaiting changed, its view did not.
    expect(received(room.at(1).connection, 'state').map((state) => state.view)).toEqual([
      'hidden',
      'hidden',
      { picks: [2, 3] },
    ]);
    const seen = witnessed(room.at(1), 0);
    expect(seen).toEqual([{ version: 2, view: { picks: [2, 3] } }]);
    const back = await join(runtime, { room: room.roomId, token: nth(room.tokens, 1), since: 0 });
    expect(pages(back)).toEqual([{ type: 'history', entries: seen, next: null }]);
  });
});

describe('a history request', () => {
  it('gets unavailable while another one of its connection is pending, and is served after', async () => {
    const { at } = await played();
    const seat0 = witnessed(at(0), 0);
    const client = at(0);
    client.connection.sent.length = 0;
    say(client.handler, { type: 'history', from: 0 });
    say(client.handler, { type: 'history', from: 2 });
    // Another connection is not held back by this one.
    say(at(1).handler, { type: 'history', from: 0 });
    await settle();
    expect(client.connection.sent).toEqual([
      error('unavailable'),
      { type: 'history', entries: seat0, next: null },
    ]);
    expect(pages(at(1))).toHaveLength(1);
    say(client.handler, { type: 'history', from: 2 });
    await settle();
    expect(client.connection.sent.at(-1)).toEqual({
      type: 'history',
      entries: seat0.slice(2),
      next: null,
    });
  });

  it('gets unavailable while the history of its hello with since is pending', async () => {
    const { runtime, roomId, tokens } = await played();
    const back = connectFake(runtime);
    say(back.handler, { type: 'hello', room: roomId, token: nth(tokens, 1), since: 0 });
    say(back.handler, { type: 'history', from: 0 });
    await settle();
    expect(back.connection.sent.map((message) => message.type)).toEqual([
      'error',
      'welcome',
      'room',
      'state',
      'history',
    ]);
    expect(back.connection.sent[0]).toEqual(error('unavailable'));
    say(back.handler, { type: 'history', from: 0 });
    await settle();
    expect(pages(back)).toHaveLength(2);
  });

  it('gets not_playing in the lobby, and a hello with since there gets no history', async () => {
    const { runtime } = setup(counter);
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'history', from: 0 });
    await settle();
    expect(room.at(0).connection.sent).toEqual([error('not_playing')]);
    const back = await join(runtime, { room: room.roomId, token: nth(room.tokens, 1), since: 0 });
    expect(back.connection.sent.map((message) => message.type)).toEqual(['welcome', 'room']);
  });

  it('gets unavailable when the journal cannot be read, and the failure is logged', async () => {
    const inner = memoryStorage();
    let reading: 'ok' | 'throw' | 'missing' = 'ok';
    const storage: Storage = {
      ...inner,
      readMatch: (id) => {
        if (reading === 'throw') return Promise.reject(new Error('disk gone'));
        if (reading === 'missing') return Promise.resolve(null);
        return inner.readMatch(id);
      },
    };
    const { at, logs } = await played(storage);
    reading = 'throw';
    say(at(0).handler, { type: 'history', from: 0 });
    await settle();
    reading = 'missing';
    say(at(0).handler, { type: 'history', from: 0 });
    await settle();
    expect(received(at(0).connection, 'error')).toEqual([
      error('unavailable'),
      error('unavailable'),
    ]);
    expect(logs).toEqual([
      expect.objectContaining({ level: 'error', event: 'history_failed' }),
      expect.objectContaining({ level: 'error', event: 'history_failed' }),
    ]);
  });

  it('gets unavailable for a match whose game version is unknown', async () => {
    const counter2 = defineGame({ ...counter, version: '2.0.0' });
    const storage = memoryStorage();
    const first = setup(counter2, { storage });
    const opened = await openRoom(first.runtime, 2);
    say(opened.at(0).handler, { type: 'start' });
    say(opened.at(0).handler, { type: 'action', version: 0, action: ADD_1 });
    await settle();
    await first.runtime.close();

    const { runtime, logs } = setup(counter, { storage });
    expect(await runtime.start()).toEqual({
      restored: 0,
      stopped: [{ room: opened.roomId, reason: 'game_version_unavailable' }],
    });
    const back = await join(runtime, {
      room: opened.roomId,
      token: nth(opened.tokens, 0),
      since: 0,
    });
    expect(back.connection.sent.at(-1)).toEqual(error('unavailable'));
    expect(logs.at(-1)).toMatchObject({ level: 'error', event: 'history_failed' });
  });
});
