import { assertGame } from '@boardwarden/core/testing';
import { defineGame } from '@boardwarden/core';
import type { Viewer } from '@boardwarden/core';
import { describe, expect, it } from 'vitest';
import { counter, type CounterAction } from '../../core/test/fixtures/counter.js';
import { race } from '../../core/test/fixtures/race.js';
import type { ServerMessage } from '../src/index.js';
import { assertNoMessageLeaks, checkMessageLeaks, simulateMatch } from '../src/testing/index.js';
import { findLeaks, observeMatch, type Observation } from '../src/testing/leaks.js';
import { hashToken } from '../src/tokens.js';
import { duel } from './fixtures/duel.js';
import { secrets } from './fixtures/secrets.js';

const SEED = '00112233445566778899aabbccddeeff';
/** The illegal action the probes send. */
const PROBE = { __boardwarden_probe: 'illegal' };

/** `secrets`, but `awaiting` names the first marker of the seat it waits for: every seat sees it. */
const leaky = defineGame({
  ...secrets,
  name: 'leaky-secrets',
  awaiting: (state) =>
    secrets.awaiting(state).map((expected) => ({
      ...expected,
      kind: state.hands[expected.seat]?.[0] ?? 'discard',
    })),
});

/** The index of the first message of `type` sent to `to`, from `from` on. */
function indexOf(
  observation: Observation,
  to: Viewer,
  type: ServerMessage['type'],
  from = 0,
): number {
  const index = observation.messages.findIndex(
    (entry, i) => i >= from && entry.to === to && entry.message.type === type,
  );
  if (index < 0) throw new Error(`no ${type} sent to ${String(to)}`);
  return index;
}

/** `observation`, with the message at `index` changed by `change`. */
function tampered(
  observation: Observation,
  index: number,
  change: (message: Record<string, unknown>) => Record<string, unknown>,
): Observation {
  const messages = observation.messages.map((entry, i) =>
    i === index
      ? {
          ...entry,
          message: change({ ...entry.message }) as ServerMessage,
        }
      : entry,
  );
  return { ...observation, messages };
}

/** Every message sent to `to`, as its JSON text. */
const textsTo = (messages: readonly { to: Viewer; message: unknown }[], to: Viewer): string[] =>
  messages.filter((entry) => entry.to === to).map(({ message }) => JSON.stringify(message));

describe('the secrets fixture', () => {
  it('passes checkGame', () => {
    expect(() => {
      assertGame(secrets);
    }).not.toThrow();
  });

  it('sends no marker of seat 0 to seat 1 or the spectator, reconnection included', async () => {
    const report = await simulateMatch(secrets, {
      seats: 3,
      seed: SEED,
      room: { spectators: 1, reconnectGraceMs: 60_000 },
      disconnect: [
        { seat: 1, atStep: 1, forMs: 1_000 },
        { seat: 0, atStep: 3, forMs: 1_000 },
      ],
    });
    expect(report.ending?.status).toBe('over');
    // Seat 1 did come back, with a history page.
    expect(
      report.messages.filter(({ to, message }) => to === 1 && message.type === 'welcome'),
    ).toHaveLength(2);
    // The check is not vacuous: seat 0 does see its own markers.
    expect(textsTo(report.messages, 0).some((text) => text.includes('secret-0-'))).toBe(true);
    for (const viewer of [1, 'spectator'] as const) {
      const texts = textsTo(report.messages, viewer);
      expect(texts.length).toBeGreaterThan(0);
      expect(texts.filter((text) => text.includes('secret-0-'))).toEqual([]);
    }
    const all = report.messages.map(({ message }) => JSON.stringify(message));
    expect(all.filter((text) => text.includes(SEED))).toEqual([]);
  });
});

