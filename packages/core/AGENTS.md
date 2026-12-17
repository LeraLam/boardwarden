# @boardwarden/core

This file is for coding agents that write a game with @boardwarden/core in their own project. It is not about changing Boardwarden itself.

## Install

```sh
npm install @boardwarden/core
```

ESM only. Requires Node.js 22.12 or later. Tests run with vitest: add it to the `devDependencies` of your project.

## The contract

A game is a plain object of pure functions over a JSON state. Build it with `defineGame`, which validates the definition and returns it frozen. A game never does I/O, and its functions never use `this`.

- `name`: the unique, non-empty identifier of the game.
- `version`: the non-empty version of the rules. A match in progress is replayed with the version that started it, so change it whenever the rules change.
- `seats`: `{ min, max }`, integers with `1 <= min <= max`.

Seven functions are required:

- `setup(ctx)`: builds the initial state from `ctx.seed`, `ctx.seats` and `ctx.options`.
- `awaiting(state)`: the seats the game waits for, each as `{ seat, kind }`. Empty when the game is over.
- `legalActions(state, seat)`: every action `seat` may play now. It is exhaustive: an action absent from the list is refused. Empty when `seat` is not awaited.
- `apply(state, seat, action)`: plays a legal action and returns the new state. It never modifies `state`.
- `defaultAction(state, seat)`: the action played for an absent or timed-out seat. Always legal, and applying it again and again must eventually end the game.
- `viewFor(state, viewer)`: what `viewer` (a seat, or `'spectator'`) may see, and nothing more.
- `result(state)`: `{ status: 'playing' }`, or `{ status: 'over', ranking, reason }` where `ranking` lists groups of seats from best to worst.

Four are optional:

- `parseOptions(raw, seats)`: validates the raw options of a match, or throws `BoardwardenError` with the code `invalid_options`.
- `isUndoable(before, seat, action, after)`: tells whether the author may undo the action. Without it, nothing is undoable. Returning `true` is necessary, not sufficient: the referee keeps an action undoable only if the game is not over after it and its author is then the only awaited seat. An action that passes the turn is therefore never undoable.
- `scramble(state, viewer, seed)`: see "Hidden information".
- `rngOf(state)`: returns the generators kept in the state, for the kit's `generator` check. It draws nothing.

## Determinism

The same inputs must always give the same output: a match is replayed from its journal.

- The state is pure JSON: objects, arrays, strings, finite numbers, booleans and `null`. No `Map`, `Set`, `Date`, class instance or function.
- Randomness comes only from the core generator. Seed it with `seedRng(ctx.seed)` in `setup`, then draw with `nextInt` and `shuffle`. They are pure: each returns the value and the next generator state, so keep that state. Use `deriveSeed` for independent streams.
- The generator state (`RngState`) is part of the game state. Store it there, and replace it in the state `apply` returns.
- Never use `Math.random`. Never read a clock: no `Date.now`, no `new Date()`, no `performance.now`.

## A complete game

A race: each seat in turn rolls a die and moves that many squares. It keeps its generator in the state, never shows it in a view, and declares `scramble` and `rngOf`. Boardwarden runs this very block as a test, so it works as written.

