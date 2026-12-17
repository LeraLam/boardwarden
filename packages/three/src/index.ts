import * as THREE from 'three';

/** Options of {@link createGridBoard}. */
export interface GridBoardOptions {
  /** Number of columns, a positive integer. */
  readonly columns: number;
  /** Number of rows, a positive integer. */
  readonly rows: number;
  /** Side of a cell in world units. Defaults to 1. */
  readonly cellSize?: number;
  /** Color of the lines between cells. Defaults to a muted grey. */
  readonly lineColor?: THREE.ColorRepresentation;
  /** Color of the highlight on playable cells. Defaults to white. */
  readonly highlightColor?: THREE.ColorRepresentation;
}

/** A piece to put on a cell of a {@link GridBoard}. */
export interface PlacedPiece {
  /** Cell index, row by row from the top left. */
  readonly cell: number;
  /** The object to draw there; the board moves it to the center of the cell. */
  readonly object: THREE.Object3D;
}

/** A point in normalized device coordinates, both axes from -1 to 1. */
export interface Ndc {
  /** Horizontal axis, -1 on the left. */
  readonly x: number;
  /** Vertical axis, -1 at the bottom. */
  readonly y: number;
}

/** A flat grid of cells in the XY plane, centered on the origin, seen from +Z. */
export interface GridBoard {
  /** Root object: add it to the scene. */
  readonly group: THREE.Group;
  /** The lines between the cells. */
  readonly lines: THREE.Group;
  /** One invisible pad per cell; a playable cell's pad is tinted. */
  readonly pads: THREE.Group;
  /** The pieces placed with {@link GridBoard.setPieces}. */
  readonly pieces: THREE.Group;
  /**
   * Center of a cell, in the board's local coordinates (relative to {@link GridBoard.group}).
   * Cells are numbered row by row from the top left.
   *
   * @throws {RangeError} When `cell` is not an integer cell index of the grid.
   */
  cellCenter(cell: number): THREE.Vector3;
  /**
   * Marks the cells that react to {@link GridBoard.pick}; every other cell is inert.
   *
   * @throws {RangeError} When a cell is outside the grid.
   */
  setPlayable(cells: Iterable<number>): void;
  /**
   * Replaces all the pieces.
   *
   * @throws {RangeError} When a piece's cell is outside the grid.
   */
  setPieces(pieces: Iterable<PlacedPiece>): void;
  /** The playable cell under a pointer, or `null`. The board's world matrix must be up to date. */
  pick(pointer: Ndc, camera: THREE.Camera): number | null;
  /** Frees the geometries and materials the board created (not those of the pieces). */
  dispose(): void;
}

function assertCount(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1)
    throw new RangeError(`${name} must be a positive integer`);
}

/**
 * Builds a grid board. It only draws and picks: which cells are playable and which pieces stand
 * where comes from the server's `state.view` and `state.legal`, never from here.
 *
 * @throws {RangeError} When `columns` or `rows` is not a positive integer, or `cellSize` is not a
 * positive finite number.
 */
export function createGridBoard(options: GridBoardOptions): GridBoard {
  const { columns, rows } = options;
  const cellSize = options.cellSize ?? 1;
  assertCount('columns', columns);
  assertCount('rows', rows);
  if (!(cellSize > 0) || !Number.isFinite(cellSize)) {
    throw new RangeError('cellSize must be a positive number');
  }
  const count = columns * rows;
  const group = new THREE.Group();
  const lines = new THREE.Group();
  const pads = new THREE.Group();
  const pieces = new THREE.Group();
  const owned: (THREE.BufferGeometry | THREE.Material)[] = [];
  const playable = new Set<number>();

  const checkCell = (cell: number): void => {
    if (!Number.isInteger(cell) || cell < 0 || cell >= count) {
      throw new RangeError(
        `cell ${String(cell)} is outside the ${String(columns)}x${String(rows)} grid`,
      );
    }
  };
  const cellCenter = (cell: number): THREE.Vector3 => {
    checkCell(cell);
    const column = cell % columns;
    const row = Math.floor(cell / columns);
    return new THREE.Vector3(
      (column - (columns - 1) / 2) * cellSize,
      ((rows - 1) / 2 - row) * cellSize,
      0,
    );
  };

  const width = columns * cellSize;
  const height = rows * cellSize;
  const lineThickness = cellSize * 0.04;
  const lineMaterial = new THREE.MeshBasicMaterial({ color: options.lineColor ?? 0x5b6275 });
  owned.push(lineMaterial);
  for (let i = 1; i < columns; i++) {
    const geometry = new THREE.PlaneGeometry(lineThickness, height);
    owned.push(geometry);
    const line = new THREE.Mesh(geometry, lineMaterial);
    line.position.x = (i - columns / 2) * cellSize;
    lines.add(line);
  }
  for (let i = 1; i < rows; i++) {
    const geometry = new THREE.PlaneGeometry(width, lineThickness);
    owned.push(geometry);
    const line = new THREE.Mesh(geometry, lineMaterial);
    line.position.y = (i - rows / 2) * cellSize;
    lines.add(line);
  }

  const padGeometry = new THREE.PlaneGeometry(cellSize * 0.9, cellSize * 0.9);
  owned.push(padGeometry);
  const pad: THREE.Mesh[] = [];
  for (let cell = 0; cell < count; cell++) {
    const material = new THREE.MeshBasicMaterial({
      color: options.highlightColor ?? 0xffffff,
      transparent: true,
      opacity: 0,
    });
    owned.push(material);
    const mesh = new THREE.Mesh(padGeometry, material);
    mesh.position.copy(cellCenter(cell)).setZ(0.1);
    mesh.userData.cell = cell;
    pad.push(mesh);
    pads.add(mesh);
  }
  group.add(lines, pads, pieces);

  const raycaster = new THREE.Raycaster();
  return {
    group,
    lines,
    pads,
    pieces,
    cellCenter,
    setPlayable(cells) {
      const next = [...cells];
      next.forEach(checkCell);
      playable.clear();
      for (const cell of next) playable.add(cell);
      pad.forEach((mesh, cell) => {
        (mesh.material as THREE.MeshBasicMaterial).opacity = playable.has(cell) ? 0.12 : 0;
      });
    },
    setPieces(placed) {
      const next = [...placed];
      next.forEach(({ cell }) => {
        checkCell(cell);
      });
      pieces.clear();
      for (const { cell, object } of next) {
        object.position.copy(cellCenter(cell));
        pieces.add(object);
      }
    },
    pick(pointer, camera) {
      raycaster.setFromCamera(new THREE.Vector2(pointer.x, pointer.y), camera);
      const hits = raycaster.intersectObjects(pad);
      for (const hit of hits) {
        const cell = hit.object.userData.cell as number;
        if (playable.has(cell)) return cell;
      }
      return null;
    },
    dispose() {
      for (const resource of owned) resource.dispose();
    },
  };
}

/** Converts a pointer position over a canvas to normalized device coordinates. */
export function pointerToNdc(
  pointer: { readonly clientX: number; readonly clientY: number },
  bounds: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  },
): Ndc {
  return {
    x: ((pointer.clientX - bounds.left) / bounds.width) * 2 - 1,
    y: -(((pointer.clientY - bounds.top) / bounds.height) * 2 - 1),
  };
}
