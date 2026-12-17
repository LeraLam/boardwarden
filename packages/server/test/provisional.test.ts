import { defineGame } from '@boardwarden/core';
import type { Seat, Viewer } from '@boardwarden/core';
import { describe, expect, it } from 'vitest';
import { counter, type CounterState } from '../../core/test/fixtures/counter.js';
import {
  memoryStorage,
  type RoomConfig,
  type Runtime,
  type ServerMessage,
  type Storage,
} from '../src/index.js';
import { clear, error, join, nth, openRoom, say, settle, setup } from './helpers.js';

const EVERY_ACTION = [{ type: 'add', n: 1 }, { type: 'add', n: 2 }, { type: 'pass' }];

/** The `state` of a running `counter` match whose view is `view`, as `viewer` sees it. */
function counterState(
  version: number,
  viewer: Viewer,
  view: Partial<CounterState>,
  canUndo = false,
): ServerMessage {
  const full: CounterState = { total: 0, active: 0, seats: 2, winner: null, ...view };
  return {
    type: 'state',
    version,
    view: full,
    awaiting: [{ seat: full.active, kind: 'play' }],
    legal: viewer === full.active ? EVERY_ACTION : [],
    canUndo,
    result: { status: 'playing' },
  };
}

/** Starts a `counter` match with two seats and a spectator, and clears what they received. */
async function playing(runtime: Runtime) {
  const room = await openRoom(runtime, 2);
  const watcher = await join(runtime, { room: room.roomId, spectator: true });
  say(room.at(0).handler, { type: 'start' });
  await settle();
  const all = [...room.clients, watcher];
  clear(all);
  return { ...room, watcher, all };
}

function start(provisional: RoomConfig['provisional'], storage?: Storage) {
  return setup(counter, {
    room: { provisional, spectators: 1 },
    ...(storage === undefined ? {} : { storage }),
  });
}

describe("provisional actions seen by their author only ('author-only')", () => {
  it('send the provisional state to its author alone, and its undo too', async () => {
    const { runtime, storage } = start('author-only');
    const room = await playing(runtime);
    say(room.at(0).handler, { type: 'action', version: 0, action: { type: 'add', n: 1 } });
    await settle();
    expect(room.at(0).connection.sent).toEqual([counterState(1, 0, { total: 1 }, true)]);
    expect(room.at(1).connection.sent).toEqual([]);
    expect(room.watcher.connection.sent).toEqual([]);
    say(room.at(0).handler, { type: 'undo', version: 1 });
    await settle();
    expect(room.at(0).connection.sent).toEqual([
      counterState(1, 0, { total: 1 }, true),
      counterState(2, 0, {}),
    ]);
    expect(room.at(1).connection.sent).toEqual([]);
    expect(room.watcher.connection.sent).toEqual([]);
    expect((await storage.readMatch(`${room.roomId}-1`))?.lines).toEqual([
      { t: 'action', seat: 0, action: { type: 'add', n: 1 }, version: 1 },
      { t: 'undo', seat: 0, version: 2 },
    ]);
  });

  it('show the others the new total once the turn is passed', async () => {
    const { runtime } = start('author-only');
    const room = await playing(runtime);
    say(room.at(0).handler, { type: 'action', version: 0, action: { type: 'add', n: 2 } });
    say(room.at(0).handler, { type: 'action', version: 1, action: { type: 'pass' } });
    await settle();
    expect(room.at(1).connection.sent).toEqual([counterState(2, 1, { total: 2, active: 1 })]);
    expect(room.watcher.connection.sent).toEqual([
      counterState(2, 'spectator', { total: 2, active: 1 }),
    ]);
    say(room.at(1).handler, { type: 'action', version: 2, action: { type: 'pass' } });
    await settle();
    expect(room.at(1).connection.sent.at(-1)).toEqual(counterState(3, 1, { total: 2 }));
  });

  it('let another seat undo nothing, and give away no version by a stale answer', async () => {
    const { runtime } = start('author-only');
    const room = await playing(runtime);
    say(room.at(0).handler, { type: 'action', version: 0, action: { type: 'add', n: 1 } });
    await settle();
    say(room.at(1).handler, { type: 'undo', version: 0 });
    say(room.at(1).handler, { type: 'action', version: 1, action: { type: 'pass' } });
    await settle();
    expect(room.at(1).connection.sent).toEqual([
      error('nothing_to_undo'),
      error('stale_version'),
      counterState(0, 1, {}),
    ]);
  });
});

