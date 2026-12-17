import { describe, expect, it } from 'vitest';
import { canonical, sameValue } from '../src/canonical.js';

describe('canonical', () => {
  it('ignores object key order, at any depth', () => {
    expect(canonical({ b: 1, a: [2, { d: 3, c: 4 }] })).toBe(
      canonical({ a: [2, { c: 4, d: 3 }], b: 1 }),
    );
  });

  it('keeps array order significant', () => {
    expect(canonical([1, 2])).not.toBe(canonical([2, 1]));
  });

  it('tells an undefined property from a missing one', () => {
    expect(canonical({ a: undefined })).not.toBe(canonical({}));
  });

  it('serialises primitives like JSON', () => {
    expect(canonical(1)).toBe('1');
    expect(canonical('a')).toBe('"a"');
    expect(canonical(null)).toBe('null');
    expect(canonical(true)).toBe('true');
    expect(canonical(undefined)).toBe('undefined');
  });
});

describe('sameValue', () => {
  it('is true for equal values written in another key order', () => {
    expect(sameValue({ x: 1, y: [1, 2] }, { y: [1, 2], x: 1 })).toBe(true);
  });

  it('is false for different values', () => {
    expect(sameValue({ x: 1 }, { x: 2 })).toBe(false);
    expect(sameValue([1, 2], [2, 1])).toBe(false);
  });
});
