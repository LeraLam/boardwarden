# Boardwarden goose example

The Game of the Goose written as a Boardwarden game, with tests and no server or interface. It shows a small game with one random draw per turn and no hidden information.

This package is private and is never published.

## Rules

- 63 squares, 2 to 4 seats, one six-sided die rolled with the core generator. The only action is `{ type: 'roll' }`.
- Geese (9, 14, 18, 23, 27, 32, 36, 41, 45, 50, 54, 59): play the same move again.
- Bridge: square 6 leads to 12. Inn (19): skip the next turn. Maze: 42 goes back to 30. Death: 58 goes back to the start.
- Well (31) and prison (52): the seat is held until another seat lands on the same square, which takes its place. A seat that would be the last free one is never held, so the game cannot deadlock.
- Exact finish: a roll that overshoots 63 bounces back by the surplus. The first seat on 63 wins; the others are ranked by square, ties sharing a rank.
- Square 6 is both the bridge and, in the usual list of geese, a goose: the bridge wins.
- The view is the whole state except the generator: nothing is hidden.

## Run the tests

From the repository root:

```sh
npx vitest run examples/goose
```

## What is where

- `src/game.ts`: the state, `rollDie` (one turn with a given die, pure) and the `game` definition.
- `test/rules.test.ts`: each special square and the end of the board.
- `test/match.test.ts`: the contract kit, determinism, journal rebuild, random bot.
