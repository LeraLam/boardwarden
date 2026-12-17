import { describe, expect, it } from 'vitest';
import { defineGame } from '../src/contract.js';
import type { GameDefinition } from '../src/contract.js';
import { BoardwardenError } from '../src/errors.js';
import { play, startMatch, undo } from '../src/match.js';
import { assertGame, checkGame } from '../src/testing/index.js';
import type { CheckFailure, CheckName, CheckReport } from '../src/testing/index.js';
import { withGuards } from '../src/testing/guards.js';
import {
  busyIdle,
  dateView,
  endless,
  illegalDefault,
  leakyAwaiting,
  leakyLegal,
  leakyView,
  mapState,
  badRngOf,
  mutatingApply,
  randomSetup,
  scrambleKeepsRng,
  undoableDraw,
  undoableSilentDraw,
} from './fixtures/broken.js';
import { counter } from './fixtures/counter.js';
import type { CounterState } from './fixtures/counter.js';
import { race } from './fixtures/race.js';
import type { RaceAction, RaceState } from './fixtures/race.js';

/** The distinct checks that failed, sorted. */
function failedChecks(report: CheckReport): CheckName[] {
  return [...new Set(report.failures.map((failure) => failure.check))].sort();
}

/** The first failure of a given check; fails the test when there is none. */
function firstFailure(report: CheckReport, check: CheckName): CheckFailure {
  const failure = report.failures.find((f) => f.check === check);
  if (failure === undefined) return expect.unreachable(`no ${check} failure`);
  return failure;
}

/** `game` without one of its optional functions. */
function without<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  fn: 'scramble' | 'rngOf',
): GameDefinition<S, A, V, O> {
  const copy = { ...game };
  if (fn === 'scramble') delete copy.scramble;
  else delete copy.rngOf;
  return defineGame(copy);
}

/** Replays a failure's trail from startMatch and returns every state reached, the start included. */
function replay<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  failure: CheckFailure,
  options: O,
): S[] {
  let match = startMatch(game, { seed: failure.seed, seats: failure.seats, options });
  const states = [match.state];
  for (const entry of failure.trail) {
    match =
      'undo' in entry
        ? undo(game, match, entry.seat)
        : play(game, match, entry.seat, entry.action as A);
    states.push(match.state);
  }
  return states;
}

describe('checkGame on the reference games', () => {
  it('finds nothing wrong with race, and skips nothing', () => {
    const report = checkGame(race, { runs: 100 });
    expect(report.failures).toEqual([]);
    expect(report.skipped).toEqual([]);
    expect(report.skipped).not.toContain('generator');
    expect(report.runs).toBe(100);
    expect(report.steps).toBeGreaterThan(100);
  });

  it('finds nothing wrong with counter, and skips the checks that need scramble', () => {
    const report = checkGame(counter);
    expect(report.failures).toEqual([]);
    expect(report.runs).toBe(200);
    expect(report.skipped).toEqual(['non_interference', 'undo_reveals_nothing', 'generator']);
  });

  it('gives the same report for the same seed, and another one for another seed', () => {
    const a = checkGame(undoableDraw, { runs: 20 });
    expect(checkGame(undoableDraw, { runs: 20 })).toEqual(a);
    const b = checkGame(undoableDraw, { runs: 20, seed: '0123456789abcdef0123456789abcdef' });
    expect(b.failures.map((f) => f.seed)).not.toEqual(a.failures.map((f) => f.seed));
  });
});

