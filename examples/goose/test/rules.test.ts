import { describe, expect, it } from 'vitest';
import { game, rollDie, setupState, type State } from '../src/game.js';

const SEED = '00112233445566778899aabbccddeeff';

/** A fresh state with some fields replaced. */
function withState(seats: number, patch: Partial<State>): State {
  return { ...setupState(SEED, seats), ...patch };
}

describe('setup', () => {
  it('puts every seat on square 0 and gives the first turn to seat 0', () => {
    const state = setupState(SEED, 3);
    expect(state.positions).toEqual([0, 0, 0]);
    expect(state.stuck).toEqual([false, false, false]);
    expect(state.skips).toEqual([0, 0, 0]);
    expect(state.active).toBe(0);
    expect(state.winner).toBeNull();
    expect(game.seats).toEqual({ min: 2, max: 4 });
  });
});

describe('a plain move', () => {
  it('moves the active seat by the die and passes the turn', () => {
    const next = rollDie(withState(2, { positions: [10, 0] }), 3);
    expect(next.positions).toEqual([13, 0]);
    expect(next.active).toBe(1);
    expect(next.last).toEqual({ seat: 0, die: 3, from: 10, to: 13, events: [] });
  });

  it('wraps the turn from the last seat to the first', () => {
    const next = rollDie(withState(3, { positions: [0, 0, 10], active: 2 }), 1);
    expect(next.active).toBe(0);
  });
});

describe('geese', () => {
  // Goose 50 is covered apart: with a die of 2 it lands on the prison (52).
  it.each([9, 14, 18, 23, 27, 32, 36, 41, 45, 54, 59])(
    'replays the same move from the goose on square %i',
    (goose) => {
      const die = 2;
      const from = goose - die;
      const next = rollDie(withState(2, { positions: [from, 0] }), die);
      expect(next.last?.events).toContain('goose');
      expect(next.positions[0]).toBe(goose + die);
    },
  );

  it('replays the move from goose 50 and lands on the prison (52), which holds the seat', () => {
    const next = rollDie(withState(2, { positions: [48, 0] }), 2);
    expect(next.positions[0]).toBe(52);
    expect(next.stuck[0]).toBe(true);
    expect(next.last?.events).toEqual(['goose', 'prison']);
  });

  it('chains geese: 4 + 5 lands on 9, then 14, then 19 (the inn)', () => {
    const next = rollDie(withState(2, { positions: [4, 0] }), 5);
    expect(next.positions[0]).toBe(19);
    expect(next.last?.events).toEqual(['goose', 'goose', 'inn']);
  });

  it('plays again from the goose with the same die and then passes the turn', () => {
    const next = rollDie(withState(2, { positions: [7, 0] }), 2);
    // 7 + 2 = 9 (goose) -> 11
    expect(next.positions[0]).toBe(11);
    expect(next.active).toBe(1);
  });
});

describe('the bridge', () => {
  it('sends square 6 to square 12', () => {
    const next = rollDie(withState(2, { positions: [3, 0] }), 3);
    expect(next.positions[0]).toBe(12);
    expect(next.last?.events).toEqual(['bridge']);
  });
});

describe('the inn', () => {
  it('makes the seat skip its next turn', () => {
    const state = withState(2, { positions: [17, 0] });
    const afterInn = rollDie(state, 2);
    expect(afterInn.positions[0]).toBe(19);
    expect(afterInn.skips[0]).toBe(1);
    expect(afterInn.last?.events).toEqual(['inn']);
    const afterOther = rollDie(afterInn, 1);
    // Seat 1 played; seat 0 skips and seat 1 plays again.
    expect(afterOther.active).toBe(1);
    expect(afterOther.skips[0]).toBe(0);
    const afterSecond = rollDie(afterOther, 1);
    expect(afterSecond.active).toBe(0);
  });

  it('does not lose the turn when the innkeeper is the only free seat', () => {
    const state = withState(2, {
      positions: [17, 31],
      stuck: [false, true],
    });
    const next = rollDie(state, 2);
    expect(next.skips[0]).toBe(0);
    expect(next.active).toBe(0);
  });
});

describe('the well and the prison', () => {
  it.each([
    [31, 'well', 28],
    [52, 'prison', 49],
  ] as const)('holds a seat on square %i (%s)', (square, event, from) => {
    const next = rollDie(withState(3, { positions: [from, 0, 0] }), 3);
    expect(next.positions[0]).toBe(square);
    expect(next.stuck[0]).toBe(true);
    expect(next.last?.events).toEqual([event]);
    expect(next.active).toBe(1);
  });

  it('skips a stuck seat', () => {
    const state = withState(3, { positions: [31, 0, 0], stuck: [true, false, false], active: 2 });
    const next = rollDie(state, 1);
    expect(next.active).toBe(1);
  });

  it('frees the occupant when another seat arrives, and takes its place', () => {
    const state = withState(3, {
      positions: [31, 28, 0],
      stuck: [true, false, false],
      active: 1,
    });
    const next = rollDie(state, 3);
    expect(next.positions).toEqual([31, 31, 0]);
    expect(next.stuck).toEqual([false, true, false]);
    expect(next.last?.events).toEqual(['freed', 'well']);
    expect(next.active).toBe(2);
  });

  it('frees the occupant of the prison when another seat arrives, and takes its place', () => {
    const state = withState(3, {
      positions: [52, 49, 0],
      stuck: [true, false, false],
      active: 1,
    });
    const next = rollDie(state, 3);
    expect(next.positions).toEqual([52, 52, 0]);
    expect(next.stuck).toEqual([false, true, false]);
    expect(next.last?.events).toEqual(['freed', 'prison']);
    expect(next.active).toBe(2);
  });

  it('never holds the last free seat, so the game cannot deadlock', () => {
    const state = withState(2, { positions: [31, 49], stuck: [true, false], active: 1 });
    const next = rollDie(state, 3);
    expect(next.positions).toEqual([31, 52]);
    expect(next.stuck).toEqual([true, false]);
    expect(next.active).toBe(1);
    expect(next.last?.events).toEqual([]);
  });
});

