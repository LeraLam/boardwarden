# Boardwarden

Boardwarden is a foundation for turn-based board games and party games online. Write the rules of a game once, as pure functions, and get a server that hosts its rooms and matches, keeps each player's hidden information to that player, and records every match so that it can be replayed.

Documentation, with the API reference of every package: [boardwarden.leralam.ch](https://boardwarden.leralam.ch).

> **0.x: unstable.** Until 1.0, any minor version (0.1 → 0.2) may break the API; a patch version (0.1.0 → 0.1.1) never does. Read [CHANGELOG.md](CHANGELOG.md) before upgrading.

| Package                                                      | What it is                                                                                   |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| [`@boardwarden/core`](packages/core/README.md)               | The pure core: the game contract, seeded randomness, the referee, the journal, the test kit. |
| [`@boardwarden/server`](packages/server/README.md)           | The server runtime: rooms, seats, the protocol and its WebSocket transport.                  |
| [`@boardwarden/store-jsonl`](packages/store-jsonl/README.md) | Storage of rooms and match journals as JSON Lines files.                                     |
| [`@boardwarden/client`](packages/client/README.md)           | The client for a web page or a Node script: create a room, join it, receive typed messages.  |
| [`@boardwarden/three`](packages/three/README.md)             | three.js building blocks for a board: a grid of cells, pieces and click picking.             |
| [`@boardwarden/replay`](packages/replay/README.md)           | The `boardwarden-replay` command: replays a stored match, compares two versions of a game.   |

## Install

```sh
npm install @boardwarden/core @boardwarden/server @boardwarden/client
```

Requires Node.js 22.12 or later. ESM only.

## Example

A whole match on a local server: two players take turns adding 1 or 2 to a total, and whoever reaches 10 wins.

```ts
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { connect, createRoom } from '@boardwarden/client';
import { defineGame } from '@boardwarden/core';
import { createRuntime, memoryStorage } from '@boardwarden/server';
import { attachWebSocket, createRoomHandler } from '@boardwarden/server/ws';

// 1. The rules, as pure functions: each seat in turn adds 1 or 2 to a total; whoever reaches 10 wins.
interface State {
  readonly total: number;
  readonly active: number;
  readonly winner: number | null;
}
interface Action {
  readonly type: 'add';
  readonly n: 1 | 2;
}

const game = defineGame<State, Action, State>({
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
      : { status: 'over', ranking: [[state.winner], [1 - state.winner]], reason: 'target' },
});

// 2. A server on a free local port: POST /rooms creates a room, /ws plays it.
const runtime = createRuntime({ game, storage: memoryStorage() });
await runtime.start();
const roomHandler = createRoomHandler(runtime);
const server = createServer((req, res) => {
  if (req.url === '/rooms') void roomHandler(req, res);
  else res.writeHead(404).end();
});
const transport = attachWebSocket(server, runtime);
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const { port } = server.address() as AddressInfo;

// 3. Two players: the host creates the room, a guest joins, each plays its first legal action.
//    The example waits until both have seen the end of the match.
const { roomId, token } = await createRoom(`http://127.0.0.1:${String(port)}`);
const url = `ws://127.0.0.1:${String(port)}/ws`;
const host = await connect<State, Action>({ url, room: roomId, token });
const guest = await connect<State, Action>({ url, room: roomId });
const finished = (player: typeof host) =>
  new Promise((resolve, reject) => {
    player.on('state', ({ legal, result }) => {
      const [action] = legal;
      if (result.status === 'over') resolve(result);
      else if (action !== undefined) player.play(action).catch(reject);
    });
  });
const ended = Promise.all([finished(host), finished(guest)]);
await host.start();
const [result] = await ended;
console.log(result); // { status: 'over', ranking: [ [ 1 ], [ 0 ] ], reason: 'target' }

// 4. Stop everything, in this order.
host.close();
guest.close();
await runtime.close();
await transport.close();
server.close();
```

Save it as `example.mts` next to the installed packages and run `node example.mts`: Node.js 22.18 or later runs it as is.

`memoryStorage()` keeps everything in memory; `@boardwarden/store-jsonl` keeps rooms and matches on disk. A real server runs on its own, and its players connect from a web page: see [`@boardwarden/server`](packages/server/README.md) and [`@boardwarden/client`](packages/client/README.md).

## Development

Every command runs in a `node:26` container, from the repository root:

```sh
docker run --rm -v "${PWD}:/app" -v /app/node_modules -w /app node:26 sh -c "npm ci && npm run check && npm run pack:check"
```

`npm run check` type-checks, lints, checks the formatting, runs the tests with coverage, checks the API documentation and builds; `npm run pack:check` lists what each package would publish.

## Site

The documentation site is in `site/` (Astro, static). Its API reference is generated from the TSDoc of the packages at build time.

```sh
npm run site:check          # build and tests of the site (in the node:26 container, like the rest)
docker build -f site/Dockerfile -t boardwarden-site .
docker run --rm -p 8080:8080 boardwarden-site   # http://localhost:8080
```

The content security policy is strict: no inline script or style, no external origin. `site/test/csp.test.ts` checks the built pages against it.

## Licence

[MIT](./LICENSE)