describe('checkGame generator check', () => {
  it('lets a hidden draw in an undoable action pass undo_reveals_nothing, then catches it', () => {
    const report = checkGame(undoableSilentDraw, { runs: 30 });
    expect(report.failures.some((f) => f.check === 'undo_reveals_nothing')).toBe(false);
    expect(failedChecks(report)).toEqual(['generator']);
    const failure = firstFailure(report, 'generator');
    expect(failure.message).toContain('isUndoable');
    expect(failure.hint).toContain('isUndoable');
  });

  it('names scramble when it keeps the generator', () => {
    const report = checkGame(scrambleKeepsRng, { runs: 5 });
    expect(failedChecks(report)).toEqual(['generator']);
    expect(firstFailure(report, 'generator').message).toContain('scramble');
  });

  it('names scramble when it changes the number of generators', () => {
    // The state lists a second generator only when its first word is odd: scramble changes the parity.
    const game = defineGame({
      ...race,
      rngOf: (state) => (state.rng[0] % 2 === 0 ? [state.rng] : [state.rng, state.rng]),
    });
    const failure = firstFailure(checkGame(game, { runs: 3 }), 'generator');
    expect(failure.message).toContain('scramble');
    expect(failure.message).toContain('number of generators');
  });

  it.each([
    ['all zero', [[0, 0, 0, 0]]],
    ['too short', [[1, 2, 3]]],
    ['not an integer', [[1.5, 0, 0, 1]]],
    ['out of range', [[2 ** 32, 1, 1, 1]]],
    ['not an array of generators', 'oops'],
  ])('names rngOf when it returns %s', (_what, value) => {
    const report = checkGame(badRngOf(value), { runs: 1 });
    expect(failedChecks(report)).toEqual(['generator']);
    const failure = firstFailure(report, 'generator');
    expect(failure.message).toContain('rngOf');
    expect(failure.hint).toContain('rngOf');
  });

  it('blames rngOf when it throws', () => {
    const game = defineGame({
      ...race,
      rngOf: () => {
        throw new Error('boom');
      },
    });
    const failure = firstFailure(checkGame(game, { runs: 1 }), 'generator');
    expect(failure.message).toContain('rngOf');
    expect(failure.message).toContain('boom');
  });

  it('runs the shape check without scramble, and skips nothing but the scramble checks', () => {
    const report = checkGame(without(race, 'scramble'), { runs: 5 });
    expect(report.failures).toEqual([]);
    expect(report.skipped).toEqual(['non_interference', 'undo_reveals_nothing']);
  });

  it('catches an invalid rngOf without scramble', () => {
    const report = checkGame(without(badRngOf([[0, 0, 0, 0]]), 'scramble'), { runs: 1 });
    expect(failedChecks(report)).toEqual(['generator']);
    expect(firstFailure(report, 'generator').message).toContain('rngOf(state)');
  });

  it('catches a hidden draw in an undoable action without scramble', () => {
    const report = checkGame(without(undoableSilentDraw, 'scramble'), { runs: 30 });
    expect(failedChecks(report)).toEqual(['generator']);
    expect(firstFailure(report, 'generator').message).toContain('isUndoable');
  });

  it('misses a hidden draw in an undoable action without rngOf', () => {
    const report = checkGame(without(undoableSilentDraw, 'rngOf'), { runs: 30 });
    expect(report.failures).toEqual([]);
    expect(report.skipped).toEqual(['generator']);
  });

  it('names scramble when rngOf finds an all-zero generator in the scrambled state', () => {
    const game = defineGame({
      ...race,
      scramble: (state, viewer, seed) =>
        ({ ...race.scramble?.(state, viewer, seed), rng: [0, 0, 0, 0] }) as RaceState,
    });
    const failure = firstFailure(checkGame(game, { runs: 1 }), 'generator');
    expect(failure.message).toContain('rngOf(scramble(state');
    expect(failure.message).toContain('all zero');
    expect(failure.hint).toContain('scramble');
  });

  it('names scramble when rngOf returns no array for the scrambled state', () => {
    // scramble marks the states it returns; rngOf returns a string for them.
    type Marked = RaceState & { scrambled?: true };
    const game = defineGame({
      ...race,
      scramble: (state, viewer, seed) =>
        ({ ...race.scramble?.(state, viewer, seed), scrambled: true }) as Marked,
      rngOf: (state: Marked) =>
        (state.scrambled === true ? 'oops' : [state.rng]) as readonly RaceState['rng'][],
    });
    const failure = firstFailure(checkGame(game, { runs: 1 }), 'generator');
    expect(failure.message).toContain('rngOf(scramble(state');
    expect(failure.message).toContain('did not return an array');
    expect(failure.hint).toContain('scramble');
  });
});

