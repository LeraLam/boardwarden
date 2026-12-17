import pkg from '../package.json' with { type: 'json' };
import { describe, expect, it } from 'vitest';
import * as client from '../src/index.js';

describe('@boardwarden/client package', () => {
  it('has no runtime dependencies', () => {
    expect(pkg).not.toHaveProperty('dependencies');
  });
  it('needs @boardwarden/server only for its types, as an optional peer', () => {
    expect(pkg.peerDependencies).toEqual({ '@boardwarden/server': '^0.1.0' });
    expect(pkg.peerDependenciesMeta).toEqual({ '@boardwarden/server': { optional: true } });
    expect(pkg.devDependencies).toEqual({ '@boardwarden/server': '^0.1.0' });
  });
  it('is named, versioned and MIT licensed', () => {
    expect(pkg.name).toBe('@boardwarden/client');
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
    expect(Object.keys(client).sort()).toEqual(
      [
        'ClientError',
        'TOKEN_KEY_PREFIX',
        'connect',
        'createRoom',
        'localStorageTokenStore',
        'memoryTokenStore',
      ].sort(),
    );
  });
});
