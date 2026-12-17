import { describe, expect, it } from 'vitest';
import { counter } from '../../core/test/fixtures/counter.js';
import { DEFAULT_ROOM_CONFIG, memoryStorage, type RoomRecord, type Storage } from '../src/index.js';
import { Room } from '../src/room.js';
import { error, openRoom, received, say, settle, setup } from './helpers.js';

const ADD_1 = { type: 'add', n: 1 };

/** A host logger that always fails, as a JSON logger may on a BigInt or a cycle. */
function throwing(): never {
  throw new Error('the logger failed');
}

const record: RoomRecord = {
  id: 'r1',
  game: 'counter',
  createdAt: 0,
  lastActivity: 0,
  owner: 'hash-0',
  phase: 'lobby',
  host: 0,
  seats: [{ tokenHash: 'hash-0', left: false }],
  options: null,
  proposal: null,
  match: null,
  matchNo: 0,
  rematch: [],
  ending: null,
};

describe('Room.run', () => {
  it('never rejects, and runs the next task, when the error handler throws too', async () => {
    const settings = { minSeats: 2, maxSeats: 3, config: DEFAULT_ROOM_CONFIG };
    const room = new Room(record, null, settings, throwing);
    const ran: string[] = [];
    await expect(
      room.run(() => {
        throw new Error('the task failed');
      }),
    ).resolves.toBeUndefined();
    await room.run(() => {
      ran.push('next');
    });
    expect(ran).toEqual(['next']);
  });
});

describe('a log callback that throws', () => {
  it('does not break a room: the seat is told, and the next message is served', async () => {
    const base = memoryStorage();
    let failing = false;
    const storage: Storage = {
      ...base,
      appendLine: (...args) =>
        failing ? Promise.reject(new Error('disk full')) : base.appendLine(...args),
    };
    const { runtime } = setup(counter, { storage, log: throwing });
    const room = await openRoom(runtime, 2);
    say(room.at(0).handler, { type: 'start' });
    await settle();
    failing = true;
    say(room.at(0).handler, { type: 'action', version: 0, action: ADD_1 });
    await settle();
    expect(received(room.at(0).connection, 'error')).toEqual([error('unavailable')]);
    failing = false;
    say(room.at(0).handler, { type: 'action', version: 0, action: ADD_1 });
    await settle();
    expect(received(room.at(0).connection, 'state').at(-1)).toMatchObject({ version: 1 });
    await runtime.close();
  });
});
