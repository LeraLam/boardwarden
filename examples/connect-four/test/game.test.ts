import {
  canUndo,
  journalHeader,
  play,
  rebuild,
  startMatch,
  undo,
  type JournalEntry,
  type Match,
} from '@boardwarden/core';
import { assertGame } from '@boardwarden/core/testing';
import { describe, expect, it } from 'vitest';
import { COLUMNS, ROWS, game, type Action, type State } from '../src/game.js';

const SEED = '0123456789abcdef0123456789abcdef';
type M = Match<State, Action, undefined>;

const drop = (column: number): Action => ({ type: 'drop', column });
const fresh = (): M => startMatch(game, { seed: SEED, seats: 2, options: undefined });

/** Plays the columns in turn, seat 0 first. */
function playColumns(columns: readonly number[], from: M = fresh()): M {
  return columns.reduce((match, column, index) => play(game, match, index % 2, drop(column)), from);
}

/** A full grid without any four in a row: the columns are filled one after the other. */
const DRAW = [
  0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 4, 3, 3, 3, 3, 3, 3, 4, 4, 4, 4, 4, 5, 5, 5,
  5, 5, 5, 6, 6, 6, 6, 6, 6,
];

describe('setup', () => {
  it('starts with an empty 7 by 6 grid and seat 0 to play', () => {
    const { state } = fresh();
    expect(state.grid).toHaveLength(COLUMNS * ROWS);
    expect(state.grid.every((cell) => cell === null)).toBe(true);
    expect(state.active).toBe(0);
    expect(game.awaiting(state)).toEqual([{ seat: 0, kind: 'play' }]);
    expect(game.result(state)).toEqual({ status: 'playing' });
  });

  it('offers the seven columns to the active seat only', () => {
    const { state } = fresh();
    expect(game.legalActions(state, 0)).toEqual([0, 1, 2, 3, 4, 5, 6].map(drop));
    expect(game.legalActions(state, 1)).toEqual([]);
  });
});

describe('dropping a token', () => {
  it('falls to the lowest free row and hands the turn over', () => {
    const { state } = playColumns([3, 3]);
    expect(state.grid[(ROWS - 1) * COLUMNS + 3]).toBe(0);
    expect(state.grid[(ROWS - 2) * COLUMNS + 3]).toBe(1);
    expect(state.active).toBe(0);
  });

  it('refuses a full column', () => {
    const match = playColumns([0, 0, 0, 0, 0, 0]);
    expect(game.legalActions(match.state, 0)).toEqual([1, 2, 3, 4, 5, 6].map(drop));
    expect(() => play(game, match, 0, drop(0))).toThrow(/cannot play this action/);
  });

  it('refuses a column outside the grid', () => {
    expect(() => play(game, fresh(), 0, drop(7))).toThrow(/cannot play this action/);
  });

  it('plays the lowest free column when a seat times out', () => {
    expect(game.defaultAction(fresh().state, 0)).toEqual(drop(0));
    const full = playColumns([0, 0, 0, 0, 0, 0]);
    expect(game.defaultAction(full.state, 0)).toEqual(drop(1));
  });
});

/**
 * A state written as `ROWS` strings of `COLUMNS` characters, top row first: `X` is seat 0, `O` is
 * seat 1 and `.` an empty cell. Handy to set up an edge case; the grid need not be reachable.
 */
function stateFrom(rows: readonly string[], active: 0 | 1 = 0): State {
  expect(rows).toHaveLength(ROWS);
  const grid = rows.flatMap((row) => {
    expect(row).toHaveLength(COLUMNS);
    return row.split('').map((char) => (char === 'X' ? 0 : char === 'O' ? 1 : null));
  });
  return { grid, active, winner: null };
}

/** Plays a drop for `seat` on a hand-written state and returns the result of the game. */
const resultAfter = (state: State, seat: 0 | 1, column: number): ReturnType<typeof game.result> =>
  game.result(game.apply(state, seat, drop(column)));

const WON = { status: 'over', ranking: [[0], [1]], reason: 'four' };