describe('the probes of checkMessageLeaks', () => {
  it('reconnect each seat, send a stale and an illegal move, undo, ask the history, and rematch', async () => {
    const observation = await observeMatch(counter, {
      seats: 2,
      seed: SEED,
      room: { spectators: 1 },
    });
    const { messages } = observation;
    const to = (viewer: Viewer): ServerMessage[] =>
      messages.filter((entry) => entry.to === viewer).map(({ message }) => message);
    for (const seat of [0, 1]) {
      const received = to(seat);
      // The reconnection: a second welcome, followed by the room, the state and a history page.
      const welcomes = received.flatMap((message, i) => (message.type === 'welcome' ? [i] : []));
      expect(welcomes).toHaveLength(2);
      expect(received.slice(welcomes[1], (welcomes[1] ?? 0) + 4).map((m) => m.type)).toEqual([
        'welcome',
        'room',
        'state',
        'history',
      ]);
      // The provoked errors, and no other.
      expect(received.flatMap((m) => (m.type === 'error' ? [m.code] : []))).toEqual([
        'stale_version',
        'illegal_action',
      ]);
      // The history from 0 at the end, then the room of the rematch, then the state of match 2.
      const last = received.findLastIndex((m) => m.type === 'history');
      expect(received[last]).toMatchObject({ type: 'history', next: null });
      expect(received.slice(last + 1).at(-1)).toMatchObject({ type: 'state', version: 0 });
    }
    // The spectator asks for its history too, and plays nothing.
    expect(to('spectator').some((m) => m.type === 'history')).toBe(true);
    expect(to('spectator').some((m) => m.type === 'error')).toBe(false);
    // Both seats asked for a rematch: match 2 started.
    expect([...observation.matches.keys()]).toEqual([1, 2]);
    expect(observation.matches.get(2)?.lines).toEqual([]);
    // Adding is undoable in counter: each seat undid an action once.
    const undos = observation.matches.get(1)?.lines.filter((line) => line.t === 'undo') ?? [];
    expect(undos.map((line) => line.seat).sort()).toEqual([0, 1]);
    expect([...observation.tokens.keys()]).toEqual([0, 1]);
  });

  it('sends no undo in a game where nothing can be undone', async () => {
    const observation = await observeMatch(secrets, { seats: 3, seed: SEED });
    expect(observation.matches.get(1)?.lines.some((line) => line.t === 'undo')).toBe(false);
  });
});

describe('checkMessageLeaks', () => {
  it('finds no leak in counter, with a spectator and a lost connection', async () => {
    await expect(
      checkMessageLeaks(counter, {
        seats: 2,
        seed: SEED,
        room: { spectators: 1, reconnectGraceMs: 60_000 },
        disconnect: [{ seat: 1, atStep: 2, forMs: 1_000 }],
      }),
    ).resolves.toEqual({ ok: true });
  });

  it('finds no leak in counter when the rematch draws the seats again', async () => {
    const options = {
      seats: 3,
      seed: SEED,
      room: { rematch: { options: 'keep', seats: 'shuffle' } as const },
    };
    const observation = await observeMatch(counter, options);
    // The draw did move a seat: some connection received a welcome with another seat number.
    expect(
      observation.messages.some(
        ({ to, message }) => message.type === 'welcome' && message.seat !== to,
      ),
    ).toBe(true);
    expect(findLeaks(counter, observation)).toEqual({ ok: true });
  });

  it('finds no leak in duel', async () => {
    await expect(checkMessageLeaks(duel, { seats: 2, seed: SEED })).resolves.toEqual({ ok: true });
  });

  it('finds no leak in secrets, with a spectator and lost connections', async () => {
    await expect(
      checkMessageLeaks(secrets, {
        seats: 3,
        seed: SEED,
        room: { spectators: 2, reconnectGraceMs: 60_000 },
        disconnect: [{ seat: 2, atStep: 4, forMs: 1_000 }],
      }),
    ).resolves.toEqual({ ok: true });
  });

  it('finds no leak in race, with options proposed and provisional actions', async () => {
    await expect(
      checkMessageLeaks(race, {
        seats: 3,
        seed: SEED,
        options: { target: 10 },
        room: { optionsBy: 'proposal', spectators: 1 },
      }),
    ).resolves.toEqual({ ok: true });
  });

  it('finds a non-view field that depends on what its viewer cannot see, with scramble', async () => {
    const report = await checkMessageLeaks(leaky, { seats: 3, seed: SEED });
    expect(report).toMatchObject({ ok: false, type: 'state' });
    if (report.ok) return;
    expect(report.reason).toMatch(/awaiting.*scramble/);
    expect(report.to).not.toBe(0);
  });
});