describe("provisional actions seen by everyone ('everyone')", () => {
  it('send every provisional state, and its undo, to everyone', async () => {
    const { runtime } = start('everyone');
    const room = await playing(runtime);
    say(room.at(0).handler, { type: 'action', version: 0, action: { type: 'add', n: 1 } });
    say(room.at(0).handler, { type: 'action', version: 1, action: { type: 'add', n: 2 } });
    say(room.at(0).handler, { type: 'undo', version: 2 });
    await settle();
    expect(room.at(1).connection.sent).toEqual([
      counterState(1, 1, { total: 1 }),
      counterState(2, 1, { total: 3 }),
      counterState(3, 1, { total: 1 }),
    ]);
    expect(room.watcher.connection.sent).toHaveLength(3);
    expect(room.at(0).connection.sent.at(-1)).toEqual(counterState(3, 0, { total: 1 }, true));
  });
});

describe('undo', () => {
  it('without a provisional action gets nothing_to_undo', async () => {
    const { runtime, storage } = start('author-only');
    const room = await playing(runtime);
    say(room.at(0).handler, { type: 'undo', version: 0 });
    await settle();
    expect(room.at(0).connection.sent).toEqual([error('nothing_to_undo')]);
    expect((await storage.readMatch(`${room.roomId}-1`))?.lines).toEqual([]);
  });

  it('on an old version gets stale_version and the current state again', async () => {
    const { runtime } = start('author-only');
    const room = await playing(runtime);
    say(room.at(0).handler, { type: 'action', version: 0, action: { type: 'add', n: 1 } });
    say(room.at(0).handler, { type: 'undo', version: 0 });
    await settle();
    expect(room.at(0).connection.sent).toEqual([
      counterState(1, 0, { total: 1 }, true),
      error('stale_version'),
      counterState(1, 0, { total: 1 }, true),
    ]);
  });

  it('that cannot be written gets unavailable, and nothing changes', async () => {
    const inner = memoryStorage();
    let broken = false;
    const storage: Storage = {
      ...inner,
      appendLine: (id, line, expected) =>
        broken ? Promise.reject(new Error('disk full')) : inner.appendLine(id, line, expected),
    };
    const { runtime, logs } = start('author-only', storage);
    const room = await playing(runtime);
    say(room.at(0).handler, { type: 'action', version: 0, action: { type: 'add', n: 1 } });
    await settle();
    broken = true;
    say(room.at(0).handler, { type: 'undo', version: 1 });
    await settle();
    expect(room.at(0).connection.sent.at(-1)).toEqual(error('unavailable'));
    expect(logs).toEqual([expect.objectContaining({ event: 'append_line_failed' })]);
    broken = false;
    say(room.at(0).handler, { type: 'undo', version: 1 });
    await settle();
    expect(room.at(0).connection.sent.at(-1)).toEqual(counterState(2, 0, {}));
  });
});

