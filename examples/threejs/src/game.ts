import { defineGame, type Seat } from '@boardwarden/core';

/** One cell of the board: the seat that played it, or `null` while it is empty. */
export type Cell = Seat | null;

/** The nine cells, row by row. */
export type Board = readonly Cell[];

/** The state of a match. Nothing is hidden: every seat sees all of it. */
export interface State {
  /** The nine cells, row by row. */
  readonly board: Board;
  /** The seat whose turn it is. */
  readonly active: Seat;
  /** The seat that completed a line, or `null`. */
  readonly winner: Seat | null;
}

/** Mark a cell, from 0 (top left) to 8 (bottom right). */
export interface Action {
  /** The kind of action. */
  readonly type: 'place';
  /** The cell to mark. */
  readonly cell: number;
}

const LINES: readonly (readonly [number, number, number])[] = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

const isFull = (board: Board): boolean => board.every((cell) => cell !== null);

/** Tic-tac-toe for two seats: seat 0 plays first. */
export const game = defineGame<State, Action, State>({
  name: 'tic-tac-toe',
  version: '1.0.0',
  seats: { min: 2, max: 2 },
  setup: () => ({ board: Array.from({ length: 9 }, () => null), active: 0, winner: null }),
  awaiting: (state) =>
    state.winner === null && !isFull(state.board) ? [{ seat: state.active, kind: 'play' }] : [],
  legalActions: (state, seat) =>
    state.winner !== null || isFull(state.board) || seat !== state.active
      ? []
      : state.board.flatMap((cell, index) =>
          cell === null ? [{ type: 'place' as const, cell: index }] : [],
        ),
  apply: (state, seat, action) => {
    const board = state.board.map((cell, index) => (index === action.cell ? seat : cell));
    const won = LINES.some((line) => line.every((index) => board[index] === seat));
    return { board, active: 1 - seat, winner: won ? seat : null };
  },
  defaultAction: (state) => ({
    type: 'place',
    cell: Math.max(0, state.board.indexOf(null)),
  }),
  viewFor: (state) => state,
  result: (state) => {
    if (state.winner !== null) {
      return {
        status: 'over',
        ranking: [[state.winner], [1 - state.winner]],
        reason: 'line',
      };
    }
    return isFull(state.board)
      ? { status: 'over', ranking: [[0, 1]], reason: 'draw' }
      : { status: 'playing' };
  },
});
