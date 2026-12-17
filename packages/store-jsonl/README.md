# @boardwarden/store-jsonl

Append-only JSON Lines storage for the Boardwarden server runtime (`@boardwarden/server`).

`jsonlStorage({ dir, log })` returns a `Storage` that keeps every room and match journal as plain files under `dir`.

Documentation: [boardwarden.leralam.ch](https://boardwarden.leralam.ch). The API reference of this package: [boardwarden.leralam.ch/reference/store-jsonl](https://boardwarden.leralam.ch/reference/store-jsonl).

**0.x: unstable.** Until 1.0, any minor version may break the API.

## Install

```sh
npm install @boardwarden/store-jsonl @boardwarden/server @boardwarden/core
```

`@boardwarden/server` and `@boardwarden/core` are peer dependencies: your project and the store use one copy of them. npm 7 and later installs them automatically. Keep every `@boardwarden/*` package of a project at the same version: they refer to each other by a `^` range of their own version (`^0.1.0` at 0.1.0, which accepts 0.1.x patch versions only). Upgrade them together, with `npm update` or with one `npm install` that names every `@boardwarden/*` package of the project.

Requires Node.js 22.12 or later. ESM only.

## Files

- `rooms/<id>.json`: one room, written to `<id>.json.tmp` and then renamed.
- `matches/<id>.jsonl`: the journal of a match. The header is the first line, followed by one line per journal line. Every line ends with `\n`.
- `matches/<id>.seed`: the seed of the match, created once with mode `0o600`. It is never written to the journal.

Room and match ids must match `/^[A-Za-z0-9_-]{1,64}$/`. Any other id is refused before the disk is touched.

A match exists when its journal does, with a complete header. To create a match, the header is written to `<id>.jsonl.tmp` and then hard-linked to `<id>.jsonl`, so the journal appears with its whole header or not at all. Anything an interrupted creation left behind (a seed, a journal with no complete header, a temporary file) is removed before a new creation.

If a crash cuts the last line of a journal, the next access to it truncates the file after its last complete line and logs `truncated_line`.

A room file that cannot be read, or does not hold the room its name says (empty after a power loss, cut, edited by hand), is skipped by `listRooms` and logged as `room_unreadable` with its id; the file stays on disk for inspection. One bad file costs its room: the runtime still starts with the others.

## Guarantees

- Copies in, copies out: changing an object after a call never changes what is stored.
- The seed of a match is kept apart from its journal (`<id>.seed`, mode `0o600`): the journal can be read and copied without exposing the seed. Replaying a match needs both: `@boardwarden/replay` reads the seed, but never prints it.
- Within one instance, the operations on one match, and the writes of one room, run one at a time.
- A room file is replaced whole (written aside, then renamed): a crash leaves the old room or the new one.
- A journal appears with its whole header or not at all, and a cut last line is repaired on the next access (see above).
- The version condition: `appendLine(id, line, expected)` writes the line only when the last line of the journal has version `expected` (`0` right after the header), and rejects with `StaleAppendError` otherwise. It reads the last line of the file again before each write, so a runtime started on the folder after the previous one stopped rejects a line that the previous one already wrote, as in a graceful redeploy. The check and the write are two separate steps: it holds for successive runtimes, not for concurrent ones (see Limits). It also refuses a line after an `end` line.

## Limits

- No `fsync`: a write survives a crash of the process, not necessarily a power loss or a crash of the machine.
- One writer at a time: a runtime started on the folder after the previous one stopped rejects a line that the previous one already wrote, but several runtimes writing to the same folder at the same time are not supported. A runtime whose `close()` gave up after `stopTimeoutMs` (`stop_timeout`) may still write a late line while the next one writes: that line may overwrite the next runtime's.
