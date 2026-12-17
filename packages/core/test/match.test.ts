import { describe, expect, it } from 'vitest';
import { canonical } from '../src/canonical.js';
import { defineGame } from '../src/contract.js';
import type { Viewer } from '../src/contract.js';
import { BoardwardenError } from '../src/errors.js';
import type { ErrorCode } from '../src/errors.js';
import { canUndo, committedState, play, startMatch, undo, viewOf } from '../src/match.js';
import type { Match } from '../src/match.js';
import { counter } from './fixtures/counter.js';
import type { CounterAction, CounterState } from './fixtures/counter.js';

const SEED = '0'.repeat(32);
type M = Match<CounterState, CounterAction, undefined>;

const add = (n: 1 | 2): CounterAction => ({ type: 'add', n });
const pass: CounterAction = { type: 'pass' };

function fresh(seats = 2): M {
  return startMatch(counter, { seed: SEED, seats, options: undefined });
}

/** Seat 0 adds 1 then 2: two provisional entries. */
function provisional(): M {
  return play(counter, play(counter, fresh(), 0, add(1)), 0, add(2));
}

/** A finished match: seat 0 reached 10. */
function finished(): M {
  let m = fresh();
  for (let i = 0; i < 5; i++) m = play(counter, m, 0, add(2));
  return m;
}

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

function expectCode(fn: () => unknown, code: ErrorCode): void {
  const error = failure(fn);
  expect(error.code).toBe(code);
  expect(error.hint).not.toBe('');
}

describe('startMatch', () => {
  it('starts at version 0 with no provisional entry', () => {
    const m = fresh();
    expect(m.version).toBe(0);
    expect(m.provisional).toEqual([]);
    expect(m.state).toEqual({ total: 0, active: 0, seats: 2, winner: null });
    expect(m.init).toEqual({ seed: SEED, seats: 2, options: undefined });
  });

  it('rejects a seat count outside the game bounds', () => {
    for (const seats of [4, 1, 2.5]) {
      expectCode(
        () => startMatch(counter, { seed: SEED, seats, options: undefined }),
        'invalid_seats',
      );
    }
  });

  it('rejects an invalid seed', () => {
    expectCode(
      () => startMatch(counter, { seed: 'nope', seats: 2, options: undefined }),
      'invalid_seed',
    );
  });
});

describe('play and provisional actions', () => {
  it('keeps undoable actions provisional and hides them from other viewers', () => {
    const m = provisional();
    expect(m.provisional).toHaveLength(2);
    expect(canUndo(m, 0)).toBe(true);
    expect(canUndo(m, 1)).toBe(false);
    expect(viewOf(counter, m, 1).total).toBe(0);
    expect(viewOf(counter, m, 'spectator').total).toBe(0);
    expect(viewOf(counter, m, 0).total).toBe(3);
    expect(viewOf(counter, m, 1, 'everyone').total).toBe(3);
    expect(committedState(m).total).toBe(0);
  });

  it('shows everyone the current state when nothing is provisional', () => {
    const m = fresh();
    expect(viewOf(counter, m, 1).total).toBe(0);
    expect(committedState(m)).toBe(m.state);
  });

  it('records the state before each provisional action, and increments the version', () => {
    const m = provisional();
    expect(m.provisional.map((e) => e.before.total)).toEqual([0, 1]);
    expect(m.provisional.every((e) => e.seat === 0)).toBe(true);
    expect(m.version).toBe(2);
  });

  it('commits (clears provisional) on a non-undoable action', () => {
    const m = play(counter, provisional(), 0, pass);
    expect(m.provisional).toEqual([]);
    expect(m.state.active).toBe(1);
    expectCode(() => undo(counter, m, 0), 'nothing_to_undo');
    expect(canUndo(m, 0)).toBe(false);
  });

  it('does not keep an undoable action provisional when it ends the game', () => {
    const m = finished();
    expect(counter.result(m.state).status).toBe('over');
    expect(m.provisional).toEqual([]);
  });

  it('does not keep an undoable action provisional when the seat is no longer awaited', () => {
    const game = { ...counter, isUndoable: () => true };
    const m = play(game, startMatch(game, { seed: SEED, seats: 2, options: undefined }), 0, pass);
    expect(m.provisional).toEqual([]);
  });

  it('treats every action as not undoable when the game has no isUndoable', () => {
    const game = Object.fromEntries(
      Object.entries(counter).filter(([field]) => field !== 'isUndoable'),
    ) as unknown as typeof counter;
    expect(Object.keys(game)).not.toContain('isUndoable');
    const m = play(game, startMatch(game, { seed: SEED, seats: 2, options: undefined }), 0, add(1));
    expect(m.provisional).toEqual([]);
  });

  it('rejects an action outside the legal actions', () => {
    const bad = { type: 'add', n: 3 } as unknown as CounterAction;
    expectCode(() => play(counter, fresh(), 0, bad), 'illegal_action');
  });

  it('rejects a seat that is not awaited', () => {
    expectCode(() => play(counter, fresh(), 1, add(1)), 'not_awaited');
  });

  it('accepts an action whose keys are in another order', () => {
    const reordered = { n: 1, type: 'add' } as unknown as CounterAction;
    const m = play(counter, fresh(), 0, reordered);
    expect(m.state.total).toBe(1);
  });

  it('raises not_awaited on play and nothing_to_undo on undo for an out-of-range seat', () => {
    const m = provisional();
    for (const seat of [-1, 2, 1.5, 1, Number.NaN]) {
      expectCode(() => play(counter, m, seat, add(1)), 'not_awaited');
      expectCode(() => undo(counter, m, seat), 'nothing_to_undo');
      expect(canUndo(m, seat)).toBe(false);
    }
  });

  it('raises game_over for an action after the end of the game', () => {
    const m = finished();
    expectCode(() => play(counter, m, 0, add(1)), 'game_over');
    expectCode(() => play(counter, m, 1, add(1)), 'game_over');
  });
});

