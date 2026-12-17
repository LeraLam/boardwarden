# @boardwarden/three

> **Experimental.** The newest Boardwarden package, with the least settled API.

[three.js](https://threejs.org) building blocks for the board of a Boardwarden game. They only draw and pick: which cells are playable and what stands where comes from the server (`state.legal` and `state.view` of `@boardwarden/client`), never from here. They hold no game logic and need no WebGL context to be tested.

Documentation: [boardwarden.leralam.ch](https://boardwarden.leralam.ch). The API reference of this package: [boardwarden.leralam.ch/reference/three](https://boardwarden.leralam.ch/reference/three).

**0.x: unstable.** Until 1.0, any minor version may break the API.

## Install

```sh
npm install @boardwarden/three three
```

`three` (0.160 or later) is a peer dependency; the package has no runtime dependency. It is tested with `three` 0.160.0 and 0.187.0. Requires Node.js 22.12 or later, or a recent browser. ESM only.

`three` ships no type definitions, and the types of this package refer to it. `@types/three` is an optional peer dependency; with TypeScript, also install it:

```sh
npm install -D @types/three
```

## Minimal example

<!-- fragment
import type { Client, ClientState } from '@boardwarden/client';
import type { Camera, Object3D, Scene } from 'three';
interface Action {
  readonly type: 'place';
  readonly cell: number;
}
interface View {
  readonly board: readonly (number | null)[];
}
declare const scene: Scene;
declare const camera: Camera;
declare const canvas: {
  addEventListener(
    type: 'pointerdown',
    listener: (event: { clientX: number; clientY: number }) => void,
  ): void;
  getBoundingClientRect(): { left: number; top: number; width: number; height: number };
};
declare const client: Client<View, Action>;
declare const state: ClientState<View, Action>;
declare function pieceFor(owner: number): Object3D;
const { view, legal } = state;
-->

```ts
import { createGridBoard, pointerToNdc } from '@boardwarden/three';

const board = createGridBoard({ columns: 3, rows: 3 });
scene.add(board.group);

// On every `state` message of the client:
board.setPieces(
  view.board.flatMap((owner, cell) => (owner === null ? [] : [{ cell, object: pieceFor(owner) }])),
);
board.setPlayable(legal.map((action) => action.cell));

// On a click:
canvas.addEventListener('pointerdown', (event) => {
  const cell = board.pick(pointerToNdc(event, canvas.getBoundingClientRect()), camera);
  const action = legal.find((candidate) => candidate.cell === cell);
  if (action === undefined) return;
  client.play(action).catch((error: unknown) => {
    // The server refused the move (for instance, it is no longer your turn).
    console.warn(error);
  });
});
```

Cells are numbered row by row from the top left. The board lies in the XY plane, centered on the origin, and is meant to be seen from +Z. Only playable cells react to `pick`.

## API

- `createGridBoard({ columns, rows, cellSize?, lineColor?, highlightColor? })` returns a `GridBoard` with `group`, `lines`, `pads`, `pieces`, `cellCenter`, `setPlayable`, `setPieces`, `pick` and `dispose`.
- `pointerToNdc(pointer, bounds)` converts a pointer position over a canvas to normalized device coordinates.

The geometries and materials of the pieces you pass are yours to dispose; `dispose()` frees only what the board created.
