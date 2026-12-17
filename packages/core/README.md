# @boardwarden/core

The pure core of Boardwarden, for turn-based board games and party games online. No dependencies, no I/O, no clock, no `Math.random`.

Documentation: [boardwarden.leralam.ch](https://boardwarden.leralam.ch). The API reference of this package: [boardwarden.leralam.ch/reference/core](https://boardwarden.leralam.ch/reference/core).

**0.x: unstable.** Until 1.0, any minor version may break the API.

- **Game contract**: describe a game as pure functions with `defineGame`.
- **Seeded RNG**: reproducible shuffles and draws (`seedRng`, `nextInt`, `shuffle`, `deriveSeed`).
- **Referee**: `startMatch`, `play`, `undo` and `viewOf`, with undo of moves that reveal nothing and per-seat views.
- **Replayable journal**: `journalHeader` and `rebuild` replay a match from its recorded entries.
- **Verification kit**: `checkGame` and `assertGame` (from `@boardwarden/core/testing`) play random games against your definition and report every contract violation. A game that draws at random declares its generators with `rngOf`, and the `generator` check verifies them.
- **Random bot**: `randomAction` picks a legal action for a seat from a seeded generator, so a bot's games are reproducible.
- **Reference playthroughs**: `recordPlaythrough`, `checkPlaythrough` and `assertPlaythrough` (from `@boardwarden/core/testing`) record a game and check that it replays identically, views included. A playthrough stores its seed: never record one with the seed of a real match.

## Install

```sh
npm install @boardwarden/core
```

Requires Node.js 22.12 or later. ESM only.

The other `@boardwarden/*` packages refer to this one by a `^` range of its version (`^0.1.0` at 0.1.0, which accepts 0.1.x patch versions only). Keep every `@boardwarden/*` package of a project at the same version. Upgrade them together, with `npm update` or with one `npm install` that names every `@boardwarden/*` package of the project.

## Example

A two-player game where each seat adds 1 or 2 to a shared total; whoever reaches 10 wins. The game is checked in a single test.

```ts
import { defineGame } from '@boardwarden/core';
import { assertGame } from '@boardwarden/core/testing';
import { it } from 'vitest';

interface State {
  readonly total: number;
  readonly active: number;
  readonly winner: number | null;
}
type Action = { readonly type: 'add'; readonly n: 1 | 2 };

const race = defineGame<State, Action, State>({
  name: 'race-to-ten',
  version: '1.0.0',
  seats: { min: 2, max: 2 },
  setup: () => ({ total: 0, active: 0, winner: null }),
  awaiting: (state) => (state.winner === null ? [{ seat: state.active, kind: 'play' }] : []),
  legalActions: (state, seat) =>
    state.winner === null && seat === state.active
      ? [
          { type: 'add', n: 1 },
          { type: 'add', n: 2 },
        ]
      : [],
  apply: (state, seat, action) => {
    const total = state.total + action.n;
    return { total, active: (seat + 1) % 2, winner: total >= 10 ? seat : null };
  },
  defaultAction: () => ({ type: 'add', n: 1 }),
  viewFor: (state) => state,
  result: (state) =>
    state.winner === null
      ? { status: 'playing' }
      : {
          status: 'over',
          ranking: [[state.winner], [1 - state.winner]],
          reason: 'target',
        },
});

it('keeps the game contract', () => {
  assertGame(race);
});
```

This game never draws at random, so it declares no generator. A game that does should return its generators from the `rngOf` method, so that the kit can check them.

Coding agents: this package ships `node_modules/@boardwarden/core/AGENTS.md`, how to write a game that keeps the contract, and `node_modules/@boardwarden/core/llms.txt`, the links to this documentation.

## Licence

[MIT](./LICENSE)
