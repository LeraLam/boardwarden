import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createGridBoard, pointerToNdc } from '../src/index.js';

function topCamera(columns: number, rows: number): THREE.OrthographicCamera {
  const camera = new THREE.OrthographicCamera(
    -columns / 2,
    columns / 2,
    rows / 2,
    -rows / 2,
    0.1,
    10,
  );
  camera.position.set(0, 0, 5);
  camera.updateMatrixWorld(true);
  return camera;
}

describe('createGridBoard', () => {
  it('centers the cells on the origin, row 0 on top', () => {
    const board = createGridBoard({ columns: 3, rows: 3 });
    expect(board.cellCenter(0).toArray()).toEqual([-1, 1, 0]);
    expect(board.cellCenter(4).toArray()).toEqual([0, 0, 0]);
    expect(board.cellCenter(8).toArray()).toEqual([1, -1, 0]);
  });

  it('honours the cell size and non-square grids', () => {
    const board = createGridBoard({ columns: 4, rows: 2, cellSize: 2 });
    expect(board.cellCenter(0).toArray()).toEqual([-3, 1, 0]);
    expect(board.cellCenter(7).toArray()).toEqual([3, -1, 0]);
  });

  it('rejects a cell outside the grid and an invalid size', () => {
    const board = createGridBoard({ columns: 2, rows: 2 });
    expect(() => board.cellCenter(4)).toThrow(RangeError);
    expect(() => board.cellCenter(-1)).toThrow(RangeError);
    expect(() => board.cellCenter(0.5)).toThrow(RangeError);
    expect(() => createGridBoard({ columns: 0, rows: 3 })).toThrow(RangeError);
    expect(() => createGridBoard({ columns: 3, rows: 2.5 })).toThrow(RangeError);
    expect(() => createGridBoard({ columns: 3, rows: 3, cellSize: 0 })).toThrow(RangeError);
  });

  it('draws the lines between the cells', () => {
    const board = createGridBoard({ columns: 3, rows: 3 });
    expect(board.lines.children).toHaveLength(4);
    expect(createGridBoard({ columns: 1, rows: 1 }).lines.children).toHaveLength(0);
  });

  it('picks only the cells that are playable', () => {
    const board = createGridBoard({ columns: 3, rows: 3 });
    const camera = topCamera(3, 3);
    board.group.updateMatrixWorld(true);
    expect(board.pick({ x: 0, y: 0 }, camera)).toBeNull();
    board.setPlayable([4, 0]);
    expect(board.pick({ x: 0, y: 0 }, camera)).toBe(4);
    expect(board.pick({ x: -2 / 3, y: 2 / 3 }, camera)).toBe(0);
    expect(board.pick({ x: 2 / 3, y: -2 / 3 }, camera)).toBeNull();
    board.setPlayable([]);
    expect(board.pick({ x: 0, y: 0 }, camera)).toBeNull();
  });

  it('misses when the pointer is outside the board', () => {
    const board = createGridBoard({ columns: 3, rows: 3 });
    board.setPlayable([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    board.group.updateMatrixWorld(true);
    expect(board.pick({ x: 0.99, y: 1 }, topCamera(4, 3))).toBeNull();
  });

  it('rejects a playable cell outside the grid', () => {
    const board = createGridBoard({ columns: 2, rows: 2 });
    expect(() => {
      board.setPlayable([4]);
    }).toThrow(RangeError);
  });

  it('shows playable cells and hides the others', () => {
    const board = createGridBoard({ columns: 2, rows: 1 });
    board.setPlayable([1]);
    const opacities = board.pads.children.map((pad) =>
      pad instanceof THREE.Mesh && pad.material instanceof THREE.MeshBasicMaterial
        ? pad.material.opacity
        : NaN,
    );
    expect(opacities[0]).toBe(0);
    expect(opacities[1]).toBeGreaterThan(0);
  });

  it('puts pieces on their cell and replaces them on each call', () => {
    const board = createGridBoard({ columns: 3, rows: 3 });
    const first = new THREE.Object3D();
    const second = new THREE.Object3D();
    board.setPieces([{ cell: 4, object: first }]);
    expect(board.pieces.children).toEqual([first]);
    expect(first.position.toArray()).toEqual([0, 0, 0]);
    board.setPieces([{ cell: 8, object: second }]);
    expect(board.pieces.children).toEqual([second]);
    expect(second.position.toArray()).toEqual([1, -1, 0]);
    expect(() => {
      board.setPieces([{ cell: 9, object: first }]);
    }).toThrow(RangeError);
  });

  it('disposes each geometry and material it created once, and nothing of the pieces', () => {
    const board = createGridBoard({ columns: 2, rows: 2 });
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    board.group.traverse((node) => {
      if (node instanceof THREE.Mesh) {
        geometries.add(node.geometry as THREE.BufferGeometry);
        materials.add(node.material as THREE.Material);
      }
    });
    // 2x2: one vertical and one horizontal line plus the pad geometry shared by the four cells;
    // the line material plus one material per pad.
    expect(geometries.size).toBe(3);
    expect(materials.size).toBe(5);
    const piece = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    board.setPieces([{ cell: 0, object: piece }]);

    const disposals = new Map<object, number>();
    const count = (resource: object) => () => {
      disposals.set(resource, (disposals.get(resource) ?? 0) + 1);
    };
    for (const geometry of [...geometries, piece.geometry])
      geometry.addEventListener('dispose', count(geometry));
    for (const material of [...materials, piece.material])
      material.addEventListener('dispose', count(material));
    board.dispose();

    const created = [...geometries, ...materials];
    expect(created.map((resource) => disposals.get(resource) ?? 0)).toEqual(created.map(() => 1));
    expect(disposals.get(piece.geometry) ?? 0).toBe(0);
    expect(disposals.get(piece.material) ?? 0).toBe(0);
  });
});

describe('pointerToNdc', () => {
  it('maps a pointer inside a canvas to normalized device coordinates', () => {
    const bounds = { left: 10, top: 20, width: 200, height: 100 };
    expect(pointerToNdc({ clientX: 110, clientY: 70 }, bounds)).toEqual({ x: 0, y: -0 });
    expect(pointerToNdc({ clientX: 10, clientY: 20 }, bounds)).toEqual({ x: -1, y: 1 });
    expect(pointerToNdc({ clientX: 210, clientY: 120 }, bounds)).toEqual({ x: 1, y: -1 });
  });
});
