import { describe, expect, it } from 'vitest';
import { BoardwardenError } from '../src/errors.js';
import { RNG_VERSION, deriveSeed, nextInt, seedRng, shuffle } from '../src/rng.js';

/** Runs `fn` and returns the code of the {@link BoardwardenError} it throws. */
function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof BoardwardenError ? e.code : undefined;
  }
  return undefined;
}

describe('seeded generator', () => {
  // Reference values of the original generator, frozen: they must never change.
  it('matches the reference values of the original generator', () => {
    let s = seedRng('00112233445566778899aabbccddeeff');
    expect(s).toEqual([3291163916, 1203066498, 2242529537, 780785937]);
    const out: number[] = [];
    for (const n of [6, 1000, 2 ** 32, 7, 52]) {
      const [v, next] = nextInt(s, n);
      out.push(v);
      s = next;
    }
    expect(out).toEqual([1, 351, 1721405120, 2, 42]);
    expect(s).toEqual([35025560, 2557025916, 1872006711, 4147746105]);
    const [shuffled, after] = shuffle(
      seedRng('ffffffffffffffffffffffffffffffff'),
      [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    );
    expect(shuffled).toEqual([5, 8, 4, 7, 0, 1, 6, 3, 2, 9]);
    expect(after).toEqual([2291293065, 246435926, 592997190, 3634840943]);
  });

  it('exposes its version', () => {
    expect(RNG_VERSION).toBe(1);
  });

  it('rejects invalid seeds', () => {
    for (const bad of [
      'xyz',
      '0'.repeat(31),
      '0'.repeat(33),
      'g'.repeat(32),
      42 as unknown as string,
    ]) {
      expect(() => seedRng(bad)).toThrow(BoardwardenError);
      expect(codeOf(() => seedRng(bad))).toBe('invalid_seed');
    }
  });

  it('rejects the one seed that would give the all-zero state', () => {
    // fmix32(0) = 0, so each seed word is the negated salt.
    const salts = [0x9e3779b9, 0x7f4a7c15, 0xf39cc060, 0x5ced5bd3];
    const seed = salts.map((w) => ((0x100000000 - w) >>> 0).toString(16).padStart(8, '0')).join('');
    expect(() => seedRng(seed)).toThrow(/all-zero/);
    expect(codeOf(() => seedRng(seed))).toBe('invalid_seed');
  });

  it('rejects invalid bounds', () => {
    const s = seedRng('00112233445566778899aabbccddeeff');
    for (const n of [0, 1.5, 2 ** 32 + 1, -1, Number.NaN]) {
      expect(() => nextInt(s, n)).toThrow(BoardwardenError);
      expect(codeOf(() => nextInt(s, n))).toBe('invalid_bound');
    }
  });

  it('returns 0 for a bound of 1 and does not mutate the state', () => {
    const s = seedRng('00112233445566778899aabbccddeeff');
    const copy = [...s];
    expect(nextInt(s, 1)[0]).toBe(0);
    expect([...s]).toEqual(copy);
  });

  it('stays within the bound when many draws are rejected', () => {
    // With n = 2**31 + 1, about half of the raw outputs are rejected.
    let s = seedRng('00112233445566778899aabbccddeeff');
    for (let i = 0; i < 50; i++) {
      const [v, next] = nextInt(s, 2 ** 31 + 1);
      expect(v).toBeLessThan(2 ** 31 + 1);
      s = next;
    }
  });

  it('shuffle does not mutate its input', () => {
    const input = [1, 2, 3, 4, 5];
    const [out] = shuffle(seedRng('ffffffffffffffffffffffffffffffff'), input);
    expect(input).toEqual([1, 2, 3, 4, 5]);
    expect(out).not.toBe(input);
    expect([...out].sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it('shuffle handles empty and single-item arrays without drawing', () => {
    const s = seedRng('ffffffffffffffffffffffffffffffff');
    expect(shuffle(s, [])).toEqual([[], s]);
    expect(shuffle(s, ['a'])).toEqual([['a'], s]);
  });
});

describe('deriveSeed', () => {
  const seed = '00112233445566778899aabbccddeeff';

  // Pinned outputs: a change here changes every derived stream, so it needs a new RNG_VERSION.
  it('gives the same seeds as before for a given seed and label', () => {
    expect(deriveSeed(seed, 'label')).toBe('4c11b2516e8cac58264b9ff3f794382e');
    expect(deriveSeed(seed, '')).toBe('10ebc6fbecba6610bca17e65376de8f8');
    expect(deriveSeed('ffffffffffffffffffffffffffffffff', 'checkGame')).toBe(
      '34267191e557096aa377b210dfe704e3',
    );
  });

  it('returns 32 lowercase hexadecimal characters', () => {
    expect(deriveSeed(seed, 'label')).toMatch(/^[0-9a-f]{32}$/);
  });

  it('is deterministic', () => {
    expect(deriveSeed(seed, 'label')).toBe(deriveSeed(seed, 'label'));
  });

  it('gives 1000 distinct seeds for 1000 labels', () => {
    const seeds = new Set<string>();
    for (let i = 0; i < 1000; i++) seeds.add(deriveSeed(seed, `l${String(i)}`));
    expect(seeds.size).toBe(1000);
  });

  it('gives different results for different starting seeds', () => {
    expect(deriveSeed(seed, 'label')).not.toBe(
      deriveSeed('ffffffffffffffffffffffffffffffff', 'label'),
    );
  });

  it('produces a seed accepted by seedRng', () => {
    expect(() => seedRng(deriveSeed(seed, ''))).not.toThrow();
  });

  it('rejects an invalid seed', () => {
    expect(() => deriveSeed('xyz', 'label')).toThrow(BoardwardenError);
    expect(codeOf(() => deriveSeed('xyz', 'label'))).toBe('invalid_seed');
  });
});
