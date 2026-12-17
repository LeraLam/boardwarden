import { existsSync } from 'node:fs';
import pkg from '../package.json' with { type: 'json' };
import { describe, expect, it } from 'vitest';
import * as core from '../src/index.js';
import * as testing from '../src/testing/index.js';

describe('@boardwarden/core package', () => {
  it('has no runtime dependencies', () => {
    expect(pkg).not.toHaveProperty('dependencies');
    expect(pkg).not.toHaveProperty('peerDependencies');
  });
  it('is MIT licensed', () => {
    expect(pkg.license).toBe('MIT');
  });
  it('declares typed ESM exports for the root and the testing kit', () => {
    expect(pkg.exports).toEqual({
      '.': { types: './dist/index.d.ts', default: './dist/index.js' },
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
  it('exposes exactly the intended runtime API', () => {
    expect(Object.keys(core).sort()).toEqual(
      [
        'RNG_VERSION',
        'seedRng',
        'nextInt',
        'shuffle',
        'deriveSeed',
        'canonical',
        'sameValue',
        'BoardwardenError',
        'defineGame',
        'startMatch',
        'play',
        'undo',
        'canUndo',
        'committedState',
        'viewOf',
        'JOURNAL_FORMAT',
        'journalHeader',
        'rebuild',
        'randomAction',
      ].sort(),
    );
  });
  it('exposes exactly the game checks, the playthrough functions and their format in the testing entry', () => {
    expect(Object.keys(testing).sort()).toEqual(
      [
        'assertGame',
        'checkGame',
        'recordPlaythrough',
        'checkPlaythrough',
        'assertPlaythrough',
        'PLAYTHROUGH_FORMAT',
      ].sort(),
    );
  });
});