describe('checkGame on broken games', () => {
  const cases: [string, CheckName, typeof race][] = [
    ['mutatingApply', 'purity', mutatingApply],
    ['randomSetup', 'purity', randomSetup],
    ['leakyView', 'non_interference', leakyView],
    ['dateView', 'non_interference', dateView],
    ['leakyLegal', 'non_interference', leakyLegal],
    ['leakyAwaiting', 'non_interference', leakyAwaiting],
    ['undoableDraw', 'undo_reveals_nothing', undoableDraw],
    ['illegalDefault', 'default_action', illegalDefault],
    ['mapState', 'json', mapState],
    ['endless', 'default_terminates', endless],
    ['busyIdle', 'idle_seats', busyIdle],
  ];

  it.each(cases)('%s fails %s, and only that check', (_name, check, game) => {
    // A lower step limit keeps endless fast: its draw-only games grow hands without bound.
    const report = checkGame(game, { runs: 30, maxSteps: 2000 });
    expect(failedChecks(report)).toEqual([check]);
    const failure = firstFailure(report, check);
    expect(failure.seed).toMatch(/^[0-9a-f]{32}$/);
    expect([2, 3, 4]).toContain(failure.seats);
    expect(failure.hint.length).toBeGreaterThan(20);
  });

  it('names the contract function to fix', () => {
    expect(firstFailure(checkGame(mutatingApply, { runs: 1 }), 'purity').message).toContain(
      'apply',
    );
    expect(firstFailure(checkGame(randomSetup, { runs: 1 }), 'purity').message).toContain(
      'Math.random',
    );
    expect(firstFailure(checkGame(leakyView, { runs: 1 }), 'non_interference').hint).toContain(
      'viewFor',
    );
    expect(
      firstFailure(checkGame(undoableDraw, { runs: 5 }), 'undo_reveals_nothing').hint,
    ).toContain('isUndoable');
    expect(firstFailure(checkGame(illegalDefault, { runs: 1 }), 'default_action').hint).toContain(
      'defaultAction',
    );
    const json = firstFailure(checkGame(mapState, { runs: 1 }), 'json');
    expect(json.message).toContain('state.seen');
    expect(json.message).toContain('Map');
    expect(firstFailure(checkGame(busyIdle, { runs: 1 }), 'idle_seats').hint).toContain(
      'legalActions',
    );
  });

  it('blames viewFor for a view that is not pure JSON, naming its path', () => {
    const failure = firstFailure(checkGame(dateView, { runs: 1 }), 'non_interference');
    expect(failure.message).toContain('view.stamp is a Date');
    expect(failure.hint).toContain('Fix viewFor');
  });

  it('blames legalActions and awaiting when they depend on what a seat cannot see', () => {
    const legal = firstFailure(checkGame(leakyLegal, { runs: 5 }), 'non_interference');
    expect(legal.message).toContain('legalActions(state, ');
    expect(legal.hint).toContain('Fix legalActions');
    const awaited = firstFailure(checkGame(leakyAwaiting, { runs: 5 }), 'non_interference');
    expect(awaited.message).toContain('awaiting(state)');
    expect(awaited.hint).toContain('Fix awaiting');
  });

  it('reports the failing action of undoableDraw as the last entry of the trail', () => {
    const failure = firstFailure(checkGame(undoableDraw, { runs: 5 }), 'undo_reveals_nothing');
    expect(failure.step).toBe(failure.trail.length);
    expect(failure.trail.at(-1)).toMatchObject({ action: { type: 'draw' } });
  });

  it('runs one default-only game per seat count for default_terminates', () => {
    const report = checkGame(endless, { runs: 0, maxSteps: 300 });
    expect(report.runs).toBe(0);
    expect(report.failures.map((f) => [f.check, f.seats, f.step])).toEqual([
      ['default_terminates', 2, 300],
      ['default_terminates', 3, 300],
      ['default_terminates', 4, 300],
    ]);
  });
});

