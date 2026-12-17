# @boardwarden/server

The server runtime of Boardwarden, for turn-based board games and party games online: rooms, seats, match journals, the wire protocol and its WebSocket transport. The game itself is a `@boardwarden/core` definition; the runtime plays it, keeps each seat's view to that seat, and stores every move.

Documentation: [boardwarden.leralam.ch](https://boardwarden.leralam.ch). The API reference of this package: [boardwarden.leralam.ch/reference/server](https://boardwarden.leralam.ch/reference/server).

**0.x: unstable.** Until 1.0, any minor version may break the API.

- **`@boardwarden/server`**: `createRuntime`, the protocol types and `ERROR_TEXT`, the `Storage` interface and `memoryStorage`.
- **`@boardwarden/server/ws`**: `attachWebSocket` (the WebSocket endpoint, with `ws`) and `createRoomHandler` (room creation over HTTP). The only entry that loads `ws`.
- **`@boardwarden/server/testing`**: `simulateMatch`, `checkMessageLeaks`, a fake clock and fake connections, to test a game on the runtime without network or real time.

For storage on disk, see `@boardwarden/store-jsonl`.

## Install

```sh
npm install @boardwarden/server @boardwarden/core @boardwarden/store-jsonl
```

`@boardwarden/core` is a peer dependency: your project and the server use one copy of it. npm 7 and later installs it automatically. Keep every `@boardwarden/*` package of a project at the same version: they refer to each other by a `^` range of their own version (`^0.1.0` at 0.1.0, which accepts 0.1.x patch versions only). Upgrade them together, with `npm update` or with one `npm install` that names every `@boardwarden/*` package of the project.

Requires Node.js 22.12 or later. ESM only.

## Example

A whole server: `game` is your game definition (`defineGame` of `@boardwarden/core`). A client creates a room with `POST /rooms`, which answers `201 { roomId, token }`, then connects to `/ws` and sends `hello`.

```ts
import { createServer } from 'node:http';
import { createRuntime } from '@boardwarden/server';
import { attachWebSocket, createRoomHandler } from '@boardwarden/server/ws';
import { jsonlStorage } from '@boardwarden/store-jsonl';
import { game } from './game.js';

// Rooms and match journals are kept as files under DATA_DIR.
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

// A redeploy sends SIGTERM: the moves being written are written, then every connection is
// closed with 1001, and the clients reconnect to the next version of the server.
process.once('SIGTERM', () => {
  void runtime
    .close()
    .then(() => transport.close())
    .then(() => {
      server.close();
    });
});
```

`createRuntime` also takes `room` (the `RoomConfig` of the game), `limits`, `previousVersions`, `clock` and `log` (see below). Put a reverse proxy that terminates TLS in front, and pass `trustProxy: true` to both `attachWebSocket` and `createRoomHandler` only when it sets `X-Forwarded-For` and `X-Forwarded-Proto`. The example listens on 127.0.0.1 unless `HOST` says otherwise: set `HOST` to the interface the proxy reaches, `0.0.0.0` in a container, and keep the port out of reach of clients, or one could forge `X-Forwarded-For` and dodge the caps per address. A limit or an option out of its range (`NaN` from an unset variable, say) makes `createRuntime`, `attachWebSocket` or `createRoomHandler` throw a `RangeError` naming it.

## Protocol

Every message is a JSON object with a `type`, one per WebSocket text message. A client message is checked against a closed list of fields (anything else is `bad_message`); actions and options are checked by the game.

### Client messages

| `type`    | Fields                                   | What it does                                                                                                                                                                                                                                                                                                       |
| --------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `hello`   | `room`, `token?`, `spectator?`, `since?` | The first message of a connection. With `token`, takes that seat back (an older connection on it is closed); with `spectator: true`, watches; with neither, takes the next free seat in the lobby. With `since`, the version of the last `state` received, the first page of history after it follows the `state`. |
| `action`  | `version`, `action`                      | Plays an action, chosen on the `state` of that `version`.                                                                                                                                                                                                                                                          |
| `undo`    | `version`                                | Undoes the seat's last action, while it is still undoable.                                                                                                                                                                                                                                                         |
| `options` | `options`                                | In the lobby: sets the options of the match (`optionsBy: 'host'`), or proposes them (`'proposal'`).                                                                                                                                                                                                                |
| `accept`  | `n`                                      | Accepts the proposal `n`; the match starts once every seat has accepted.                                                                                                                                                                                                                                           |
| `start`   | —                                        | The host starts the match (`optionsBy: 'host'`).                                                                                                                                                                                                                                                                   |
| `rematch` | —                                        | After the end, asks for a new match with the same seats; it starts once every seat has asked.                                                                                                                                                                                                                      |
| `leave`   | —                                        | Leaves the room for good; the connection stays open and may send `hello` again.                                                                                                                                                                                                                                    |
| `history` | `from`                                   | Asks for the page of the history after version `from`.                                                                                                                                                                                                                                                             |

### Server messages

| `type`    | Fields                                                      | When                                                                                                                                                                                               |
| --------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `welcome` | `protocol`, `seat`, `token?`                                | Answers `hello`: the seat given, or `'spectator'`. `token` comes only with a new seat: the client keeps it to come back.                                                                           |
| `room`    | `room`                                                      | To everyone in the room at each change of the room: phase, host, seats (connected, left), spectators, options and proposal, match number, rematch requests, how the last match ended.              |
| `state`   | `version`, `view`, `awaiting`, `legal`, `canUndo`, `result` | To each viewer for whom any of its fields changed (its view, `awaiting`, `legal`, `canUndo` or `result`): its own view (`viewFor` of the game), what the game waits for, the seat's legal actions. |
| `history` | `entries`, `next`                                           | A page of history: `{ version, view }` entries; `next` is the `from` of the next page, `null` on the last one.                                                                                     |
| `error`   | `code`, `message`                                           | A refusal; `message` is the fixed English sentence `ERROR_TEXT[code]`, never the text of an exception.                                                                                             |
| `diff`    | —                                                           | Reserved: never sent in protocol version 1.                                                                                                                                                        |

### Versions

Each viewer has its own versions. A `state` carries the version of the match when that viewer's view last changed: a viewer that sees nothing new is sent nothing, and the next version it is shown may jump. An `action` or `undo` must carry the version of the last `state` its seat was shown; otherwise it gets `stale_version`, followed by that `state` again. After a restart, every viewer keeps the version it was last shown.

### Provisional actions

An action the game marks undoable stays provisional until its author passes a point of no return. With the room setting `provisional: 'author-only'` (the default), only its author sees it: the other seats and the spectators receive no `state` until it becomes final, and the version they are shown does not move, not even for a seat that reconnects or a spectator who joins meanwhile.

### History

A seat or a spectator can ask for the history of the current or last match: the views it would have received had it stayed connected from the start, without repeats, each with the version of its `state`. A `hello` with `since` gets the first page after that version; a `history` message with `from` gets the page after `from`. A page holds at most `maxHistoryEntries` entries. A connection has one page pending at most: another `history` sent before the answer, also before the answer to a `hello` with `since`, gets `unavailable`.

### Error codes

| Code               | When                                                                                                  |
| ------------------ | ----------------------------------------------------------------------------------------------------- |
| `bad_message`      | The text is not a message of the protocol.                                                            |
| `not_joined`       | A message other than `hello` before joining a room.                                                   |
| `already_joined`   | A `hello` once joined, or before the answer to the previous one.                                      |
| `room_not_found`   | No room has this id; the connection is closed.                                                        |
| `room_full`        | No free seat, or a `hello` without token outside the lobby.                                           |
| `bad_token`        | The token is not one of the room's seats; the connection is closed.                                   |
| `seat_left`        | The token is that of a seat that left.                                                                |
| `no_spectators`    | The room accepts no more spectators.                                                                  |
| `not_lobby`        | `options`, `accept` or `start` once the match has started; `rematch` during a match.                  |
| `not_playing`      | `action`, `undo`, `rematch` or `history` in the lobby.                                                |
| `not_host`         | `start`, or `options` with `optionsBy: 'host'`, from a seat other than the host, or from a spectator. |
| `invalid_options`  | The game's `parseOptions` refuses the options.                                                        |
| `unknown_proposal` | `accept` of a proposal that is not the current one.                                                   |
| `not_enough_seats` | `start` with fewer seats than the game's `seats.min`.                                                 |
| `no_rematch`       | `rematch` from a spectator, or once a seat has left.                                                  |
| `stale_version`    | The `version` is not that of the last `state` the seat was shown.                                     |
| `not_awaited`      | An action from a seat the game does not wait for.                                                     |
| `illegal_action`   | The game refuses the action.                                                                          |
| `nothing_to_undo`  | The seat has no undoable action.                                                                      |
| `game_over`        | `action` or `undo` once the match is over.                                                            |
| `unavailable`      | The server cannot do it now: a storage or game failure (logged), or a `history` already pending.      |
| `stopping`         | The server is stopping: reconnect, then send the message again.                                       |

### Close codes

| Reason            | Code | Why                                                    |
| ----------------- | ---- | ------------------------------------------------------ |
| `server_stopping` | 1001 | The runtime is stopping.                               |
| `too_large`       | 1009 | A message over `maxMessageBytes`.                      |
| `hello_timeout`   | 1008 | No `hello` within `helloTimeoutMs`.                    |
| `rate_limited`    | 1008 | More than `maxMessagesPerSecond` messages in a second. |
| `refused`         | 1008 | After `room_not_found` or `bad_token`.                 |
| `replaced`        | 1008 | Another connection took the seat back with its token.  |
| `room_closed`     | 1008 | The room expired and was deleted.                      |

## Transport

`attachWebSocket(server, runtime, options)` serves the runtime on the upgrade requests of a Node.js HTTP server. A foreign `Origin` is refused with 403, a connection over `maxConnections` with 503. An upgrade request to another path is left to the server's other `upgrade` listeners; when this one is the only listener, it is refused with 404. Options: `path` (`'/ws'`), `trustProxy` (`false`), `maxConnections` (`2500`), `pingIntervalMs` (`30_000`; a connection that misses a ping is cut), `closeTimeoutMs` (`1_000`; how long a client has to answer the close frame). Its `close()` stops accepting connections and closes the open ones with 1001; it does not close the runtime.

`createRoomHandler(runtime, options)` answers `POST` with `201 { roomId, token }`. Other answers, each with a fixed JSON `{ error }` text, never cached: 405 for another method, 403 for a foreign `Origin`, 413 for a body over `maxBodyBytes` (`1024`), 400 for a body that is not a JSON object with at most an `options` field or for options the game refuses, 429 for too many creations from one address (`rate`, `per_address`), 503 when the server is full or stopping, or the room could not be saved. Options: `trustProxy` (`false`), `maxBodyBytes`, `log` (where a failed creation is logged; `console.error` by default).

## Room settings

`RoomConfig`, given as `room` to `createRuntime`; each missing field takes its default (`DEFAULT_ROOM_CONFIG`).

| Field              | Default                              | Meaning                                                                                                    |
| ------------------ | ------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `provisional`      | `'author-only'`                      | Who sees a provisional action: its author alone, or `'everyone'` at once.                                  |
| `spectators`       | `0`                                  | The most spectators; `0` refuses them all.                                                                 |
| `turnTimeoutMs`    | `null`                               | How long an awaited seat has to play before its `defaultAction` is played; `null` for no limit.            |
| `reconnectGraceMs` | `null`                               | How long an awaited seat may stay disconnected before its `defaultAction` is played; `null` waits forever. |
| `onLeave`          | `'stop'`                             | When a seat leaves during a match: stop the match, or `'default-actions'` until the end.                   |
| `optionsBy`        | `'host'`                             | Who sets the options: the host, or `'proposal'` that every seat accepts.                                   |
| `rematch`          | `{ options: 'keep', seats: 'keep' }` | A rematch keeps the options (or `'renegotiate'`) and the seat order (or `'shuffle'`).                      |

## Limits

`Limits`, given as `limits` to `createRuntime`; each missing field takes its default (`DEFAULT_LIMITS`).

| Field                   | Default      | Meaning                                                                                   |
| ----------------------- | ------------ | ----------------------------------------------------------------------------------------- |
| `maxMessageBytes`       | `4096`       | The largest client message, in UTF-8 bytes; a larger one closes the connection.           |
| `maxMessagesPerSecond`  | `20`         | The most messages a connection may send in one second.                                    |
| `helloTimeoutMs`        | `10_000`     | How long a new connection has to send `hello`.                                            |
| `maxRooms`              | `1000`       | The most rooms at once, the restored ones included.                                       |
| `maxRoomsPerAddress`    | `20`         | The most live rooms created from one address (the restored ones count toward no address). |
| `maxCreationsPerMinute` | `10`         | The most room creations from one address in a minute.                                     |
| `pendingTtlMs`          | `3_600_000`  | How long a room where no match was played is kept.                                        |
| `idleTtlMs`             | `86_400_000` | How long a room where a match was played is kept without activity.                        |
| `sweepIntervalMs`       | `600_000`    | How often expired rooms are removed.                                                      |
| `maxAutoActions`        | `1000`       | The most `defaultAction`s in a row without a player's action before the match is stopped. |
| `stopTimeoutMs`         | `10_000`     | How long `close()` waits for the writes in progress.                                      |
| `maxHistoryEntries`     | `200`        | The most entries in one page of history.                                                  |

## Redeploying

`runtime.close()` stops the runtime cleanly. From the call on, every message that would change a room gets `stopping`, a new connection is closed at once, `createRoom` is refused, and no timer runs. It waits for what is in progress (a move being written is written and its `state` sent, a room being created is stored, a pending history page is served), for at most `stopTimeoutMs`, then closes every connection with 1001. Then close the transport (`close()` of `attachWebSocket`) and the HTTP server, as in the example.

The next version of the server, started on the same storage, takes everything back in `start()`: rooms, seats and their tokens, and each unfinished match, replayed from its journal with the definition that recorded it (`header.gameVersion`). Clients reconnect with their token and `since`, and get their `state` and the history they missed. A match whose game version is not available, or whose journal does not replay, is stopped (`game_version_unavailable`, `journal_unreadable`), and `start()` reports it.

## Admin tools

`runtime.rollback(roomId, to)` takes a match back to version `to` (a `rollback` line is written), and `runtime.stop(roomId)` stops it (`stopped / admin`). Neither is reachable by a client: call them from your own administration code.

## Testing your game

`@boardwarden/server/testing` plays matches of your game on the runtime, without network or real time:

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

- `simulateMatch(game, options)` creates a room, seats simulated clients that play from what they receive, and plays to the end. It fails on any `error` a client receives, any error logged, a deadlock or a stopped match. Options: `seats`, `seed`, `botSeed` (the seed of the simulated players' choices, derived from `seed` by default), `options`, `room`, `limits`, `storage` (where the room and its match are kept, a new `memoryStorage()` by default; give an empty one, since the runtime restores what it holds), `disconnect` (connections lost and taken back), `maxSteps`. The same options give the same report.
- `checkMessageLeaks(game, options)` plays such a match with probes (reconnections, stale and illegal actions, undo, history, rematch), then checks every message sent: no seed or other seat's token, only the protocol's fields, each `state` and `history` page as computed from the journal, fixed error texts, and with `scramble` in the game, nothing hidden in `awaiting`, `legal` or `result`. `assertNoMessageLeaks` throws instead of reporting. It checks the runtime, not your `viewFor`: run `checkGame` of `@boardwarden/core/testing` for that.
- `fakeClock`, `fakeConnection` and `connectFake` drive a runtime by hand.

Coding agents: this package ships `node_modules/@boardwarden/server/AGENTS.md`, how to serve a game and test it on the engine, and `node_modules/@boardwarden/server/llms.txt`, the links to this documentation.

## Known limits

- No `fsync`: with `@boardwarden/store-jsonl`, a write survives a crash of the process, not necessarily a crash of the machine.
- No snapshots: a restore, a rollback and each history page replay the whole journal of the match from its start. A history page does so synchronously, on the room's queue, and nothing caps the length of a journal: on a very long match, a page holds up its room for as long as the replay takes.
- Earlier versions of a game are yours to keep: pass them as `previousVersions`, or the matches they started are stopped at the restart.
- One runtime per storage at a time: the next one starts after the previous one has stopped. The version condition of `appendLine` holds for such successive runtimes only; after a `stop_timeout`, a write of the old runtime still in progress may race the next runtime's writes, and, with `@boardwarden/store-jsonl`, overwrite its line. Start the next version only once `close()` has settled without `stop_timeout`.
- The `legal` field of a `state` is computed on the current state, the other fields on the committed state. The core guarantees that the author is the only awaited seat after a provisional action; a game where such an action removes other seats from `awaiting` leaks it through their `legal`.
- Addresses are kept in memory only: after a restart, the restored rooms count toward no address.

## Licence

[MIT](./LICENSE)
