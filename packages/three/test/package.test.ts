import pkg from '../package.json' with { type: 'json' };
import { describe, expect, it } from 'vitest';
import * as three from '../src/index.js';

describe('@boardwarden/three package', () => {
  it('has no runtime dependencies and takes three.js as a peer', () => {
    expect(pkg).not.toHaveProperty('dependencies');
    expect(pkg.peerDependencies).toEqual({ '@types/three': '>=0.160.0', three: '>=0.160.0' });
    expect(pkg.peerDependenciesMeta).toEqual({ '@types/three': { optional: true } });
  });
  it('is named, versioned and MIT licensed', () => {
    expect(pkg.name).toBe('@boardwarden/three');
    expect(pkg.version).toBe('0.1.0');
    expect(pkg.license).toBe('MIT');
    expect(pkg.type).toBe('module');
    expect(pkg.engines).toEqual({ node: '>=22.12' });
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
  it('exposes exactly the intended runtime API', () => {
    expect(Object.keys(three).sort()).toEqual(['createGridBoard', 'pointerToNdc']);
  });
});