describe('the version a newcomer receives', () => {
  it('is the one its seat had before, when it reconnects during a provisional action', async () => {
    const { runtime } = start('author-only');
    const room = await playing(runtime);
    say(room.at(0).handler, { type: 'action', version: 0, action: { type: 'add', n: 1 } });
    await settle();
    const back = await join(runtime, { room: room.roomId, token: nth(room.tokens, 1) });
    expect(back.connection.sent.at(-1)).toEqual(counterState(0, 1, {}));
    say(back.handler, { type: 'action', version: 0, action: { type: 'pass' } });
    await settle();
    expect(back.connection.sent.at(-1)).toEqual(error('not_awaited'));
    say(room.at(0).handler, { type: 'action', version: 1, action: { type: 'pass' } });
    await settle();
    expect(back.connection.sent.at(-1)).toEqual(counterState(2, 1, { total: 1, active: 1 }));
  });

  it('is the one spectators had before, for a spectator who joins during a provisional action', async () => {
    const { runtime } = setup(counter, { room: { spectators: 2 } });
    const room = await playing(runtime);
    say(room.at(0).handler, { type: 'action', version: 0, action: { type: 'add', n: 1 } });
    await settle();
    const late = await join(runtime, { room: room.roomId, spectator: true });
    expect(late.connection.sent.at(-1)).toEqual(counterState(0, 'spectator', {}));
  });

  it('follows the changes its seat missed while away, without the provisional ones', async () => {
    const { runtime } = start('author-only');
    const room = await openRoom(runtime, 3);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    room.at(2).handler.closed();
    say(room.at(0).handler, { type: 'action', version: 0, action: { type: 'pass' } });
    await settle();
    say(room.at(1).handler, { type: 'action', version: 1, action: { type: 'add', n: 2 } });
    await settle();
    const back = await join(runtime, { room: room.roomId, token: nth(room.tokens, 2) });
    expect(back.connection.sent.at(-1)).toEqual(counterState(1, 2, { seats: 3, active: 1 }));
  });
});

/** State of `claim`: who claimed first, and whether the claim is confirmed. */
interface ClaimState {
  readonly claimed: Seat | null;
  readonly done: boolean;
}

/**
 * Both seats may claim at once; the first claim is undoable until its author confirms it. A claim
 * removes the other seat from `awaiting`: the case the documented limit of `legal` is about.
 */
const claim = defineGame<ClaimState, { readonly type: 'claim' | 'confirm' }, null>({
  name: 'claim',
  version: '1.0.0',
  seats: { min: 2, max: 2 },
  setup: () => ({ claimed: null, done: false }),
  awaiting: (state) => {
    if (state.done) return [];
    if (state.claimed === null) {
      return [
        { seat: 0, kind: 'claim' },
        { seat: 1, kind: 'claim' },
      ];
    }
    return [{ seat: state.claimed, kind: 'confirm' }];
  },
  legalActions: (state, seat) => {
    if (state.done) return [];
    if (state.claimed === null) return [{ type: 'claim' }];
    return seat === state.claimed ? [{ type: 'confirm' }] : [];
  },
  apply: (state, seat, action) =>
    action.type === 'claim' ? { ...state, claimed: seat } : { ...state, done: true },
  defaultAction: (state) => ({ type: state.claimed === null ? 'claim' : 'confirm' }),
  viewFor: () => null,
  result: (state) =>
    state.done && state.claimed !== null
      ? { status: 'over', ranking: [[state.claimed], [1 - state.claimed]], reason: 'claimed' }
      : { status: 'playing' },
  isUndoable: (_before, _seat, action) => action.type === 'claim',
});

describe('the documented limit of legal', () => {
  it('shows another seat, through its legal, a provisional action that removes it from awaiting', async () => {
    const { runtime } = setup(claim);
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    clear(room.clients);
    say(room.at(0).handler, { type: 'action', version: 0, action: { type: 'claim' } });
    await settle();
    expect(room.at(1).connection.sent).toEqual([
      {
        type: 'state',
        version: 1,
        view: null,
        awaiting: [
          { seat: 0, kind: 'claim' },
          { seat: 1, kind: 'claim' },
        ],
        legal: [],
        canUndo: false,
        result: { status: 'playing' },
      },
    ]);
  });
});
