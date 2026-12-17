# @boardwarden/client

A client for a Boardwarden server (`@boardwarden/server`), for a web page or a Node script: it creates a room, joins it and hands over the server's messages, typed. It has no runtime dependency: it uses the global `fetch` and `WebSocket`.

Documentation: [boardwarden.leralam.ch](https://boardwarden.leralam.ch). The API reference of this package: [boardwarden.leralam.ch/reference/client](https://boardwarden.leralam.ch/reference/client).

**0.x: unstable.** Until 1.0, any minor version may break the API.

It holds no game logic: it forwards what the server sends (`state.view`, `state.legal`) and nothing else.

## Install

```sh
npm install @boardwarden/client
```

Requires Node.js 22.12 or later, or a recent browser. ESM only.

The types of the protocol come from `@boardwarden/server`, an optional peer dependency used for types only. Install it as a dev dependency to get them; a browser build never loads it, so `ws` is not pulled in. If you install it, keep every `@boardwarden/*` package of a project at the same version: they refer to each other by a `^` range of their own version (`^0.1.0` at 0.1.0, which accepts 0.1.x patch versions only). Upgrade them together, with `npm update` or with one `npm install` that names every `@boardwarden/*` package of the project.

## Minimal example

```ts
import { connect, createRoom } from '@boardwarden/client';

const { roomId, token } = await createRoom('http://127.0.0.1:8080');
const client = await connect({ url: 'ws://127.0.0.1:8080/ws', room: roomId, token });

client.on('room', ({ room }) => console.log(room.phase));
client.on('state', ({ version, view, legal }) => console.log(version, view, legal));
client.on('close', ({ code, reason }) => console.log('closed', code, reason));

// Later:
client.close();
```

## API

`ServerMessage`, `RoomView`, `ProtocolErrorCode`, `EndOutcome` and `StopReason` can also be imported from `@boardwarden/client`. They still come from `@boardwarden/server`, which you install as the Install section says, and that import stays valid if these types ever leave `@boardwarden/server`.

### `createRoom(baseUrl, { options?, fetch? })`

`POST {baseUrl}/rooms`. Resolves with `{ roomId, token }`: the room id and the token of the host's seat. Rejects with a `ClientError` carrying the HTTP `status` and the `error` text of the response on a 4xx or 5xx.

### `connect({ url, room, token?, spectator?, WebSocket?, tokenStore?, reconnect?, setTimeout?, clearTimeout? })`

Opens the WebSocket, sends `hello` and resolves with a `Client` once the server answers `welcome`. `WebSocket` is the constructor to use (the global one by default).

Rejects with a `ClientError` when the server refuses the `hello`: its `code` is the protocol error code (`room_not_found`, `bad_token`, ...). A connection that fails to open or closes first rejects without a `code`.

The token of a new seat is kept in `tokenStore` (`memoryTokenStore()` by default); a later `connect` to the same room without `token` uses it. A `seat_left` or `bad_token` refusal erases it. `setTimeout` and `clearTimeout` replace the global timers, to simulate time in a test.

### `Client`

- `seat`: the current seat, or `'spectator'`. It changes when the server renumbers the seats: a seat left the room before the match began, a rematch with `rematch.seats: 'shuffle'`, a newcomer in a full list, or a reconnection after such a change. A copy of `client.seat` does not follow these changes: read the property again, or listen to `seat`.
- `token`: the seat token, present only when a new seat was taken. Keep it to take the seat back; never log it or put it in a URL.
- `on(event, listener)`: returns a function that removes the listener. The events are:
  - `room`, `state`, `history`, `error`: the server message of that `type`, typed as `ServerMessage`;
  - `close`: `{ code, reason }`, final: the server closed the connection for a reason that forbids coming back (`refused`, `replaced`, `room_closed`, `too_large`, `rate_limited`, `hello_timeout`), or the attempts ran out (`reason: 'reconnect_failed'`);
  - `reconnecting`: `{ attempt, delayMs }`, the connection was lost and the client will try again;
  - `seat`: `{ seat }`, emitted when the seat changes, before the `room` that follows, and on a reconnection before `reconnected`;
  - `reconnected`: `{ attempt }`, the seat is back.

  A message that arrives before any listener of its event was added is kept, and given to the first listener added.

- `close()`: closes the connection with code 1000. No event is emitted afterwards.

### Token stores

A `TokenStore` has `get(roomId)`, `set(roomId, token)` and `delete(roomId)`. `memoryTokenStore()` lives as long as the page or the process; `localStorageTokenStore(storage?)` keeps the tokens under keys that start with `boardwarden:token:` (`storage` is the global `localStorage` by default) so that a reload gets the seat back. A token kept in `localStorage` has no expiry and any script of the page can read it: `localStorageTokenStore(sessionStorage)` limits its life to the tab. The token is erased on `seat_left`, `bad_token` and `room_closed`.

The default store is shared by every `connect` of the process: two `connect` calls without `token` to the same room therefore take the same seat. In a process that serves several users, pass each its own `tokenStore`.

### Reconnection

After a close with code 1006 (connection lost) or 1001 (`server_stopping`), the client waits, then sends `hello { room, token, since }`, where `since` is the version of the last `state` it handed over, or the version of the last history entry it handed over if that came later (the connection was lost while it was reading the history it missed). The wait is 500 ms, then doubles up to 10 s: `reconnect: { initialDelayMs, maxDelayMs, maxAttempts }` changes it, and `reconnect: false` turns reconnection off. The count of attempts starts again after a success.

Once the seat is back, the client reads the `history` pages after `since` one at a time until `next` is `null`, emitting each page as a `history` event, in order. The `state` the server sends on reconnection is handed over after them, so a seat cut during three moves gets the three views it missed, then the current state.

`close()` stops everything and emits nothing. The token is never put in an error message, a log or the URL: it travels only in `hello`.

### Playing

`client.state` is the last `state` received (`version`, `view`, `awaiting`, `legal`, `canUndo`, `result`), or `null` before the first one. Versions are per seat and may jump (2, then 5): the client keeps the version of the last `state` and sends it with each move. It computes no legal move: pick one from `state.legal`.

- `play(action)` sends `{ type: 'action', version, action }` and resolves with the next `state` of the seat. It rejects with a `ClientError` whose `code` is the server's (`illegal_action`, `not_awaited`, `game_over`, ...).
- `undo()` does the same with `{ type: 'undo', version }`.
- One move at a time: a `play` or `undo` called before the answer rejects at once with the local code `busy`, and sends nothing.
- `stale_version`: the client never resends. The promise rejects with `stale_version` once the `state` the server sends again has arrived, so `client.state` is already up to date when you catch it.
- While the connection is lost or the seat is being restored (history being read), or after `close()`, a move rejects with `disconnected`, is not queued, and one in flight is rejected the same way (it may or may not have been applied: read the next `state`). Before the first `state`, it rejects with `no_state`.

A move is resolved by the first `state` that follows it. If a `state` caused by another seat reaches the connection just before the answer to a move, the move resolves with that `state`, and a `stale_version` that follows is only emitted as an `error` event.

### Room commands

`client.room` is the last `room` received (`RoomView`), or `null` before the first one. Five methods send the commands of the lobby and of the end of a match, so that nothing is written by hand:

| Method                | Sends                          |
| --------------------- | ------------------------------ |
| `setOptions(options)` | `{ type: 'options', options }` |
| `accept(n)`           | `{ type: 'accept', n }`        |
| `start()`             | `{ type: 'start' }`            |
| `rematch()`           | `{ type: 'rematch' }`          |
| `leave()`             | `{ type: 'leave' }`            |

Each resolves with the next `room` the connection receives, and rejects with a `ClientError` whose `code` is the server's (`not_host`, `not_lobby`, `invalid_options`, `unknown_proposal`, `not_enough_seats`, `no_rematch`, ...). That `room` is the first one that follows, so it may be an older broadcast still on its way, or the one that records the command before a match starts: read `client.room` or listen to `room` for the final state. `accept(n)` of a proposal this seat already accepted changes nothing for the server, which then sends nothing: the promise stays pending until the next `room`.

One command at a time, and not while a move is in flight: a second call rejects at once with `busy` and sends nothing. While the connection is lost, or after `close()`, a call rejects with `disconnected`.

After `leave()` is answered, the token of the room is erased from the `tokenStore`, the connection is closed with code 1000 and the client never reconnects. As after `close()`, nothing is emitted afterwards.

No method of `Client` sends a `history` request: the client sends one itself only after a reconnection, to ask for each following page of the history it missed (see Reconnection).
