# @boardwarden/replay

The `boardwarden-replay` command: it replays a match kept by `@boardwarden/store-jsonl`, and compares two versions of a game on it.

Documentation: [boardwarden.leralam.ch](https://boardwarden.leralam.ch). The API reference of this package: [boardwarden.leralam.ch/reference/replay](https://boardwarden.leralam.ch/reference/replay).

**0.x: unstable.** Until 1.0, any minor version may break the API.

**An administrator tool.** Its output shows the hidden state of the match (every hand, every hidden card). Never show it to a player, and never expose it to a client. No output contains the seed of the match.

## Install

```sh
npm install @boardwarden/replay @boardwarden/store-jsonl @boardwarden/server @boardwarden/core
```

`@boardwarden/store-jsonl`, `@boardwarden/server` and `@boardwarden/core` are peer dependencies: your project and the replay tool use one copy of them. npm 7 and later installs them automatically. Keep every `@boardwarden/*` package of a project at the same version: they refer to each other by a `^` range of their own version (`^0.1.0` at 0.1.0, which accepts 0.1.x patch versions only). Upgrade them together, with `npm update` or with one `npm install` that names every `@boardwarden/*` package of the project.

Requires Node.js 22.12 or later. ESM only.

## Commands

```sh
boardwarden-replay show --game <module> [--game <module> ...] --store <folder> --match <id> [--at <version>]
boardwarden-replay compare --game <module> [--game <module> ...] --against <module> --store <folder> --match <id>
```

A module is a file whose `default` export, or else its `game` export, is a game definition. Among the `--game` modules, the one whose `version` is the `gameVersion` of the journal header replays the match. When no `--game` module has that version, the command stops with an error (exit code 2). Module and store paths are relative to the current folder; a module is never resolved as a package name.

- `show` replays the journal up to version `--at` (the last one by default; 0 is the initial state) and writes, in JSON, `{ match, game, gameVersion, version, state, views, awaiting, result }`: `views` has one key per seat (`"0"`, `"1"`, ...) and `"spectator"`, each computed with `viewOf` in `author-only` mode: the command does not know the room's `provisional` setting, so a provisional action shows in its author's view only, whatever the room's setting. A line on the standard error recalls that the output shows the hidden state.
- `compare` records a reference playthrough (`recordPlaythrough` of `@boardwarden/core/testing`) with the definition that recorded the match, its seed, and its `action` and `undo` lines, then checks it with the `--against` definition (`checkPlaythrough`). It writes the report in JSON: `{ "ok": true }`, or the first step where a view, `awaiting` or `result` differs, or where the referee refuses a recorded entry. A journal with a `rollback` line is refused.

Exit codes: `0` success, `1` `compare` found a difference, `2` usage or reading error (one line on the standard error, without stack).

The command is also a function: `run(argv, { stdout, stderr, cwd })` returns the exit code.

## Do not run it on a running server's folder

Reading a journal whose last line is cut truncates the file after its last complete line, as the server does after a crash, and the command warns about it on the standard error. On the folder of a running server, the line being written would be cut. Run it on a stopped server's folder, or on a copy.
