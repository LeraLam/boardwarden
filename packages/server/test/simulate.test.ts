import { defineGame } from '@boardwarden/core';
import { describe, expect, it } from 'vitest';
import { counter } from '../../core/test/fixtures/counter.js';
import { race } from '../../core/test/fixtures/race.js';
import { memoryStorage, type JournalLine, type Storage } from '../src/index.js';
import { simulateMatch } from '../src/testing/index.js';
import { duel } from './fixtures/duel.js';

const SEED = '00112233445566778899aabbccddeeff';
const OTHER_SEED = 'ffeeddccbbaa99887766554433221100';
const PASS = { type: 'pass' } as const;

/** The `auto` reasons of the journal lines, in order, `-` for a line a player sent. */
const autos = (lines: readonly JournalLine[]): string[] =>
  lines.flatMap((line) => (line.t === 'action' ? [line.auto ?? '-'] : []));

describe('simulateMatch', () => {
  it('plays a counter match to its end, and its journal ends with the end line', async () => {
    const report = await simulateMatch(counter, { seats: 2, seed: SEED });
    expect(report.ending?.status).toBe('over');
    expect(report.match.lines.at(-1)).toMatchObject({ t: 'end', outcome: report.ending });
    expect(report.match.header).toMatchObject({ game: 'counter', seats: 2 });
    expect(report.steps).toBeGreaterThan(0);
    // Every action was sent by the simulated players, none by the server.
    expect(autos(report.match.lines).every((reason) => reason === '-')).toBe(true);
    // Only seats were present, and no one was refused anything.
    expect(new Set(report.messages.map(({ to }) => to))).toEqual(new Set([0, 1]));
    expect(report.messages.some(({ message }) => message.type === 'error')).toBe(false);
  });

  it('plays duel, where both seats are awaited together, to its end', async () => {
    const report = await simulateMatch(duel, { seats: 2, seed: SEED });
    expect(report.ending?.status).toBe('over');
    expect(report.match.lines.map((line) => line.t)).toEqual(['action', 'action', 'end']);
    expect(report.match.lines.slice(0, 2)).toMatchObject([
      { t: 'action', seat: 0 },
      { t: 'action', seat: 1 },
    ]);
  });

  it('plays the defaultAction of a seat disconnected longer than the grace delay', async () => {
    const report = await simulateMatch(counter, {
      seats: 2,
      seed: SEED,
      room: { turnTimeoutMs: 30_000, reconnectGraceMs: 5_000 },
      disconnect: [{ seat: 0, atStep: 0, forMs: 60_000 }],
    });
    expect(report.ending).toMatchObject({ status: 'over', ranking: [[0], [1]] });
    // Seat 0 is awaited from the start: once absent, it adds 1 until it wins.
    expect(autos(report.match.lines)).toEqual(Array.from({ length: 10 }, () => 'absent'));
    expect(report.match.lines.at(-1)?.t).toBe('end');
  });

  it('reconnects a seat with its token and the version it had, and plays on', async () => {
    const report = await simulateMatch(counter, {
      seats: 2,
      seed: SEED,
      room: { reconnectGraceMs: 5_000 },
      disconnect: [{ seat: 0, atStep: 0, forMs: 1_000 }],
    });
    expect(report.ending?.status).toBe('over');
    expect(autos(report.match.lines).every((reason) => reason === '-')).toBe(true);
    const toSeat0 = report.messages.filter(({ to }) => to === 0).map(({ message }) => message);
    const welcomes = toSeat0.filter((message) => message.type === 'welcome');
    expect(welcomes).toHaveLength(2);
    // The second welcome answers a token: it carries none.
    expect(welcomes[1]).toEqual({ type: 'welcome', protocol: 1, seat: 0 });
    // `since` was sent: the history after version 0 follows the state (empty: nothing was played).
    const back = toSeat0.findIndex((message) => message === welcomes[1]);
    expect(toSeat0.slice(back, back + 4)).toMatchObject([
      { type: 'welcome' },
      { type: 'room' },
      { type: 'state', version: 0 },
      { type: 'history', entries: [], next: null },
    ]);
  });

  it('gives the same report for the same options, and another one for another seed', async () => {
    const options = {
      seats: 3,
      seed: SEED,
      room: { spectators: 1, reconnectGraceMs: 5_000, turnTimeoutMs: 30_000 },
      disconnect: [{ seat: 1, atStep: 2, forMs: 10_000 }],
    };
    const first = await simulateMatch(counter, options);
    const again = await simulateMatch(counter, options);
    expect(again).toEqual(first);
    expect(first.messages.some(({ to }) => to === 'spectator')).toBe(true);

    const other = await simulateMatch(counter, { ...options, seed: OTHER_SEED });
    expect(other.roomId).not.toBe(first.roomId);
    expect(other.messages).not.toEqual(first.messages);
  });

  it('draws the actions from botSeed, deriveSeed(seed, "bot") by default', async () => {
    const byDefault = await simulateMatch(counter, { seats: 2, seed: SEED });
    const otherBot = await simulateMatch(counter, { seats: 2, seed: SEED, botSeed: OTHER_SEED });
    // Same seed: same room and tokens; other bot: other actions.
    expect(otherBot.roomId).toBe(byDefault.roomId);
    expect(otherBot.match.lines).not.toEqual(byDefault.match.lines);
  });

  it('fails, naming legalActions, when an awaited seat has no legal action', async () => {
    const mute = defineGame({ ...counter, name: 'mute-counter', legalActions: () => [] });
    await expect(simulateMatch(mute, { seats: 2, seed: SEED })).rejects.toThrow(
      'Seat 0 is awaited but legalActions(state, 0) returns no action, so it cannot play.',
    );
  });

  it('sends the options, has every seat accept a proposal, and seats a spectator', async () => {
    const report = await simulateMatch(race, {
      seats: 3,
      seed: SEED,
      options: { target: 5 },
      room: { optionsBy: 'proposal', spectators: 1 },
    });
    expect(report.ending?.status).toBe('over');
    expect(report.match.header).toMatchObject({ seats: 3, options: { target: 5 } });
    expect(
      report.messages.some(({ to, message }) => to === 'spectator' && message.type === 'state'),
    ).toBe(true);
  });

  it('creates the room with the options when the host sets them', async () => {
    const report = await simulateMatch(race, { seats: 2, seed: SEED, options: { target: 5 } });
    expect(report.match.header.options).toEqual({ target: 5 });
    expect(report.ending?.status).toBe('over');
  });

  it('stops at maxSteps, without an ending', async () => {
    const report = await simulateMatch(counter, { seats: 2, seed: SEED, maxSteps: 2 });
    expect(report.steps).toBe(2);
    expect(report.ending).toBeNull();
    expect(report.match.lines).toHaveLength(2);
  });

  it('fails on an error the simulation did not provoke, with its code and step', async () => {
    await expect(simulateMatch(counter, { seats: 1, seed: SEED })).rejects.toThrow(
      'simulateMatch: seat 0 received the error not_enough_seats at step 0',
    );
  });

  it('fails when the server closes a connection before the end', async () => {
    await expect(
      simulateMatch(counter, { seats: 2, seed: SEED, limits: { maxMessagesPerSecond: 2 } }),
    ).rejects.toThrow('simulateMatch: the server closed the connection of seat 0 (rate_limited)');
  });

  it('fails when the runtime logs an error, naming its event', async () => {
    const base = memoryStorage();
    const storage: Storage = {
      saveRoom: (room) => base.saveRoom(room),
      deleteRoom: (id) => base.deleteRoom(id),
      listRooms: () => base.listRooms(),
      createMatch: (id, header, seed) => base.createMatch(id, header, seed),
      appendLine: () => Promise.reject(new Error('disk full')),
      readMatch: (id) => base.readMatch(id),
    };
    await expect(simulateMatch(counter, { seats: 2, seed: SEED, storage })).rejects.toThrow(
      'simulateMatch: the runtime logged append_line_failed at step 0',
    );
  });

  it('waits for a storage that takes its time, and observes the same match', async () => {
    const base = memoryStorage();
    const later = <T>(value: Promise<T>): Promise<T> =>
      new Promise((resolve) => setTimeout(resolve, 1)).then(() => value);
    const slow: Storage = {
      saveRoom: (room) => later(base.saveRoom(room)),
      deleteRoom: (id) => later(base.deleteRoom(id)),
      listRooms: () => later(base.listRooms()),
      createMatch: (id, header, seed) => later(base.createMatch(id, header, seed)),
      appendLine: (id, line, expected) => later(base.appendLine(id, line, expected)),
      readMatch: (id) => later(base.readMatch(id)),
    };
    const options = { seats: 2, seed: SEED, room: { spectators: 1 } };
    expect(await simulateMatch(duel, { ...options, storage: slow })).toEqual(
      await simulateMatch(duel, options),
    );
  });

  it('fails, naming the step, when the match is not over and no seat is awaited', async () => {
    // From a total of 3, nobody is awaited any more, and nobody has won.
    const stalled = defineGame({
      ...counter,
      name: 'stalled-counter',
      awaiting: (state) =>
        state.winner === null && state.total < 3 ? [{ seat: state.active, kind: 'play' }] : [],
    });
    await expect(simulateMatch(stalled, { seats: 2, seed: SEED })).rejects.toThrow(
      /^simulateMatch: the match is not over but no seat is awaited at step \d+$/,
    );
  });

  it('fails, naming the reason, when the match is stopped', async () => {
    // Both seats are absent, and passing never ends the match: the defaultActions loop. The
    // spectator sees the end at once.
    const lazy = defineGame({ ...counter, name: 'lazy-counter', defaultAction: () => PASS });
    await expect(
      simulateMatch(lazy, {
        seats: 2,
        seed: SEED,
        room: { reconnectGraceMs: 5_000, spectators: 1 },
        limits: { maxAutoActions: 3 },
        disconnect: [
          { seat: 0, atStep: 0, forMs: 60_000 },
          { seat: 1, atStep: 0, forMs: 60_000 },
        ],
      }),
    ).rejects.toThrow('simulateMatch: the match stopped (default_loop) at step 0');
  });

  it('fails when the match does not start', async () => {
    // With proposals, a match starts only once options are proposed and accepted.
    await expect(
      simulateMatch(counter, { seats: 2, seed: SEED, room: { optionsBy: 'proposal' } }),
    ).rejects.toThrow('simulateMatch: the match did not start');
  });

  it('fails when the room cannot be created with the options', async () => {
    await expect(
      simulateMatch(counter, { seats: 2, seed: SEED, options: { target: 5 } }),
    ).rejects.toThrow('simulateMatch: the room was not created (invalid_options)');
  });

  it('refuses no seats, and disconnecting a seat the match does not have', async () => {
    await expect(simulateMatch(counter, { seats: 0, seed: SEED })).rejects.toThrow(RangeError);
    await expect(
      simulateMatch(counter, {
        seats: 2,
        seed: SEED,
        disconnect: [{ seat: 2, atStep: 0, forMs: 1 }],
      }),
    ).rejects.toThrow(RangeError);
  });
});
