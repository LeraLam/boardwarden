import { describe, expect, it } from 'vitest';
import { defineGame } from '../src/contract.js';
import type { GameDefinition } from '../src/contract.js';
import { BoardwardenError } from '../src/errors.js';

interface State {
  readonly n: number;
}
interface Action {
  readonly type: 'add';
}
interface View {
  readonly n: number;
}

function valid(): GameDefinition<State, Action, View> {
  return {
    name: 'counter',
    version: '1.0.0',
    seats: { min: 1, max: 4 },
    setup: () => ({ n: 0 }),
    awaiting: (state) => (state.n >= 3 ? [] : [{ seat: 0, kind: 'add' }]),
    legalActions: (state) => (state.n >= 3 ? [] : [{ type: 'add' }]),
    apply: (state) => ({ n: state.n + 1 }),
    defaultAction: () => ({ type: 'add' }),
    viewFor: (state) => ({ n: state.n }),
    result: (state) =>
      state.n >= 3 ? { status: 'over', ranking: [[0]], reason: 'done' } : { status: 'playing' },
  };
}

/** Runs `defineGame` on a malformed definition and returns the raised error. */
function rejection(broken: unknown): BoardwardenError {
  try {
    defineGame(broken as GameDefinition<State, Action, View>);
  } catch (error) {
    if (error instanceof BoardwardenError) return error;
    throw error;
  }
  throw new Error('defineGame accepted a malformed definition');
}

function expectInvalid(broken: unknown, field: string): void {
  const error = rejection(broken);
  expect(error.code).toBe('invalid_game');
  expect(error.hint).toContain(`"${field}"`);
}

describe('defineGame', () => {
  it('returns a frozen object equal to its input', () => {
    const input = valid();
    const game = defineGame(input);
    expect(game).toEqual(input);
    expect(Object.isFrozen(game)).toBe(true);
    expect(Object.isFrozen(game.seats)).toBe(true);
  });

  it('does not freeze the caller object', () => {
    const input = valid();
    defineGame(input);
    expect(Object.isFrozen(input)).toBe(false);
    expect(Object.isFrozen(input.seats)).toBe(false);
  });

  it('accepts the optional members when they are functions', () => {
    const game = defineGame({
      ...valid(),
      parseOptions: () => undefined,
      isUndoable: () => true,
      scramble: (state: State) => state,
      rngOf: () => [],
    });
    expect(typeof game.parseOptions).toBe('function');
    expect(typeof game.isUndoable).toBe('function');
    expect(typeof game.scramble).toBe('function');
    expect(typeof game.rngOf).toBe('function');
  });

  it('rejects an empty name', () => {
    expectInvalid({ ...valid(), name: '' }, 'name');
  });

  it('rejects an empty version', () => {
    expectInvalid({ ...valid(), version: '' }, 'version');
  });

  it('rejects a missing seats object', () => {
    expectInvalid({ ...valid(), seats: undefined }, 'seats');
  });

  it('rejects seats.min below 1', () => {
    expectInvalid({ ...valid(), seats: { min: 0, max: 2 } }, 'seats.min');
  });

  it('rejects seats.min above seats.max', () => {
    expectInvalid({ ...valid(), seats: { min: 3, max: 2 } }, 'seats.max');
  });

  it('rejects non-integer seat bounds', () => {
    expectInvalid({ ...valid(), seats: { min: 1.5, max: 4 } }, 'seats.min');
    expectInvalid({ ...valid(), seats: { min: 1, max: 2.5 } }, 'seats.max');
  });

  it.each(['setup', 'awaiting', 'legalActions', 'apply', 'defaultAction', 'viewFor', 'result'])(
    'rejects a missing %s function',
    (field) => {
      const broken = Object.fromEntries(Object.entries(valid()).filter(([key]) => key !== field));
      expectInvalid(broken, field);
    },
  );

  it.each(['setup', 'awaiting', 'legalActions', 'apply', 'defaultAction', 'viewFor', 'result'])(
    'rejects a %s that is not a function',
    (field) => {
      expectInvalid({ ...valid(), [field]: 42 }, field);
    },
  );

  it.each(['parseOptions', 'isUndoable', 'scramble', 'rngOf'])(
    'rejects a present %s that is not a function',
    (field) => {
      expectInvalid({ ...valid(), [field]: 'nope' }, field);
    },
  );
});

describe('defineGame on unusual input', () => {
  it.each([undefined, null, 42, 'game', [], () => undefined])(
    'rejects a non-object definition (%s) naming "definition"',
    (input) => {
      expectInvalid(input, 'definition');
    },
  );

  it('accepts a class-based game and keeps every method', () => {
    class ClassGame implements GameDefinition<State, Action, View> {
      readonly name = 'class-counter';
      readonly version = '1';
      readonly seats = { min: 1, max: 2 };
      setup(): State {
        return { n: 0 };
      }
      awaiting(): readonly [] {
        return [];
      }
      legalActions(): readonly Action[] {
        return [{ type: 'add' }];
      }
      apply(state: State): State {
        return { n: state.n + 1 };
      }
      defaultAction(): Action {
        return { type: 'add' };
      }
      viewFor(state: State): View {
        return { n: state.n };
      }
      result(): { readonly status: 'playing' } {
        return { status: 'playing' };
      }
    }
    const game = defineGame(new ClassGame());
    expect(game.name).toBe('class-counter');
    expect(game.setup({ seed: 's', seats: 1, options: undefined })).toEqual({ n: 0 });
    expect(game.apply({ n: 1 }, 0, { type: 'add' })).toEqual({ n: 2 });
    expect(game.legalActions({ n: 0 }, 0)).toEqual([{ type: 'add' }]);
    expect(game.defaultAction({ n: 0 }, 0)).toEqual({ type: 'add' });
    expect(game.viewFor({ n: 3 }, 'spectator')).toEqual({ n: 3 });
    expect(game.result({ n: 0 })).toEqual({ status: 'playing' });
    expect(game.awaiting({ n: 0 })).toEqual([]);
    expect(Object.isFrozen(game)).toBe(true);
  });
});
