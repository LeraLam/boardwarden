import { defineGame, type Seat } from '@boardwarden/core';

/** Number of columns of the grid. */
export const COLUMNS = 7;

/** Number of rows of the grid. */
export const ROWS = 6;

/** Number of aligned tokens that wins. */
const TO_WIN = 4;

/** One cell of the grid: the seat whose token is there, or `null` while it is empty. */
export type Cell = Seat | null;

/** The grid, row by row from the top: cell `row * COLUMNS + column`. */
export type Grid = readonly Cell[];

/** The state of a match. Nothing is hidden: every seat sees all of it. */
export interface State {
  /** The 42 cells, row by row from the top row (row 0) to the bottom row (row 5). */
  readonly grid: Grid;
  /** The seat whose turn it is. */
  readonly active: Seat;
  /** The seat that aligned four tokens, or `null`. */
  readonly winner: Seat | null;
}

/** Drop a token in a column; it falls to the lowest free row. */
export interface Action {
  /** The kind of action. */
  readonly type: 'drop';
  /** The column, from 0 (left) to 6 (right). */
  readonly column: number;
}

/** Row, column steps of the four alignment directions: horizontal, vertical and both diagonals. */
const DIRECTIONS: readonly (readonly [number, number])[] = [
  [0, 1],
  [1, 0],
  [1, 1],
  [1, -1],
];

const cellAt = (grid: Grid, row: number, column: number): Cell | undefined =>
  row < 0 || row >= ROWS || column < 0 || column >= COLUMNS
    ? undefined
    : grid[row * COLUMNS + column];

/** The lowest empty row of a column, or `-1` when the column is full. */
const freeRow = (grid: Grid, column: number): number => {
  for (let row = ROWS - 1; row >= 0; row--) {
    if (grid[row * COLUMNS + column] === null) return row;
  }
  return -1;
};

const isFull = (grid: Grid): boolean => grid.every((cell) => cell !== null);

/** Whether the token of `seat` just placed at (`row`, `column`) completes four in a row. */
function completesFour(grid: Grid, row: number, column: number, seat: Seat): boolean {
  return DIRECTIONS.some(([stepRow, stepColumn]) => {
    let count = 1;
    for (const sign of [1, -1]) {
      let r = row + stepRow * sign;
      let c = column + stepColumn * sign;
      while (cellAt(grid, r, c) === seat) {
        count++;
        r += stepRow * sign;
        c += stepColumn * sign;
      }
    }
    return count >= TO_WIN;
  });
}

const isOver = (state: State): boolean => state.winner !== null || isFull(state.grid);

/** Connect Four for two seats: seat 0 plays first. */
export const game = defineGame<State, Action, State>({
  name: 'connect-four',
  version: '1.0.0',
  seats: { min: 2, max: 2 },
  setup: () => ({
    grid: Array.from({ length: COLUMNS * ROWS }, () => null),
    active: 0,
    winner: null,
  }),
  awaiting: (state) => (isOver(state) ? [] : [{ seat: state.active, kind: 'play' }]),
  legalActions: (state, seat) => {
    if (isOver(state) || seat !== state.active) return [];
    return Array.from({ length: COLUMNS }, (_, column) => column)
      .filter((column) => freeRow(state.grid, column) >= 0)
      .map((column) => ({ type: 'drop' as const, column }));
  },
  apply: (state, seat, action) => {
    const row = freeRow(state.grid, action.column);
    const grid = state.grid.map((cell, index) =>
      index === row * COLUMNS + action.column ? seat : cell,
    );
    return {
      grid,
      active: 1 - seat,
      winner: completesFour(grid, row, action.column, seat) ? seat : null,
    };
  },
  defaultAction: (state) => ({
    type: 'drop',
    column: Math.max(
      0,
      Array.from({ length: COLUMNS }, (_, column) => column).findIndex(
        (column) => freeRow(state.grid, column) >= 0,
      ),
    ),
  }),
  viewFor: (state) => state,
  result: (state) => {
    if (state.winner !== null) {
      return { status: 'over', ranking: [[state.winner], [1 - state.winner]], reason: 'four' };
    }
    return isFull(state.grid)
      ? { status: 'over', ranking: [[0, 1]], reason: 'draw' }
      : { status: 'playing' };
  },
});
