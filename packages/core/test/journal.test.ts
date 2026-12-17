import { describe, expect, it } from 'vitest';
import { canonical } from '../src/canonical.js';
import { BoardwardenError } from '../src/errors.js';
import { JOURNAL_FORMAT, journalHeader, rebuild } from '../src/journal.js';
import type { JournalEntry, JournalHeader } from '../src/journal.js';
import { play, startMatch, undo } from '../src/match.js';
import type { Match } from '../src/match.js';
import { RNG_VERSION } from '../src/rng.js';
import { counter } from './fixtures/counter.js';
import type { CounterAction, CounterState } from './fixtures/counter.js';

const SEED = '0123456789abcdef0123456789abcdef';
const STARTED_AT = '2026-12-02T10:00:00.000Z';
type M = Match<CounterState, CounterAction, undefined>;
type Entry = JournalEntry<CounterAction>;

const add = (n: 1 | 2): CounterAction => ({ type: 'add', n });
const header = (): JournalHeader<undefined> =>
  journalHeader(counter, { seed: SEED, seats: 2, options: undefined }, STARTED_AT);

/** Runs `fn` and returns the `BoardwardenError` it throws; fails if it does not throw one. */
function failure(fn: () => unknown): BoardwardenError {
  try {
    fn();
  } catch (error) {
    if (error instanceof BoardwardenError) return error;
    throw error;
  }
  throw new Error('expected a BoardwardenError');
}

/** A valid journal: add 1, add 2, undo, add 2, pass (all seat 0); versions 1 to 5. */
function validEntries(): Entry[] {
  return [
    { t: 'action', seat: 0, action: add(1), version: 1 },
    { t: 'action', seat: 0, action: add(2), version: 2 },
    { t: 'undo', seat: 0, version: 3 },
    { t: 'action', seat: 0, action: add(2), version: 4 },
    { t: 'action', seat: 0, action: { type: 'pass' }, version: 5 },
  ];
}

describe('journalHeader', () => {
  it('copies format, game, versions, seats, options and start time', () => {
    expect(header()).toEqual({
      format: JOURNAL_FORMAT,
      game: 'counter',
      gameVersion: '1.0.0',
      rngVersion: RNG_VERSION,
      seats: 2,
      options: undefined,
      startedAt: STARTED_AT,
    });
  });

  it('never holds the seed', () => {
    expect(JSON.stringify(header())).not.toContain(SEED);
    expect(Object.keys(header())).not.toContain('seed');
  });
});

describe('rebuild', () => {
  it('rebuilds a game of counter played with play and undo', () => {
    let played: M = startMatch(counter, { seed: SEED, seats: 2, options: undefined });
    const entries: Entry[] = [];
    const doPlay = (seat: number, action: CounterAction): void => {
      played = play(counter, played, seat, action);
      entries.push({ t: 'action', seat, action, version: played.version });
    };
    const doUndo = (seat: number): void => {
      played = undo(counter, played, seat);
      entries.push({ t: 'undo', seat, version: played.version });
    };
    doPlay(0, add(1));
    doPlay(0, add(2));
    doUndo(0);
    doPlay(0, { type: 'pass' });
    doPlay(1, add(2));
    doPlay(1, add(2));

    const rebuilt = rebuild(counter, header(), SEED, entries);
    expect(canonical(rebuilt)).toBe(canonical(played));
    expect(rebuilt.version).toBe(6);
  });

  it('returns the initial match for an empty journal', () => {
    const rebuilt = rebuild(counter, header(), SEED, []);
    expect(canonical(rebuilt)).toBe(
      canonical(startMatch(counter, { seed: SEED, seats: 2, options: undefined })),
    );
  });

  it('rolls back to version 2: that state, no provisional action, previous version + 1', () => {
    const entries: Entry[] = [
      { t: 'action', seat: 0, action: add(1), version: 1 },
      { t: 'action', seat: 0, action: add(2), version: 2 },
      { t: 'action', seat: 0, action: add(2), version: 3 },
      { t: 'rollback', to: 2, version: 4 },
    ];
    const rebuilt = rebuild(counter, header(), SEED, entries);
    const atTwo = rebuild(counter, header(), SEED, entries.slice(0, 2));
    expect(rebuilt.state).toEqual(atTwo.state);
    expect(rebuilt.state.total).toBe(3);
    expect(atTwo.provisional).toHaveLength(2);
    expect(rebuilt.provisional).toEqual([]);
    expect(rebuilt.version).toBe(4);
  });

  it('continues normally after a rollback and can roll back to any version reached', () => {
    const entries: Entry[] = [
      { t: 'action', seat: 0, action: add(1), version: 1 },
      { t: 'action', seat: 0, action: add(2), version: 2 },
      { t: 'rollback', to: 1, version: 3 },
      { t: 'action', seat: 0, action: add(2), version: 4 },
      { t: 'rollback', to: 3, version: 5 },
      { t: 'rollback', to: 0, version: 6 },
    ];
    const afterFour = rebuild(counter, header(), SEED, entries.slice(0, 4));
    expect(afterFour.state.total).toBe(3);
    expect(afterFour.provisional).toHaveLength(1);
    const afterFive = rebuild(counter, header(), SEED, entries.slice(0, 5));
    expect(afterFive.state.total).toBe(1);
    const rebuilt = rebuild(counter, header(), SEED, entries);
    expect(rebuilt.state.total).toBe(0);
    expect(rebuilt.version).toBe(6);
  });

  it('keeps an invalid seed as invalid_seed, not journal_mismatch', () => {
    expect(failure(() => rebuild(counter, header(), 'nope', [])).code).toBe('invalid_seed');
  });
});

