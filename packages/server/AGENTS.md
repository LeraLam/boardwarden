# @boardwarden/server

This file is for coding agents that serve and test a game with @boardwarden/server in their own project. It is not about changing Boardwarden itself. Write and check the game itself first, with `node_modules/@boardwarden/core/AGENTS.md`.

## Install

```sh
npm install @boardwarden/server @boardwarden/core @boardwarden/store-jsonl
```

ESM only. Requires Node.js 22.12 or later.

## Serve a game

`createRuntime({ game, storage })` builds the runtime that plays the game in every room. Call `await runtime.start()` once, before `listen`: it takes back the rooms and the unfinished matches of the previous run.

The WebSocket endpoint and the room creation handler come from `@boardwarden/server/ws`: `attachWebSocket(server, runtime)` and `createRoomHandler(runtime)`. The root `@boardwarden/server` does not export them, because only the `/ws` entry loads `ws`.

Two storages:

- `memoryStorage()` from `@boardwarden/server`, for tests: nothing survives a restart.
- `jsonlStorage({ dir })` from `@boardwarden/store-jsonl`: rooms and match journals as files under `dir`.

```ts
import { createServer } from 'node:http';
import { createRuntime } from '@boardwarden/server';
import { attachWebSocket, createRoomHandler } from '@boardwarden/server/ws';
import { jsonlStorage } from '@boardwarden/store-jsonl';
import { game } from './game.js';

// `game` is your game definition. Rooms and match journals are kept as files under DATA_DIR.
const storage = jsonlStorage({ dir: process.env.DATA_DIR ?? 'data' });
const runtime = createRuntime({ game, storage });
// Takes back the rooms and the unfinished matches of the previous run.
await runtime.start();

const createRoom = createRoomHandler(runtime);
export const server = createServer((req, res) => {
  if (req.url === '/rooms') void createRoom(req, res);
  else res.writeHead(404).end();
});
const transport = attachWebSocket(server, runtime);
// Loopback by default: set HOST to the interface the reverse proxy reaches (0.0.0.0 in a container).
server.listen(Number(process.env.PORT ?? 8080), process.env.HOST ?? '127.0.0.1');

// A redeploy sends SIGTERM: stop the runtime, then the transport, then the HTTP server.
process.once('SIGTERM', () => {
  void runtime
    .close()
    .then(() => transport.close())
    .then(() => {
      server.close();
    });
});
```

A client creates a room with `POST /rooms` and a JSON object as its body: `{}`, or `{ "options": ... }` with the options of the match. Any other body, an empty one included, gets 400. The answer is `201 { roomId, token }`; the client then connects to `/ws` and sends `hello`.

## Stop in order

Stop in this order, as the block above does: `runtime.close()` first, then `close()` of the transport (what `attachWebSocket` returns), then the HTTP server. `runtime.close()` waits for the moves being written, then closes every connection with 1001. The transport's `close()` does not close the runtime.

## Change the rules: versions

Changing the rules of a game means changing its `version`. Pass the previous definitions, each keeping its own `version`, in the `previousVersions` list of `createRuntime`, next to `game` and `storage`. A match is replayed with the version that started it. Without them, the matches they started are stopped at the next restart (`game_version_unavailable`).

## Test a game on the engine

`@boardwarden/server/testing` plays matches of your game on the runtime, without network or real time.

- `simulateMatch(game, options)` plays a whole match with simulated clients. It fails on any `error` a client receives, any error logged, a deadlock or a stopped match. Options: `seats`, `seed`, `botSeed`, `options`, `room`, `limits`, `storage`, `disconnect`, `maxSteps`.
- `assertNoMessageLeaks(game, options)` checks every message sent during such a match. `checkMessageLeaks` returns a report instead of throwing.
- `fakeClock`, `fakeConnection` and `connectFake` drive a runtime by hand.

Use a seed made for the test, 32 hexadecimal characters, never the seed of a real match.

```ts
import { assertNoMessageLeaks, simulateMatch } from '@boardwarden/server/testing';
import { expect, it } from 'vitest';
import { game } from './game.js';

const SEED = '00112233445566778899aabbccddeeff';

it('plays a whole match', async () => {
  const report = await simulateMatch(game, { seats: 2, seed: SEED });
  expect(report.ending).toMatchObject({ status: 'over' });
});

it('sends no seat what it must not see', async () => {
  await assertNoMessageLeaks(game, { seats: 2, seed: SEED });
});
```

The message check controls the engine, not your `viewFor`: a view that shows a hidden card is not a leak of the engine. Keep the `checkGame` of `@boardwarden/core/testing` in your tests, as `node_modules/@boardwarden/core/AGENTS.md` shows.

## Drive a runtime by hand

To test a sequence of messages, give the runtime a `fakeClock` and a `memoryStorage`, connect with `connectFake`, and send each message as JSON text with `handler.message`. The fake connection records what it receives in `sent`. With `memoryStorage`, the queues of the rooms chain only promises that are already resolved, so waiting for one `setImmediate` is enough. With another storage, wait another way.

```ts
import { createRuntime, memoryStorage } from '@boardwarden/server';
import type { ClientMessage, ServerMessage } from '@boardwarden/server';
import { connectFake, fakeClock } from '@boardwarden/server/testing';
import { expect, it } from 'vitest';
import { game } from './game.js';

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const lastState = (sent: readonly ServerMessage[]) =>
  sent.findLast((message) => message.type === 'state');

it('starts a match and plays a first move', async () => {
  const clock = fakeClock();
  const runtime = createRuntime({ game, storage: memoryStorage(), clock });
  // Once, before any room or connection: it takes back what the storage holds.
  await runtime.start();
  const created = await runtime.createRoom({ address: '10.0.0.1' });
  if ('refused' in created) throw new Error(created.refused);
  const say = (client: ReturnType<typeof connectFake>, message: ClientMessage): void => {
    client.handler.message(JSON.stringify(message));
  };

  // `game` is your game definition: its first seat plays `{ type: 'add', n: 1 }` here.
  const host = connectFake(runtime);
  say(host, { type: 'hello', room: created.roomId, token: created.token });
  const guest = connectFake(runtime);
  say(guest, { type: 'hello', room: created.roomId });
  await settle();
  say(host, { type: 'start' });
  await settle();

  const first = lastState(host.connection.sent);
  expect(first?.awaiting).toEqual([{ seat: 0, kind: 'play' }]);
  say(host, { type: 'action', version: first?.version ?? 0, action: { type: 'add', n: 1 } });
  await settle();
  // The move is undoable, so it stays provisional: only its author sees it so far.
  expect(lastState(host.connection.sent)?.view).toMatchObject({ total: 1 });
  expect(lastState(guest.connection.sent)?.view).toMatchObject({ total: 0 });
  await runtime.close();
});
```

## Traps

- `trustProxy: true`, for both `attachWebSocket` and `createRoomHandler`, only behind a reverse proxy that sets `X-Forwarded-For` and `X-Forwarded-Proto`. Otherwise a client could forge its address and dodge the caps per address.
- The package never listens: your HTTP server does. The block above listens on 127.0.0.1 unless `HOST` is set, but `server.listen(port)` without a host listens on every interface. Set the host to the interface the proxy reaches, `0.0.0.0` in a container, and keep that port out of reach of clients, or a client could forge `X-Forwarded-For` and dodge the caps per address.
- One runtime per storage at a time: start the next one only after the previous one has stopped.
- A limit or an option out of its range (`NaN` from an unset variable, say) makes `createRuntime`, `attachWebSocket` or `createRoomHandler` throw a `RangeError` that names it.
