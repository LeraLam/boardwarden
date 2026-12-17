/**
 * Time, as the runtime sees it: it reads the time and arms timers only through this interface,
 * so that tests can drive it with a simulated clock (`fakeClock` of `@boardwarden/server/testing`).
 */
export interface Clock {
  /** The current time, in milliseconds since the epoch. */
  now(): number;
  /** Runs `fn` once, `ms` milliseconds from now, and returns a handle for `clearTimeout`. */
  setTimeout(fn: () => void, ms: number): unknown;
  /** Cancels a timer armed by `setTimeout`. An unknown or already fired handle is ignored. */
  clearTimeout(handle: unknown): void;
}

/**
 * The real clock: `Date.now` and the timers of Node.js. Its timers do not keep the process
 * alive (`unref`).
 */
export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
  clearTimeout: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};