describe('a failure can be reproduced', () => {
  // Defect that appears in the middle of a game: once a score reaches 6, the default is illegal.
  const lateDefault = defineGame({
    ...race,
    defaultAction: (state, seat) =>
      Math.max(...state.scores) >= 6 ? { type: 'play', card: 99 } : race.defaultAction(state, seat),
  });

  it('replaying the trail from startMatch with the failure seed reaches the failing state', () => {
    const report = checkGame(lateDefault, { runs: 10 });
    const failure = report.failures.find((f) => f.trail.length > 0);
    if (failure === undefined) return expect.unreachable('no failure with a trail');
    expect(failure.check).toBe('default_action');
    expect(failure.step).toBe(failure.trail.length);
    const states = replay(lateDefault, failure, { target: 12 });
    const reached = states.at(-1);
    const previous = states.at(-2);
    expect(Math.max(...(reached?.scores ?? []))).toBeGreaterThanOrEqual(6);
    expect(Math.max(...(previous?.scores ?? []))).toBeLessThan(6);
  });
});

describe('checkGame on games that break other rules', () => {
  let calls = 0;
  const drifting = defineGame({
    ...counter,
    // A module-level counter leaks into the state: replays differ.
    setup: (ctx) => {
      const state = { ...counter.setup(ctx), calls: (calls += 1) };
      return state;
    },
  });

  it('detects a game that does not replay identically (determinism)', () => {
    const report = checkGame(drifting, { runs: 3 });
    expect(failedChecks(report)).toEqual(['determinism']);
    expect(firstFailure(report, 'determinism').message).toContain('state.calls');
  });

  const holes: number[] = [];
  holes[1] = 5;
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  // A prototype without a constructor: the kit cannot name the kind of object.
  const bare = Object.create(null) as object;
  const notJson: [string, unknown, string][] = [
    ['NaN', Number.NaN, 'state.extra is NaN'],
    ['undefined', undefined, 'state.extra is undefined'],
    ['a function', () => 1, 'state.extra is a function'],
    ['a Date', new Date(0), 'state.extra is a Date'],
    ['an empty array slot', holes, 'state.extra[0] is an empty array slot'],
    ['a cycle', cycle, 'state.extra.self contains itself'],
    ['Infinity under an odd key', { 'a-b': [Infinity] }, 'state.extra["a-b"][0] is Infinity'],
    ['an object with no constructor', Object.create(bare) as object, 'non-plain object'],
  ];

  it.each(notJson)('names the path of %s in the state (json)', (_name, extra, words) => {
    const game = defineGame({
      ...counter,
      setup: (ctx) => {
        const state = { ...counter.setup(ctx), extra };
        return state;
      },
    });
    const failure = firstFailure(checkGame(game, { runs: 1 }), 'json');
    expect(failure.message).toContain(words);
    expect(failure.hint).toContain('setup');
  });

  it('detects an undoable action whose legality depends on hidden information', () => {
    // Drawing is offered only when the hidden top card is even, and is declared undoable.
    const peeking = defineGame({
      ...race,
      legalActions: (state, seat) =>
        race
          .legalActions(state, seat)
          .filter((action) => action.type !== 'draw' || (state.deck.at(-1) ?? 1) % 2 === 0),
      defaultAction: (state, seat): RaceAction =>
        state.pending === null ? { type: 'end' } : race.defaultAction(state, seat),
      isUndoable: (_before, _seat, action) => action.type !== 'play' || action.card !== 10,
    });
    const report = checkGame(peeking, { runs: 30, maxSteps: 300 });
    const reasons = report.failures
      .filter((f) => f.check === 'undo_reveals_nothing')
      .map((f) => f.message);
    expect(reasons.some((message) => message.includes('not legal on scramble'))).toBe(true);
  });

  it('blames apply for a state that stops being JSON after an action (json)', () => {
    const game = defineGame({
      ...counter,
      apply: (state, seat, action) => {
        const next = { ...counter.apply(state, seat, action), extra: Number.NaN };
        return next;
      },
    });
    const failure = firstFailure(checkGame(game, { runs: 1 }), 'json');
    expect(failure.message).toContain('after step 1');
    expect(failure.hint).toContain('Fix apply');
    expect(failure.step).toBe(1);
  });

  const counterVariants: [string, Partial<GameDefinition<CounterState, never, never>>, string][] = [
    [
      'awaits a seat after the end',
      { awaiting: (s) => [{ seat: s.active, kind: 'play' }] },
      'over',
    ],
    ['awaits nobody while running', { awaiting: () => [] }, 'nobody'],
    ['awaits a seat that does not exist', { awaiting: () => [{ seat: 7, kind: 'play' }] }, '7'],
    ['offers no action to the awaited seat', { legalActions: () => [] }, 'no legal action'],
  ];

  it.each(counterVariants)('detects a game that %s (progress)', (_name, change, words) => {
    const game = defineGame({ ...counter, ...change });
    const report = checkGame(game, { runs: 5 });
    expect(failedChecks(report)).toContain('progress');
    expect(firstFailure(report, 'progress').message).toContain(words);
  });

  it('detects a game that does not end within maxSteps (progress and default_terminates)', () => {
    const report = checkGame(counter, { runs: 5, maxSteps: 3 });
    expect(failedChecks(report)).toEqual(['default_terminates', 'progress']);
    expect(firstFailure(report, 'progress').message).toContain('3 steps');
  });

  it('turns an exception of game code into a failure of the check in progress', () => {
    const throwing = defineGame({
      ...race,
      viewFor: () => {
        throw new Error('view exploded');
      },
    });
    const failure = firstFailure(checkGame(throwing, { runs: 1 }), 'non_interference');
    expect(failure.message).toContain('game.viewFor(state, 0) threw');
    expect(failure.message).toContain('view exploded');
    expect(failure.hint).toContain('viewFor');
  });

  it('names a cyclic view as a view that is not pure JSON', () => {
    const cyclic = defineGame({
      ...race,
      viewFor: (state, viewer) => {
        const view: Record<string, unknown> = { ...race.viewFor(state, viewer) };
        view.self = view;
        return view as never;
      },
    });
    const failure = firstFailure(checkGame(cyclic, { runs: 1 }), 'non_interference');
    expect(failure.message).toContain('view.self contains itself (a cycle)');
    expect(failure.hint).toContain('Fix viewFor');
  });

  it('does not blame the referee for an error that is not one of its own', () => {
    // A cyclic legal action makes the comparison of legal actions overflow the stack inside the kit.
    const cyclic = defineGame({
      ...race,
      legalActions: (state, seat) =>
        race.legalActions(state, seat).map((action) => {
          const looped: Record<string, unknown> = { ...action };
          looped.self = looped;
          return looped as never;
        }),
    });
    const failure = firstFailure(checkGame(cyclic, { runs: 1 }), 'non_interference');
    expect(failure.message).not.toContain('referee');
    expect(failure.message).toContain('unexpected error');
    expect(failure.hint).toContain('cycle');
  });

  it('detects a clock read and a Math.random call that the game swallowed (purity)', () => {
    const clock = defineGame({
      ...race,
      apply: (state, seat, action) => ({ ...race.apply(state, seat, action), at: Date.now() }),
    });
    expect(firstFailure(checkGame(clock, { runs: 1 }), 'purity').message).toContain('Date.now');
    const swallowed = defineGame({
      ...counter,
      setup: (ctx) => {
        try {
          Math.random();
        } catch {
          // A game that hides the error is still caught.
        }
        return counter.setup(ctx);
      },
    });
    expect(failedChecks(checkGame(swallowed, { runs: 1 }))).toEqual(['purity']);
  });

  it('reports a step that the referee refuses because legalActions changed its answer', () => {
    let calls = 0;
    // The awaited seat is offered only "add 1", then, when the referee asks again, everything else.
    const fickle = defineGame({
      ...counter,
      legalActions: (state, seat) => {
        const all = counter.legalActions(state, seat);
        if (all.length === 0) return all;
        calls += 1;
        return all.filter(
          (action) => (action.type === 'add' && action.n === 1) === (calls % 2 === 1),
        );
      },
    });
    const failure = firstFailure(checkGame(fickle, { runs: 1, seats: [2] }), 'progress');
    expect(failure.message).toContain('referee refused');
    expect(failure.message).toContain('illegal');
    expect(failure.step).toBe(0);
  });
});

