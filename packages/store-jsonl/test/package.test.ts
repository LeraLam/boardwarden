import pkg from '../package.json' with { type: 'json' };
import { describe, expect, it } from 'vitest';
import * as store from '../src/index.js';

describe('@boardwarden/store-jsonl package', () => {
  it('takes the core and the server as caret-range peers', () => {
    const peers = { '@boardwarden/core': '^0.1.0', '@boardwarden/server': '^0.1.0' };
    expect(pkg).not.toHaveProperty('dependencies');
    expect(pkg.peerDependencies).toEqual(peers);
    expect(pkg).not.toHaveProperty('peerDependenciesMeta');
    expect(pkg.devDependencies).toEqual(peers);
  });
  it('is MIT licensed', () => {
    expect(pkg.license).toBe('MIT');
  });
  it('declares typed ESM exports for the root', () => {
    expect(pkg.exports).toEqual({
      '.': { types: './dist/index.d.ts', default: './dist/index.js' },
    });
    expect(pkg.types).toBe('./dist/index.d.ts');
  });
  it('ships only dist, README and LICENSE', () => {
    expect(pkg.files).toEqual(['dist', 'README.md', 'LICENSE']);
  });
  it('exposes the JSONL storage', () => {
    expect(Object.keys(store)).toEqual(['jsonlStorage']);
  });
});