describe('four in a row', () => {
  it('wins horizontally', () => {
    const match = playColumns([0, 0, 1, 1, 2, 2, 3]);
    expect(game.result(match.state)).toEqual({
      status: 'over',
      ranking: [[0], [1]],
      reason: 'four',
    });
    expect(game.awaiting(match.state)).toEqual([]);
  });

  it('wins vertically', () => {
    const match = playColumns([0, 1, 0, 1, 0, 1, 0]);
    expect(game.result(match.state)).toMatchObject({ status: 'over', ranking: [[0], [1]] });
  });

  it('wins on the rising diagonal', () => {
    const match = playColumns([0, 1, 1, 2, 3, 2, 2, 3, 6, 3, 6, 5, 3]);
    expect(game.result(match.state)).toMatchObject({ status: 'over', ranking: [[0], [1]] });
  });

  it('wins on the falling diagonal', () => {
    const match = playColumns([6, 5, 5, 4, 3, 4, 4, 3, 0, 3, 0, 1, 3]);
    expect(game.result(match.state)).toMatchObject({ status: 'over', ranking: [[0], [1]] });
  });

  it('wins horizontally against the right edge (columns 3 to 6)', () => {
    const match = playColumns([3, 3, 4, 4, 5, 5, 6]);
    expect(game.result(match.state)).toEqual(WON);
  });

  it('wins on a diagonal that reaches the top row', () => {
    // Rising: (3,0) (2,1) (1,2) then the drop in column 3 lands on the top row.
    const rising = stateFrom(['.......', '..XO...', '.XOO...', 'XOOO...', 'XOXO...', 'OXOX...']);
    expect(resultAfter(rising, 0, 3)).toEqual(WON);
    // Falling: (3,6) (2,5) (1,4) then the drop in column 3.
    const falling = stateFrom(['.......', '...OX..', '...OOX.', '...OOOX', '...OXOX', '...XOXO']);
    expect(resultAfter(falling, 0, 3)).toEqual(WON);
  });

  it('wins on the last move when the grid becomes full (a win, not a draw)', () => {
    // Only the top-left cell is empty; dropping there completes the top row (0,0)-(0,3).
    const state = stateFrom(['.XXXOOO', 'OOOXXXO', 'XXXOOOX', 'OOOXXXO', 'XXXOOOX', 'OOOXXXO']);
    expect(state.grid.filter((cell) => cell === null)).toHaveLength(1);
    const after = game.apply(state, 0, drop(0));
    expect(after.grid.every((cell) => cell !== null)).toBe(true);
    expect(game.result(after)).toEqual(WON);
    expect(game.awaiting(after)).toEqual([]);
  });

  it('does not wrap around the edge: three at the end of a row and one at the start of the next', () => {
    // Cells (4,4) (4,5) (4,6) are seat 0's; the cell (5,0) follows (4,6) in the grid array.
    const toTheRight = stateFrom([
      '.......',
      '.......',
      '.......',
      '.......',
      '....XXX',
      '....OOO',
    ]);
    expect(resultAfter(toTheRight, 0, 0)).toEqual({ status: 'playing' });
    // And the other way round: (5,0) (5,1) (5,2) then the drop at (4,6), which precedes (5,0).
    const toTheLeft = stateFrom(['.......', '.......', '.......', '.......', '.......', 'XXX...O']);
    expect(resultAfter(toTheLeft, 0, 6)).toEqual({ status: 'playing' });
  });

  it('lets seat 1 win too', () => {
    const match = playColumns([0, 1, 0, 1, 0, 1, 6, 1]);
    expect(game.result(match.state)).toMatchObject({ status: 'over', ranking: [[1], [0]] });
  });

  it('does not count three in a row', () => {
    const match = playColumns([0, 0, 1, 1, 2, 2]);
    expect(game.result(match.state)).toEqual({ status: 'playing' });
  });

  it('refuses any action once the game is over', () => {
    const match = playColumns([0, 0, 1, 1, 2, 2, 3]);
    expect(game.legalActions(match.state, 1)).toEqual([]);
    expect(() => play(game, match, 1, drop(4))).toThrow(/is over/);
  });
});

describe('draw', () => {
  it('ends in a tie when the grid is full without four in a row', () => {
    const almost = playColumns(DRAW.slice(0, -1));
    expect(game.result(almost.state)).toEqual({ status: 'playing' });
    const match = playColumns(DRAW);
    expect(game.result(match.state)).toEqual({ status: 'over', ranking: [[0, 1]], reason: 'draw' });
    expect(game.awaiting(match.state)).toEqual([]);
    expect(game.legalActions(match.state, 0)).toEqual([]);
  });
});

describe('view', () => {
  it('shows everything to everyone', () => {
    const { state } = playColumns([2]);
    expect(game.viewFor(state, 0)).toEqual(state);
    expect(game.viewFor(state, 1)).toEqual(state);
    expect(game.viewFor(state, 'spectator')).toEqual(state);
  });
});

describe('undo', () => {
  // The referee keeps an action provisional only while its author is the sole awaited seat.
  // A drop hands the turn over, so it is a point of no return: the game declares nothing
  // undoable and nothing can be undone.
  it('is never offered, because a drop passes the turn', () => {
    expect('isUndoable' in game).toBe(false);
    const match = playColumns([3]);
    expect(match.provisional).toEqual([]);
    expect(canUndo(match, 0)).toBe(false);
    expect(() => undo(game, match, 0)).toThrow(/nothing to undo/);
  });
});

describe('journal', () => {
  it('rebuilds the same match from its journal', () => {
    const columns = [3, 3, 4, 4, 2, 5];
    const entries: JournalEntry<Action>[] = columns.map((column, index) => ({
      t: 'action',
      seat: index % 2,
      action: drop(column),
      version: index + 1,
    }));
    const header = journalHeader(
      game,
      { seed: SEED, seats: 2, options: undefined },
      '2026-12-16T10:00:00.000Z',
    );
    const rebuilt = rebuild(game, header, SEED, entries);
    expect(rebuilt.state).toEqual(playColumns(columns).state);
    expect(rebuilt.version).toBe(columns.length);
  });
});

describe('verification kit', () => {
  it('keeps the contract of a game', () => {
    assertGame(game, { runs: 50 });
  });
});
