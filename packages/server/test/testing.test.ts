import { assertGame } from '@boardwarden/core/testing';
import { describe, expect, it } from 'vitest';
import { systemClock } from '../src/index.js';
import { fakeClock, fakeConnection } from '../src/testing/index.js';
import { duel } from './fixtures/duel.js';

describe('fakeClock', () => {
  it('starts at the given time and fires timers in order of due time as it advances', () => {
    const clock = fakeClock(100);
    const fired: string[] = [];
    clock.setTimeout(() => fired.push('b'), 20);
    clock.setTimeout(() => {
      fired.push(`a@${String(clock.now())}`);
      clock.setTimeout(() => fired.push('c'), 5);
    }, 10);
    clock.setTimeout(() => fired.push('b2'), 20);
    expect(clock.pending()).toBe(3);
    clock.advance(9);
    expect(fired).toEqual([]);
    clock.advance(16);
    expect(fired).toEqual(['a@110', 'c', 'b', 'b2']);
    expect(clock.now()).toBe(125);
    expect(clock.pending()).toBe(0);
  });

  it('forgets a cleared timer, and treats a negative delay as zero', () => {
    const clock = fakeClock();
    expect(clock.now()).toBe(0);
    const fired: number[] = [];
    const handle = clock.setTimeout(() => fired.push(1), 10);
    clock.setTimeout(() => fired.push(2), -5);
    clock.clearTimeout(handle);
    clock.clearTimeout('not a handle');
    expect(clock.pending()).toBe(1);
    clock.advance(0);
    expect(fired).toEqual([2]);
  });

  it('tells how long until the next timer falls due, or null when none is armed', () => {
    const clock = fakeClock(100);
    expect(clock.nextDelay()).toBeNull();
    const later = clock.setTimeout(() => undefined, 30);
    clock.setTimeout(() => undefined, 50);
    expect(clock.nextDelay()).toBe(30);
    clock.advance(10);
    expect(clock.nextDelay()).toBe(20);
    clock.clearTimeout(later);
    expect(clock.nextDelay()).toBe(40);
    clock.advance(40);
    expect(clock.nextDelay()).toBeNull();
  });

  it('refuses to go back in time', () => {
    expect(() => {
      fakeClock().advance(-1);
    }).toThrow(RangeError);
  });
});

describe('fakeConnection', () => {
  it('records what it sends and the first close reason', () => {
    const connection = fakeConnection();
    expect(connection.address).toBe('127.0.0.1');
    expect(fakeConnection('10.0.0.1').address).toBe('10.0.0.1');
    connection.send({ type: 'error', code: 'bad_message', message: 'x' });
    connection.close('refused');
    connection.close('replaced');
    expect(connection.sent).toEqual([{ type: 'error', code: 'bad_message', message: 'x' }]);
    expect(connection.closedWith).toBe('refused');
  });
});

describe('systemClock', () => {
  it('reads the time and runs timers with the real clock', async () => {
    const before = Date.now();
    expect(systemClock.now()).toBeGreaterThanOrEqual(before);
    const fired = await new Promise<boolean>((resolve) => {
      const cleared = systemClock.setTimeout(() => {
        resolve(false);
      }, 0);
      systemClock.clearTimeout(cleared);
      systemClock.setTimeout(() => {
        resolve(true);
      }, 0);
    });
    expect(fired).toBe(true);
  });
});

describe('duel fixture', () => {
  it('keeps the game contract', () => {
    expect(() => {
      assertGame(duel);
    }).not.toThrow();
  });
});
