import { describe, expect, it } from 'vitest';
import { difference } from '../src/testing/compare.js';

describe('difference', () => {
  it('names the key that holds undefined on one side and is absent on the other', () => {
    expect(difference({ a: 1, b: undefined }, { a: 1 }, 'view')).toBe('view.b');
    expect(difference({ a: 1 }, { a: 1, b: undefined }, 'view')).toBe('view.b');
    expect(difference({ x: { b: undefined } }, { x: {} }, 'view')).toBe('view.x.b');
  });

  it('names the first differing key, item or length', () => {
    expect(difference({ a: 1, b: 2 }, { a: 1, b: 3 }, 'v')).toBe('v.b');
    expect(difference({ 'odd key': 1 }, { 'odd key': 2 }, 'v')).toBe('v["odd key"]');
    expect(difference([1, [2, 3]], [1, [2, 4]], 'v')).toBe('v[1][1]');
    expect(difference([1], [1, 2], 'v')).toBe('v.length');
    expect(difference(1, 'one', 'v')).toBe('v');
  });
});
