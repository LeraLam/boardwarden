import pkg from '../package.json' with { type: 'json' };
import { describe, expect, it } from 'vitest';
import * as replay from '../src/index.js';

describe('@boardwarden/replay package', () => {
  it('takes the core, the server and the JSONL storage as caret-range peers', () => {
    const peers = {
      '@boardwarden/core': '^0.1.0',
      '@boardwarden/server': '^0.1.0',
      '@boardwarden/store-jsonl': '^0.1.0',
    };
    expect(pkg).not.toHaveProperty('dependencies');
    expect(pkg.peerDependencies).toEqual(peers);
    expect(pkg).not.toHaveProperty('peerDependenciesMeta');
    expect(pkg.devDependencies).toEqual(peers);
  });
  it('is MIT licensed', () => {
    expect(pkg.license).toBe('MIT');
  });
  it('declares the boardwarden-replay command', () => {
    expect(pkg.bin).toEqual({ 'boardwarden-replay': 'bin/boardwarden-replay.js' });
  });
  it('declares typed ESM exports for the root', () => {
    expect(pkg.exports).toEqual({
      '.': { types: './dist/index.d.ts', default: './dist/index.js' },
    });
    expect(pkg.types).toBe('./dist/index.d.ts');
  });
  it('ships only dist, bin, README and LICENSE', () => {
    expect(pkg.files).toEqual(['dist', 'bin', 'README.md', 'LICENSE']);
  });
  it('exposes run', () => {
    expect(Object.keys(replay)).toEqual(['run']);
  });
});