describe('play with several awaited seats', () => {
  // While the total is even, both seats are awaited: the active seat to play, the other one to pass.
  const contested = defineGame<CounterState, CounterAction, CounterState>({
    ...counter,
    awaiting: (state) => {
      if (state.winner !== null) return [];
      const other = (state.active + 1) % state.seats;
      return state.total % 2 === 0
        ? [
            { seat: state.active, kind: 'play' },
            { seat: other, kind: 'react' },
          ]
        : [{ seat: state.active, kind: 'play' }];
    },
    legalActions: (state, seat) => {
      if (state.winner !== null) return [];
      if (seat === state.active) return counter.legalActions(state, seat);
      return state.total % 2 === 0 && seat === (state.active + 1) % state.seats ? [pass] : [];
    },
  });
  const start = (): M => startMatch(contested, { seed: SEED, seats: 2, options: undefined });

  it('does not keep an undoable action provisional while another seat is still awaited', () => {
    const m = play(contested, start(), 0, add(2));
    expect(contested.awaiting(m.state).map((e) => e.seat)).toEqual([0, 1]);
    expect(m.provisional).toEqual([]);
    expect(canUndo(m, 0)).toBe(false);
    expect(viewOf(contested, m, 1).total).toBe(2);
  });

  it('keeps an undoable action provisional only while its author is the only awaited seat', () => {
    const m = play(contested, start(), 0, add(1));
    expect(contested.awaiting(m.state).map((e) => e.seat)).toEqual([0]);
    expect(m.provisional).toHaveLength(1);
    expectCode(() => play(contested, m, 1, pass), 'not_awaited');
    // Back to an even total: seat 1 is awaited again, so nothing stays provisional.
    const next = play(contested, m, 0, add(1));
    expect(next.provisional).toEqual([]);
    expect(viewOf(contested, next, 1).total).toBe(2);
  });

  it('restores, on undo, a state where the other seat is awaited again', () => {
    const m = undo(contested, play(contested, start(), 0, add(1)), 0);
    expect(contested.awaiting(m.state).map((e) => e.seat)).toEqual([0, 1]);
    expect(play(contested, m, 1, pass).state.active).toBe(0);
  });
});

describe('the action recorded', () => {
  const offered: readonly CounterAction[] = Object.freeze([add(1), add(2), pass]);
  const received: CounterAction[] = [];
  // legalActions always returns the same objects; apply records what it is given.
  const recording = defineGame<CounterState, CounterAction, CounterState>({
    ...counter,
    legalActions: (state, seat) => (counter.legalActions(state, seat).length > 0 ? offered : []),
    apply: (state, seat, action) => {
      received.push(action);
      return counter.apply(state, seat, action);
    },
  });

  it('is the matching legal action, not the caller object, in apply and in the provisional entry', () => {
    const reordered = { n: 1, type: 'add' } as unknown as CounterAction;
    const start = startMatch(recording, { seed: SEED, seats: 2, options: undefined });
    const m = play(recording, start, 0, reordered);
    expect(received.at(-1)).toBe(offered[0]);
    expect(m.provisional[0]?.action).toBe(offered[0]);
  });
});

describe('committedState', () => {
  it('returns the state before the first provisional action even when it is null', () => {
    const m: M = {
      ...provisional(),
      provisional: [{ seat: 0, action: add(1), before: null as unknown as CounterState }],
    };
    expect(committedState(m)).toBeNull();
  });
});

describe('viewOf', () => {
  it.each([-1, 2, 7, 1.5, Number.NaN, 'nobody'])(
    'rejects the viewer %s as invalid_seats',
    (viewer) => {
      const m = provisional();
      expectCode(() => viewOf(counter, m, viewer as Viewer), 'invalid_seats');
      expectCode(() => viewOf(counter, m, viewer as Viewer, 'everyone'), 'invalid_seats');
    },
  );

  it('accepts every seat of the match and the spectator', () => {
    const m = fresh(3);
    for (const viewer of [0, 1, 2, 'spectator'] as const) {
      expect(viewOf(counter, m, viewer).total).toBe(0);
    }
  });
});

describe('undo', () => {
  it('rolls back one provisional action at a time', () => {
    const m = provisional();
    const once = undo(counter, m, 0);
    expect(once.state.total).toBe(1);
    expect(once.version).toBe(m.version + 1);
    expect(once.provisional).toHaveLength(1);
    const twice = undo(counter, once, 0);
    expect(twice.state.total).toBe(0);
    expect(twice.provisional).toEqual([]);
    expectCode(() => undo(counter, twice, 0), 'nothing_to_undo');
  });

  it('refuses an undo by another seat and changes nothing', () => {
    const m = provisional();
    const before = canonical(m);
    expectCode(() => undo(counter, m, 1), 'nothing_to_undo');
    expect(canonical(m)).toBe(before);
  });

  it('refuses an undo when nothing was played', () => {
    expectCode(() => undo(counter, fresh(), 0), 'nothing_to_undo');
  });
});

describe('purity', () => {
  it('never mutates the received match', () => {
    const m = provisional();
    const before = canonical(m);
    play(counter, m, 0, add(1));
    play(counter, m, 0, pass);
    undo(counter, m, 0);
    expect(canonical(m)).toBe(before);
  });
});
