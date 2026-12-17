# Boardwarden three.js example

A two-player tic-tac-toe served by Boardwarden and drawn with [three.js](https://threejs.org). It shows the whole cycle: create a room, share the link, play, reload the page and get your seat back.

This package is private and is never published.

## Prerequisites

- Node.js 22.12 or later.
- Dependencies installed and the packages built, from the repository root:

```sh
npm ci
npm run build
```

## Run

From the repository root:

```sh
npm run build --workspace @boardwarden/example-threejs
npm start --workspace @boardwarden/example-threejs
```

Open <http://127.0.0.1:8080>, click **Create a room** and open the link it shows in a second tab (or send it to someone who can reach your machine). The host starts the match as soon as the second player has joined. Reloading a tab gives its seat back: the seat token is kept in the browser's `localStorage`.

The server listens on `127.0.0.1` by default. `HOST` and `PORT` change that; the example has no TLS and keeps rooms in memory, so it is not meant to be put online.

## What is where

- `src/game.ts`: the game, defined with `defineGame` and checked in `test/game.test.ts` with `checkGame`/`assertGame` and `assertNoMessageLeaks`.
- `src/server.ts`: `createRuntime` with `memoryStorage`, `attachWebSocket`, `createRoomHandler`, and the static files of the page.
- `web/`: the page, built with Vite, with its board drawn by `@boardwarden/three`. Only the cells listed in `state.legal` can be clicked.
- `test/match.test.ts`: a whole match between two `@boardwarden/client` clients against this server, in Node.
