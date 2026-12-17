# Changelog

All notable changes to the Boardwarden packages are recorded in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the packages follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html), as described in [Versioning](#versioning).

## Versioning

- The six packages (`@boardwarden/core`, `@boardwarden/server`, `@boardwarden/store-jsonl`, `@boardwarden/replay`, `@boardwarden/client` and `@boardwarden/three`) always carry the same version and are released together.
- While the version is 0.x, the API is not stable: a minor version (for example 0.2.0) may break it. A patch version (for example 0.1.1) never does.
- Every breaking change has a **Migration** note in its entry, saying what to change.
- `Storage` and `Connection` (from `@boardwarden/server`) are extension interfaces that you implement: a storage, a transport. Any member added to them is optional, so that an implementation written for an earlier version still compiles and still works.
- Any field added to `RoomRecord` (the room as a `Storage` keeps it) is optional too, so that a room saved by an earlier version can still be read.

## [0.1.0] - 2026-12-17

The first version of Boardwarden. The date is set on the day of publication.

### Added

- `@boardwarden/core`: the pure core, with no dependency: the `defineGame` contract (with `rngOf`, through which a game that draws at random declares its generators), seeded randomness, the referee (`startMatch`, `play`, `undo`, `viewOf`), the replayable journal (`journalHeader`, `rebuild`), the random bot `randomAction` and, in `@boardwarden/core/testing`, the verification kit (`checkGame`, `assertGame`) and the reference playthroughs (`recordPlaythrough`, `checkPlaythrough`, `assertPlaythrough`).
- `@boardwarden/server`: the server runtime, with `createRuntime` (rooms, seats, a view per seat, match journals), the wire protocol and its WebSocket transport in `@boardwarden/server/ws`, and the test tools in `@boardwarden/server/testing`.
- `@boardwarden/store-jsonl`: `jsonlStorage`, a `Storage` for the server that keeps each room as a JSON file and each match journal as a JSON Lines file.
- `@boardwarden/replay`: the `boardwarden-replay` command (`show`, `compare`) to replay a stored match and compare two versions of a game; an administrator tool.
- `@boardwarden/client`: `createRoom` and `connect`, a typed client for the server with reconnection and no runtime dependency.
- `@boardwarden/three`: experimental three.js building blocks for a board (`createGridBoard`, `pointerToNdc`), with `three` as a peer dependency.
- `AGENTS.md` and `llms.txt` in the `@boardwarden/core` and `@boardwarden/server` packages: what a coding agent needs to write a game that keeps the contract, then to serve and test it.