describe('assertNoMessageLeaks', () => {
  it('returns when no message leaks', async () => {
    await expect(assertNoMessageLeaks(counter, { seats: 2, seed: SEED })).resolves.toBeUndefined();
  });

  it('throws an Error carrying the report', async () => {
    const report = await checkMessageLeaks(leaky, { seats: 3, seed: SEED });
    const thrown = await assertNoMessageLeaks(leaky, { seats: 3, seed: SEED }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).cause).toEqual(report);
    if (report.ok) throw new Error('the leak was not found');
    expect((thrown as Error).message).toContain(report.reason);
  });
});

describe('findLeaks', () => {
  const observed = observeMatch(secrets, { seats: 3, seed: SEED, room: { spectators: 1 } });

  it('finds nothing in what the runtime sent', async () => {
    expect(findLeaks(secrets, await observed)).toEqual({ ok: true });
  });

  it('finds the seed in a room', async () => {
    const observation = await observed;
    const index = indexOf(observation, 1, 'room');
    const leak = tampered(observation, index, (message) => ({
      ...message,
      room: { ...(message.room as object), options: { note: SEED } },
    }));
    expect(findLeaks(secrets, leak)).toEqual({
      ok: false,
      to: 1,
      index,
      type: 'room',
      reason: 'it contains the seed of match 1',
    });
  });

  describe('in the values of a room', () => {
    /** `observation`, with the room view of the message at `index` changed by `change`. */
    const withRoom = (
      observation: Observation,
      index: number,
      change: Record<string, unknown>,
    ): Observation =>
      tampered(observation, index, (message) => ({
        ...message,
        room: { ...(message.room as object), ...change },
      }));

    /** The index of the first `room` sent to seat 1 that tells how the match ended. */
    const endingIndex = (observation: Observation): number =>
      observation.messages.findIndex(
        ({ to, message }) => to === 1 && message.type === 'room' && message.room.ending !== null,
      );

    it('finds the text of an exception in the options', async () => {
      const observation = await observed;
      const index = indexOf(observation, 1, 'room');
      const leak = withRoom(observation, index, {
        options: "ENOENT: no such file or directory, open '/data/match.jsonl'",
      });
      expect(findLeaks(secrets, leak)).toEqual({
        ok: false,
        to: 1,
        index,
        type: 'room',
        reason: 'its options are none that a client set',
      });
    });

    it('finds a marker of another seat in the options and in the proposal', async () => {
      const observation = await observed;
      const index = indexOf(observation, 1, 'room');
      const options = withRoom(observation, index, { options: { note: 'secret-0-12' } });
      expect(findLeaks(secrets, options)).toMatchObject({
        index,
        reason: 'its options are none that a client set',
      });
      const proposal = withRoom(observation, index, {
        proposal: { n: 1, options: 'secret-0-12', by: 0, accepted: [0] },
      });
      expect(findLeaks(secrets, proposal)).toMatchObject({
        index,
        reason: 'its proposal options are none that a client set',
      });
    });

    it('finds an unknown stop reason, and an ending that is not the result of the match', async () => {
      const observation = await observed;
      const index = endingIndex(observation);
      const stopped = withRoom(observation, index, {
        ending: { status: 'stopped', reason: 'crashed' },
      });
      expect(findLeaks(secrets, stopped)).toMatchObject({
        to: 1,
        index,
        reason: 'its ending reason "crashed" is not a stop reason',
      });
      const over = observation.messages[index]?.message;
      if (over?.type !== 'room') throw new Error('no ending');
      const extra = withRoom(observation, index, {
        ending: { ...over.room.ending, hands: ['secret-0-12'] },
      });
      expect(findLeaks(secrets, extra)).toMatchObject({
        index,
        reason: 'its ending is not what result gives at the end of match 1',
      });
    });

    it('finds a seat out of range, and a room that names another viewer', async () => {
      const observation = await observed;
      const index = indexOf(observation, 1, 'room');
      expect(findLeaks(secrets, withRoom(observation, index, { host: 7 }))).toMatchObject({
        index,
        reason: 'its host 7 is not a seat of the room',
      });
      expect(findLeaks(secrets, withRoom(observation, index, { you: 0 }))).toMatchObject({
        index,
        reason: 'it names 0 as its viewer, not seat 1',
      });
      const end = endingIndex(observation);
      expect(findLeaks(secrets, withRoom(observation, end, { rematch: [5] }))).toMatchObject({
        index: end,
        reason: 'its rematch 5 is not a seat of the room',
      });
    });

    it('finds settings that are not those of the game and the room', async () => {
      const observation = await observed;
      const index = indexOf(observation, 1, 'room');
      expect(findLeaks(secrets, withRoom(observation, index, { maxSeats: 9 }))).toMatchObject({
        index,
        reason: 'its maxSeats is not 3',
      });
      expect(findLeaks(secrets, withRoom(observation, index, { phase: 'paused' }))).toMatchObject({
        index,
        reason: 'its phase "paused" is not a phase',
      });
    });
  });

  it('finds a welcome to a seat that carries another token, or names the spectator', async () => {
    const observation = await observed;
    const index = indexOf(observation, 1, 'welcome');
    const spectator = tampered(observation, index, (message) => ({
      ...message,
      seat: 'spectator',
    }));
    expect(findLeaks(secrets, spectator)).toMatchObject({
      index,
      reason: 'it gives seat 1 the seat "spectator"',
    });
    const watcher = indexOf(observation, 'spectator', 'welcome');
    const token = tampered(observation, watcher, (message) => ({ ...message, token: 'abc' }));
    expect(findLeaks(secrets, token)).toMatchObject({
      index: watcher,
      reason: 'it carries a token that is not the one of its recipient',
    });
    const protocol = tampered(observation, index, (message) => ({ ...message, protocol: 2 }));
    expect(findLeaks(secrets, protocol)).toMatchObject({
      index,
      reason: 'its protocol is not 1',
    });
  });

  it('finds an extra state key in a welcome', async () => {
    const observation = await observed;
    const index = indexOf(observation, 1, 'welcome');
    const leak = tampered(observation, index, (message) => ({ ...message, state: {} }));
    expect(findLeaks(secrets, leak)).toMatchObject({
      ok: false,
      to: 1,
      index,
      type: 'welcome',
      reason: 'it has the key "state", which a welcome does not have',
    });
  });

  it('finds a missing key, and an extra key in the room view', async () => {
    const observation = await observed;
    const index = indexOf(observation, 2, 'state');
    const missing = tampered(observation, index, (message) =>
      Object.fromEntries(Object.entries(message).filter(([key]) => key !== 'canUndo')),
    );
    expect(findLeaks(secrets, missing)).toMatchObject({
      index,
      reason: 'it lacks the key "canUndo" of a state',
    });
    const room = indexOf(observation, 2, 'room');
    const extra = tampered(observation, room, (message) => ({
      ...message,
      room: { ...(message.room as object), match: 'a match' },
    }));
    expect(findLeaks(secrets, extra)).toMatchObject({
      index: room,
      reason: 'its room has the key "match", which a room view does not have',
    });
  });

  it('finds the token of another seat in a welcome', async () => {
    const observation = await observed;
    const index = indexOf(observation, 1, 'welcome');
    const token = observation.tokens.get(0) ?? '';
    const leak = tampered(observation, index, (message) => ({ ...message, token }));
    expect(findLeaks(secrets, leak)).toMatchObject({
      to: 1,
      index,
      reason: 'it contains the token of seat 0',
    });
  });

  it('finds the token hash of a seat in a message to the spectator', async () => {
    const observation = await observed;
    const index = indexOf(observation, 'spectator', 'room');
    const hash = hashToken(observation.tokens.get(2) ?? '');
    const leak = tampered(observation, index, (message) => ({
      ...message,
      room: { ...(message.room as object), options: hash },
    }));
    expect(findLeaks(secrets, leak)).toMatchObject({
      to: 'spectator',
      index,
      reason: 'it contains the token hash of seat 2',
    });
  });

  it('finds the text of an exception in an error, and an unknown code', async () => {
    const observation = await observed;
    const index = indexOf(observation, 0, 'error');
    const text = tampered(observation, index, (message) => ({
      ...message,
      message: "ENOENT: no such file or directory, open '/data/match.jsonl'",
    }));
    expect(findLeaks(secrets, text)).toMatchObject({
      to: 0,
      index,
      type: 'error',
      reason: 'its text is not ERROR_TEXT.stale_version',
    });
    const code = tampered(observation, index, (message) => ({ ...message, code: 'enoent' }));
    expect(findLeaks(secrets, code)).toMatchObject({
      index,
      reason: 'its code "enoent" is not a protocol error code',
    });
  });

  it('finds a state whose view differs from what stateFor computes', async () => {
    const observation = await observed;
    const index = indexOf(observation, 1, 'state');
    const leak = tampered(observation, index, (message) => ({
      ...message,
      view: { ...(message.view as object), hand: ['secret-0-0'] },
    }));
    expect(findLeaks(secrets, leak)).toMatchObject({
      to: 1,
      index,
      type: 'state',
      reason: 'it differs from what stateFor computes from the journal of match 1 at version 0',
    });
  });

  it('finds a state at a version its viewer was not shown', async () => {
    const observation = await observed;
    const index = indexOf(observation, 1, 'state');
    const leak = tampered(observation, index, (message) => ({ ...message, version: 999 }));
    expect(findLeaks(secrets, leak)).toMatchObject({
      index,
      reason: 'seat 1 was shown no change of match 1 at version 999',
    });
  });

  it('finds an extra history entry', async () => {
    const observation = await observed;
    // The page from 0 asked at the end: the whole history of seat 1.
    const index = observation.messages.findLastIndex(
      ({ to, message }) => to === 1 && message.type === 'history',
    );
    const page = observation.messages[index]?.message;
    if (page?.type !== 'history') throw new Error('no history sent to seat 1');
    const [first] = page.entries;
    const last = page.entries.at(-1);
    if (first === undefined || last === undefined) throw new Error('an empty history');
    const leak = tampered(observation, index, (message) => ({
      ...message,
      entries: [...page.entries, { ...last, version: last.version + 1 }],
    }));
    expect(findLeaks(secrets, leak)).toMatchObject({
      to: 1,
      index,
      type: 'history',
      reason: `it differs from what historyFor computes from the journal of match 1 after version ${String(first.version - 1)}`,
    });
  });

  it('finds an empty history page that names a next one', async () => {
    const observation = await observed;
    const index = indexOf(observation, 1, 'history');
    const leak = tampered(observation, index, (message) => ({
      ...message,
      entries: [],
      next: 3,
    }));
    expect(findLeaks(secrets, leak)).toMatchObject({
      index,
      reason: 'it is an empty page that names a next one',
    });
  });

  it('finds a diff, never sent in protocol version 1, and an unknown type', async () => {
    const observation = await observed;
    const index = indexOf(observation, 1, 'state');
    const diff = tampered(observation, index, () => ({
      type: 'diff',
      from: 0,
      version: 1,
      patch: [],
    }));
    expect(findLeaks(secrets, diff)).toMatchObject({
      index,
      type: 'diff',
      reason: 'a diff is never sent in protocol version 1',
    });
    const unknown = tampered(observation, index, () => ({ type: 'match', seed: 'none' }));
    expect(findLeaks(secrets, unknown)).toMatchObject({
      index,
      reason: 'its type is not one of the protocol',
    });
  });

  it('finds a state before any match, and a state of a match it does not know', async () => {
    const observation = await observed;
    const state = indexOf(observation, 1, 'state');
    const lobby = indexOf(observation, 1, 'room');
    const early = tampered(observation, lobby, () => ({ ...observation.messages[state]?.message }));
    expect(findLeaks(secrets, early)).toMatchObject({
      index: lobby,
      reason: 'it comes before any match',
    });
    expect(findLeaks(secrets, { ...observation, matches: new Map() })).toMatchObject({
      type: 'state',
      reason: 'match 1 is unknown',
    });
  });

  it('finds an entry of a history page that is not an object', async () => {
    const observation = await observed;
    const index = indexOf(observation, 1, 'history');
    const leak = tampered(observation, index, (message) => ({ ...message, entries: ['view'] }));
    expect(findLeaks(secrets, leak)).toMatchObject({
      index,
      reason: 'an entry is not a history entry',
    });
  });
});

describe('the probes', () => {
  it('fail the simulation when a provoked error does not come', async () => {
    // The probe's illegal action is legal here: it passes the turn.
    const permissive = defineGame({
      ...counter,
      name: 'permissive-counter',
      legalActions: (state, seat) => {
        const legal = counter.legalActions(state, seat);
        return legal.length === 0 ? legal : [...legal, PROBE as unknown as CounterAction];
      },
      apply: (state, seat, action) =>
        counter.apply(state, seat, 'type' in action ? action : { type: 'pass' }),
    });
    await expect(checkMessageLeaks(permissive, { seats: 2, seed: SEED })).rejects.toThrow(
      /^simulateMatch: seat 0 did not receive the error illegal_action at step \d+$/,
    );
  });
});
