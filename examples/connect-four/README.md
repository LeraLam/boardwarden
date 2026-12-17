# Boardwarden Connect Four example

Connect Four for two seats, written as a [Boardwarden](../../README.md) game. It is a small, complete example of the `GameDefinition` contract on a game with full information and no randomness.

This package is private and is never published. It has no server and no interface: only the rules and their tests.

## Rules

- A grid of 7 columns by 6 rows, two seats; seat 0 plays first.
- A move is `{ type: 'drop', column }` (column 0 to 6): the token falls to the lowest free row of that column.
- Four tokens of the same seat in a row, a column or a diagonal win the game.
- A full grid without a winner is a draw.
- `legalActions` lists the columns that are not full, for the seat to play only.
- Nothing is undoable: a drop passes the turn, and the referee only keeps an action provisional while its author is the only seat still awaited.

## What is where

- `src/game.ts`: the game (`game`), its state and action types.
- `test/game.test.ts`: the rules, the match flow (`play`, `undo`, `rebuild` of a journal) and the verification kit of `@boardwarden/core/testing`.

## Run the tests

From the repository root, with dependencies installed:

```sh
npx vitest run examples/connect-four
```
