import type { Clock } from '../clock.js';

/** A simulated clock: time moves only when `advance` is called. */
export interface FakeClock extends Clock {
  /**
   * Moves time forward by `ms`, running every timer that falls due on the way, in order of due
   * time (then of arming), each at its own time. Timers armed meanwhile run too if they fall due.
   *
   * @throws RangeError when `ms` is negative.
   */
  advance(ms: number): void;
  /** How many timers are armed and not yet run or cleared. */
  pending(): number;
  /** How long until the next armed timer falls due, in milliseconds, or `null` when none is armed. */
  nextDelay(): number | null;
}

/**
 * A simulated clock starting at `start` milliseconds.
 *
 * @param start - The initial time, `0` by default.
 */
export function fakeClock(start = 0): FakeClock {
  let now = start;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + Math.max(0, ms), fn });
      return id;
    },
    clearTimeout: (handle) => {
      if (typeof handle === 'number') timers.delete(handle);
    },
    advance: (ms) => {
      if (ms < 0) throw new RangeError(`advance: ms must not be negative, got ${String(ms)}`);
      const target = now + ms;
      for (;;) {
        let due: [number, { at: number; fn: () => void }] | null = null;
        for (const entry of timers) {
          if (entry[1].at <= target && (due === null || entry[1].at < due[1].at)) due = entry;
        }
        if (due === null) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = target;
    },
    pending: () => timers.size,
    nextDelay: () => {
      let next: number | null = null;
      for (const { at } of timers.values()) if (next === null || at < next) next = at;
      return next === null ? null : next - now;
    },
  };
}
