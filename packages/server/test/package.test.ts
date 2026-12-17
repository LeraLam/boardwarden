import { existsSync } from 'node:fs';
import pkg from '../package.json' with { type: 'json' };
import { describe, expect, it } from 'vitest';
import * as server from '../src/index.js';
import * as testing from '../src/testing/index.js';
import * as ws from '../src/ws/index.js';

describe('@boardwarden/server package', () => {
  it('depends exactly on ws, and takes the core as a caret-range peer', () => {
    expect(pkg.dependencies).toEqual({ ws: '8.23.1' });
    expect(pkg.peerDependencies).toEqual({ '@boardwarden/core': '^0.1.0' });
    expect(pkg).not.toHaveProperty('peerDependenciesMeta');
    expect(pkg.devDependencies).toEqual({ '@boardwarden/core': '^0.1.0' });
  });
  it('is MIT licensed', () => {
    expect(pkg.license).toBe('MIT');
  });
  it('declares typed ESM exports for the root, ws and testing entries', () => {
    expect(pkg.exports).toEqual({
      '.': { types: './dist/index.d.ts', default: './dist/index.js' },
      './ws': { types: './dist/ws/index.d.ts', default: './dist/ws/index.js' },
      './testing': { types: './dist/testing/index.d.ts', default: './dist/testing/index.js' },
    });
    expect(pkg.types).toBe('./dist/index.d.ts');
  });
  it('ships only dist, README, LICENSE, AGENTS.md and llms.txt', () => {
    expect(pkg.files).toEqual(['dist', 'README.md', 'LICENSE', 'AGENTS.md', 'llms.txt']);
    // `dist` is built when the package is packed; every other entry is a file of the package.
    for (const entry of pkg.files.filter((file) => file !== 'dist')) {
      expect(existsSync(new URL(`../${entry}`, import.meta.url)), `${entry} exists`).toBe(true);
    }
  });
  it('exposes the protocol values, the parser, the storage and the runtime', () => {
    expect(Object.keys(server).sort()).toEqual(
      [
        'PROTOCOL_VERSION',
        'ERROR_TEXT',
        'parseClientMessage',
        'ROOM_ID',
        'TOKEN',
        'StaleAppendError',
        'memoryStorage',
        'createRuntime',
        'systemClock',
        'DEFAULT_ROOM_CONFIG',
        'DEFAULT_LIMITS',
      ].sort(),
    );
  });
  it('exposes the WebSocket adapter, the room creation handler and the address helpers on the ws entry', () => {
    expect(Object.keys(ws).sort()).toEqual(
      ['attachWebSocket', 'createRoomHandler', 'foreignOrigin', 'clientAddress'].sort(),
    );
  });
  it('exposes the fake clock, the fake connections, the simulated match and the leak check on the testing entry', () => {
    expect(Object.keys(testing).sort()).toEqual(
      [
        'assertNoMessageLeaks',
        'checkMessageLeaks',
        'connectFake',
        'fakeClock',
        'fakeConnection',
        'simulateMatch',
      ].sort(),
    );
  });
});