describe('guards', () => {
  it('restores Math.random, Date.now and performance.now after checkGame', () => {
    const random = Math.random;
    const now = Date.now;
    const perf: unknown = Reflect.get(performance, 'now');
    checkGame(randomSetup, { runs: 3 });
    expect(Math.random).toBe(random);
    expect(Date.now).toBe(now);
    expect(Reflect.get(performance, 'now')).toBe(perf);
    expect(Math.random()).toBeLessThan(1);
    expect(typeof performance.now()).toBe('number');
  });

  it('forbids the three functions inside, restores them after an exception, and nests', () => {
    const random = Math.random;
    expect(() => withGuards(() => Math.random())).toThrow(BoardwardenError);
    expect(() => withGuards(() => Date.now())).toThrow(/Date\.now/);
    expect(() => withGuards(() => performance.now())).toThrow(/performance\.now/);
    expect(Math.random).toBe(random);
    const inner = withGuards(() => withGuards(() => 1) + 1);
    expect(inner).toBe(2);
    expect(Math.random).toBe(random);
    expect(Date.now()).toBeGreaterThan(0);
  });

  it('restores what it patched and blames no game when a function cannot be replaced', () => {
    const random = Math.random;
    const RealDate = Date;
    // A Date whose `now` is locked, as under SES lockdown or --frozen-intrinsics.
    class LockedDate extends RealDate {}
    Object.defineProperty(LockedDate, 'now', { value: RealDate.now, configurable: false });
    Reflect.set(globalThis, 'Date', LockedDate);
    try {
      expect(() => withGuards(() => 1)).toThrow(/cannot install its guards/);
      expect(Math.random).toBe(random);
      let thrown: unknown;
      try {
        checkGame(counter, { runs: 1 });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(BoardwardenError);
      expect((thrown as BoardwardenError).code).toBe('check_failed');
      expect((thrown as BoardwardenError).message).toContain('Date.now');
      expect(Math.random).toBe(random);
    } finally {
      Reflect.set(globalThis, 'Date', RealDate);
    }
    expect(Math.random()).toBeLessThan(1);
  });

  it('reports a swallowed forbidden call even when the game then throws something else', () => {
    const game = defineGame({
      ...counter,
      setup: (ctx) => {
        try {
          Math.random();
        } catch {
          throw new Error('boom after random');
        }
        return counter.setup(ctx);
      },
    });
    const report = checkGame(game, { runs: 1 });
    expect(failedChecks(report)).toEqual(['purity']);
    expect(firstFailure(report, 'purity').message).toContain('Math.random');
  });
});

describe('options', () => {
  it('uses the given seats and options', () => {
    const report = checkGame(race, { runs: 4, seats: [3], options: () => ({ target: 5 }) });
    expect(report.failures).toEqual([]);
    expect(report.runs).toBe(4);
  });

  it('rejects invalid options with a hint', () => {
    expect(() => checkGame(race, { seats: [5] })).toThrow(BoardwardenError);
    expect(() => checkGame(race, { runs: -1 })).toThrow(/runs/);
    expect(() => checkGame(race, { maxSteps: 0 })).toThrow(/maxSteps/);
    expect(() => checkGame(race, { seed: 'nope' })).toThrow(BoardwardenError);
  });
});

describe('assertGame', () => {
  it('does nothing for a correct game', () => {
    expect(() => {
      assertGame(race, { runs: 10 });
    }).not.toThrow();
  });

  it('throws check_failed listing the failures and how to reproduce them', () => {
    try {
      assertGame(leakyView, { runs: 10 });
      expect.unreachable('assertGame should throw');
    } catch (error) {
      expect(error).toBeInstanceOf(BoardwardenError);
      const e = error as BoardwardenError;
      expect(e.code).toBe('check_failed');
      expect(e.message).toContain('non_interference');
      expect(e.message).toMatch(/seed [0-9a-f]{32}/);
      expect(e.message.match(/^- /gm)).toHaveLength(5);
    }
  });
});