```ts
import { defineGame, deriveSeed, nextInt, seedRng } from '@boardwarden/core';
import type { RngState } from '@boardwarden/core';
import { assertGame, checkGame } from '@boardwarden/core/testing';
import { expect, it } from 'vitest';

// Each seat in turn rolls a die and moves that many squares; the first to reach square 20 wins.
interface State {
  /** The generator: pure JSON, kept in the state, never shown in a view. */
  readonly rng: RngState;
  readonly squares: readonly number[];
  readonly active: number;
  readonly lastRoll: number | null;
  readonly winner: number | null;
}
interface Action {
  readonly type: 'roll';
}
type View = Omit<State, 'rng'>;

const GOAL = 20;

const game = defineGame<State, Action, View>({
  name: 'dice-race',
  version: '1.0.0',
  seats: { min: 2, max: 4 },
  setup: (ctx) => ({
    rng: seedRng(ctx.seed),
    squares: Array.from({ length: ctx.seats }, () => 0),
    active: 0,
    lastRoll: null,
    winner: null,
  }),
  awaiting: (state) => (state.winner === null ? [{ seat: state.active, kind: 'roll' }] : []),
  legalActions: (state, seat) =>
    state.winner === null && seat === state.active ? [{ type: 'roll' }] : [],
  apply: (state, seat) => {
    const [draw, rng] = nextInt(state.rng, 6); // 0 to 5
    const roll = draw + 1;
    const squares = state.squares.map((square, i) => (i === seat ? square + roll : square));
    return {
      rng,
      squares,
      active: (seat + 1) % squares.length,
      lastRoll: roll,
      winner: (squares[seat] ?? 0) >= GOAL ? seat : null,
    };
  },
  defaultAction: () => ({ type: 'roll' }),
  // Everything but the generator: whoever knew it could predict every roll.
  viewFor: (state) => ({
    squares: state.squares,
    active: state.active,
    lastRoll: state.lastRoll,
    winner: state.winner,
  }),
  result: (state) =>
    state.winner === null
      ? { status: 'playing' }
      : {
          status: 'over',
          ranking: [
            [state.winner],
            state.squares.flatMap((_, seat) => (seat === state.winner ? [] : [seat])),
          ],
          reason: 'goal',
        },
  // The only hidden information is the future rolls: replace the generator.
  scramble: (state, _viewer, seed) => ({ ...state, rng: seedRng(deriveSeed(seed, 'rng')) }),
  // Draws nothing: returns the generators kept in the state, for the kit's `generator` check.
  rngOf: (state) => [state.rng],
});

it('keeps the game contract', () => {
  assertGame(game);
});

it('lets the kit check its generator', () => {
  expect(checkGame(game).skipped).not.toContain('generator');
});

it('keeps its generator in the state, and draws from it', () => {
  const state = game.setup({
    seed: '00112233445566778899aabbccddeeff',
    seats: 2,
    options: undefined,
  });
  expect(game.rngOf?.(state)).toEqual([state.rng]);
  expect(game.apply(state, 0, { type: 'roll' }).rng).not.toEqual(state.rng);
});
```

Run the tests of the project:

```sh
npx vitest run
```

## Hidden information

- `viewFor` is the only source of what reaches a client. Put no opponent's hand, no order of the draw pile and no generator state in a view.
- A game with hidden information provides `scramble(state, viewer, seed)`. It returns a state where everything `viewer` cannot see is drawn at random, and where the generator is replaced, so that future draws are hidden too. Public parts stay as they are. Draw the randomisation from the `seed` it receives, not from the game's own generator.
- Never declare undoable, with `isUndoable`, a move that draws at random or reveals hidden information to its author.

## What the kit skips

`checkGame` plays random games against your definition and reports every violation. `assertGame` runs it and throws when a check fails.

- Without `scramble`, `checkGame` skips `non_interference` and `undo_reveals_nothing`. It then never calls `viewFor`, so your views are not checked.
- Without `rngOf`, it skips `generator`.

The `skipped` field of the report lists the skipped checks, and `assertGame` does not fail because of them. Check `skipped` yourself, as the test above does.

## Reference playthroughs

`recordPlaythrough` (from `@boardwarden/core/testing`) records a whole match: the view of each seat, `awaiting`, the result and the seed, in clear. `assertPlaythrough` checks that the game replays it identically. Record the playthrough once, keep it as JSON with your tests, and replay it after every change of the rules. Delete the file to record it again only when the change of behaviour is intended. Commit the file: when it is missing, the test records it again and compares nothing.

Never record the seed of a real match. The seed is stored in clear with the views of every seat, so the playthrough would reveal every hidden card of that match. Use a seed made for the test, 32 hexadecimal characters.

```ts
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { assertPlaythrough, recordPlaythrough } from '@boardwarden/core/testing';
import { it } from 'vitest';
import { game } from './game.js';

// `game` is your game definition. A seed made for this test: 32 hexadecimal characters.
const SEED = '00112233445566778899aabbccddeeff';
const FILE = new URL('./game.playthrough.json', import.meta.url);

// Recorded once, then committed with the tests. Delete it to record again, only when the new
// behaviour is intended.
if (!existsSync(FILE)) {
  writeFileSync(FILE, JSON.stringify(recordPlaythrough(game, { seed: SEED, seats: 2 })));
}

it('replays the reference playthrough identically', () => {
  assertPlaythrough(game, JSON.parse(readFileSync(FILE, 'utf8')));
});
```