describe('rebuild: journal_mismatch', () => {
  const mismatch = (
    h: JournalHeader<undefined>,
    entries: readonly Entry[] = [],
  ): BoardwardenError => failure(() => rebuild(counter, h, SEED, entries));

  it('rejects a header for another game, naming header.game', () => {
    const error = mismatch({ ...header(), game: 'other' });
    expect(error.code).toBe('journal_mismatch');
    expect(error.hint).toContain('header.game');
  });

  it('rejects another game version, naming header.gameVersion', () => {
    const error = mismatch({ ...header(), gameVersion: '9.9.9' });
    expect(error.code).toBe('journal_mismatch');
    expect(error.hint).toContain('header.gameVersion');
  });

  it('rejects another RNG version, naming header.rngVersion', () => {
    const error = mismatch({ ...header(), rngVersion: RNG_VERSION + 1 });
    expect(error.code).toBe('journal_mismatch');
    expect(error.hint).toContain('header.rngVersion');
  });

  it('rejects an unknown journal format, naming header.format', () => {
    const bad = { ...header(), format: 2 } as unknown as JournalHeader<undefined>;
    const error = mismatch(bad);
    expect(error.code).toBe('journal_mismatch');
    expect(error.hint).toContain('header.format');
  });

  it.each([1, 4, 2.5])('rejects %s seats for a 2 to 3 seat game, naming header.seats', (seats) => {
    const error = mismatch({ ...header(), seats });
    expect(error.code).toBe('journal_mismatch');
    expect(error.hint).toContain('header.seats');
  });

  it('rejects a version jump, naming the faulty line', () => {
    const entries = validEntries();
    entries[3] = { t: 'action', seat: 0, action: add(2), version: 9 };
    const error = mismatch(header(), entries);
    expect(error.code).toBe('journal_mismatch');
    expect(error.hint).toContain('entry 3');
  });

  it('rejects a repeated version, naming the faulty line', () => {
    const entries = validEntries();
    entries[1] = { t: 'action', seat: 0, action: add(2), version: 1 };
    const error = mismatch(header(), entries);
    expect(error.code).toBe('journal_mismatch');
    expect(error.hint).toContain('entry 1');
  });

  it('rejects a wrong version on an undo line and on a rollback line too', () => {
    const undoLine = validEntries();
    undoLine[2] = { t: 'undo', seat: 0, version: 7 };
    expect(mismatch(header(), undoLine).hint).toContain('entry 2');
    const rollbackLine: Entry[] = [
      { t: 'action', seat: 0, action: add(1), version: 1 },
      { t: 'rollback', to: 0, version: 5 },
    ];
    expect(mismatch(header(), rollbackLine).hint).toContain('entry 1');
  });

  it('rejects a rollback to a version never reached, naming the faulty line', () => {
    const entries: Entry[] = [
      { t: 'action', seat: 0, action: add(1), version: 1 },
      { t: 'action', seat: 0, action: add(2), version: 2 },
      { t: 'rollback', to: 7, version: 3 },
    ];
    const error = mismatch(header(), entries);
    expect(error.code).toBe('journal_mismatch');
    expect(error.hint).toContain('entry 2');
  });

  it('rejects an entry of unknown kind, naming the faulty line and the allowed kinds', () => {
    const entries = [
      { t: 'action', seat: 0, action: add(1), version: 1 },
      { t: 'end', version: 2 },
    ] as unknown as Entry[];
    const error = mismatch(header(), entries);
    expect(error.code).toBe('journal_mismatch');
    expect(error.message).toContain('"end"');
    expect(error.hint).toContain('entry 1');
    expect(error.hint).toContain('"action", "undo" or "rollback"');
  });

  it('rejects a rollback to a negative or fractional version', () => {
    for (const to of [-1, 0.5]) {
      const entries: Entry[] = [{ t: 'rollback', to, version: 1 }];
      const error = mismatch(header(), entries);
      expect(error.code).toBe('journal_mismatch');
      expect(error.hint).toContain('entry 0');
    }
  });

  it('rejects an impossible undo, naming the faulty line and the original code', () => {
    const entries: Entry[] = [
      { t: 'action', seat: 0, action: add(1), version: 1 },
      { t: 'undo', seat: 1, version: 2 },
    ];
    const error = mismatch(header(), entries);
    expect(error.code).toBe('journal_mismatch');
    expect(error.message).toContain('nothing_to_undo');
    expect(error.hint).toContain('entry 1');
  });

  it('rejects an action refused by the referee, naming the faulty line and the original code', () => {
    const entries: Entry[] = [
      { t: 'action', seat: 0, action: add(1), version: 1 },
      { t: 'action', seat: 1, action: add(1), version: 2 },
    ];
    const error = mismatch(header(), entries);
    expect(error.code).toBe('journal_mismatch');
    expect(error.message).toContain('not_awaited');
    expect(error.hint).toContain('entry 1');
  });

  it('lets an error that is not a BoardwardenError through untouched', () => {
    const boom = new Error('boom');
    const exploding = {
      ...counter,
      legalActions: (): never => {
        throw boom;
      },
    };
    const entries: Entry[] = [{ t: 'action', seat: 0, action: add(1), version: 1 }];
    expect(() => rebuild(exploding, header(), SEED, entries)).toThrow(boom);
  });
});