describe('the maze and death', () => {
  it('sends square 42 back to 30', () => {
    const next = rollDie(withState(2, { positions: [39, 0] }), 3);
    expect(next.positions[0]).toBe(30);
    expect(next.last?.events).toEqual(['maze']);
  });

  it('sends square 58 back to the start', () => {
    const next = rollDie(withState(2, { positions: [55, 0] }), 3);
    expect(next.positions[0]).toBe(0);
    expect(next.last?.events).toEqual(['death']);
  });
});

describe('the end of the board', () => {
  it('wins on an exact roll to 63', () => {
    const next = rollDie(withState(2, { positions: [60, 5] }), 3);
    expect(next.positions[0]).toBe(63);
    expect(next.winner).toBe(0);
    expect(next.last?.events).toEqual(['finish']);
    expect(game.awaiting(next)).toEqual([]);
    expect(game.legalActions(next, 0)).toEqual([]);
  });

  it('bounces back by the surplus', () => {
    const next = rollDie(withState(2, { positions: [61, 0] }), 4);
    // 61 + 4 = 65 -> 63 - 2 = 61
    expect(next.positions[0]).toBe(61);
    expect(next.last?.events).toEqual(['bounce']);
    expect(next.winner).toBeNull();
  });

  it('applies the square reached after a bounce (62 + 6 = 68 -> 58, death)', () => {
    const next = rollDie(withState(2, { positions: [62, 0] }), 6);
    expect(next.positions[0]).toBe(0);
    expect(next.last?.events).toEqual(['bounce', 'death']);
  });

  it('continues from a goose reached after a bounce (61 + 6 = 67 -> 59, goose)', () => {
    const next = rollDie(withState(2, { positions: [61, 0] }), 6);
    // 59 is a goose: 59 + 6 = 65 -> 61
    expect(next.positions[0]).toBe(61);
    expect(next.last?.events).toEqual(['bounce', 'goose', 'bounce']);
  });
});

describe('result', () => {
  it('is playing until someone reaches 63', () => {
    expect(game.result(setupState(SEED, 2))).toEqual({ status: 'playing' });
  });

  it('ranks the winner first, then the others by position, ties sharing a group', () => {
    const state = withState(4, { positions: [20, 63, 40, 20], winner: 1 });
    expect(game.result(state)).toEqual({
      status: 'over',
      ranking: [[1], [2], [0, 3]],
      reason: 'reached square 63',
    });
  });
});

describe('the game contract', () => {
  it('rolls from the generator held in the state', () => {
    const state = setupState(SEED, 2);
    const next = game.apply(state, 0, { type: 'roll' });
    const die = next.last?.die ?? 0;
    expect(die).toBeGreaterThanOrEqual(1);
    expect(die).toBeLessThanOrEqual(6);
    expect(next.rng).not.toEqual(state.rng);
    expect(next).toEqual({ ...rollDie(state, die), rng: next.rng });
  });

  it('awaits only the active seat, which can only roll', () => {
    const state = setupState(SEED, 2);
    expect(game.awaiting(state)).toEqual([{ seat: 0, kind: 'roll' }]);
    expect(game.legalActions(state, 0)).toEqual([{ type: 'roll' }]);
    expect(game.legalActions(state, 1)).toEqual([]);
    expect(game.defaultAction(state, 0)).toEqual({ type: 'roll' });
  });

  it('shows everything but the generator', () => {
    const state = setupState(SEED, 2);
    const view = game.viewFor(state, 'spectator');
    expect(view).not.toHaveProperty('rng');
    expect(view).toEqual({
      positions: state.positions,
      stuck: state.stuck,
      skips: state.skips,
      active: state.active,
      winner: state.winner,
      last: state.last,
    });
    expect(game.viewFor(state, 0)).toEqual(view);
  });

  it('returns copies of the arrays, not the references held by the state', () => {
    const state = setupState(SEED, 2);
    const view = game.viewFor(state, 'spectator');
    expect(view.positions).not.toBe(state.positions);
    expect(view.stuck).not.toBe(state.stuck);
    expect(view.skips).not.toBe(state.skips);
    expect(view.positions).toEqual(state.positions);
    const moved = rollDie(state, 4);
    const movedView = game.viewFor(moved, 0);
    expect(movedView.last).not.toBe(moved.last);
    expect(movedView.last?.events).not.toBe(moved.last?.events);
    expect(movedView.last).toEqual(moved.last);
  });
});
