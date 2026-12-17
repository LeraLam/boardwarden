import { BoardwardenError } from '../errors.js';

// Temporary guards of the verification kit (internal, not exported by the package).
// While game code runs, the global sources of nondeterminism throw instead of answering.

/** A global function replaced while game code runs. */
interface Patch {
  readonly target: object;
  readonly key: string;
  /** How the function is named in error messages. */
  readonly label: string;
}

/** The functions to replace; `performance` is only patched where the runtime has it. */
function patches(): Patch[] {
  const list: Patch[] = [
    { target: Math, key: 'random', label: 'Math.random()' },
    { target: Date, key: 'now', label: 'Date.now()' },
  ];
  const perf = (globalThis as { readonly performance?: unknown }).performance;
  if (typeof perf === 'object' && perf !== null) {
    list.push({ target: perf, key: 'now', label: 'performance.now()' });
  }
  return list;
}

function forbidden(label: string): BoardwardenError {
  return new BoardwardenError(
    'nondeterminism',
    `${label} was called by game code.`,
    'Draw randomness from the generator stored in the state (seedRng, nextInt, shuffle) and never read a clock: game functions must be deterministic.',
  );
}

/**
 * Thrown when a guard cannot be installed: the runtime refuses to redefine one
 * of the functions (SES lockdown, `node --frozen-intrinsics`, a test setup that
 * locks it). It is an error of the environment, never of the game, so the kit
 * lets it escape instead of reporting it as a failed check.
 */
export class GuardsUnavailable extends BoardwardenError {
  constructor(label: string, cause: unknown) {
    super(
      'check_failed',
      `checkGame cannot install its guards: ${label} cannot be replaced (${cause instanceof Error ? cause.message : String(cause)}).`,
      'Run checkGame where Math.random, Date.now and performance.now can be redefined: not under SES lockdown or node --frozen-intrinsics, and without a test setup that locks them.',
    );
  }
}

/** A function replaced by this call, and what to put back. */
interface Installed {
  readonly patch: Patch;
  /** The own property found before patching, or `undefined` when the function lives on the prototype. */
  readonly original: PropertyDescriptor | undefined;
}

/**
 * Runs `body` with `Math.random`, `Date.now` and `performance.now` replaced
 * by functions that throw `BoardwardenError('nondeterminism')`, then puts the
 * original functions back, even when `body` throws.
 *
 * If `body` called one of them, `withGuards` throws that `nondeterminism`
 * error once `body` is done, even when `body` swallowed it or then threw
 * something else, so a game cannot hide the call.
 *
 * Calls may be nested: each call saves exactly what it found (an own
 * property, or none when the function lives on the prototype) and restores
 * only what it replaced. When a function cannot be replaced, the ones
 * already replaced are restored and {@link GuardsUnavailable} is thrown
 * without running `body`.
 *
 * @param body - The call into game code.
 * @returns What `body` returned.
 * @throws {GuardsUnavailable} when a function cannot be replaced.
 * @throws {BoardwardenError} `nondeterminism` when `body` called a forbidden function; otherwise any error thrown by `body`.
 */
export function withGuards<T>(body: () => T): T {
  const installed: Installed[] = [];
  let used: string | undefined;
  let outcome: { readonly value: T } | { readonly error: unknown };
  try {
    for (const patch of patches()) {
      const original = Object.getOwnPropertyDescriptor(patch.target, patch.key);
      try {
        Object.defineProperty(patch.target, patch.key, {
          configurable: true,
          enumerable: false,
          writable: true,
          value: () => {
            used ??= patch.label;
            throw forbidden(patch.label);
          },
        });
      } catch (error) {
        throw new GuardsUnavailable(patch.label, error);
      }
      installed.push({ patch, original });
    }
    outcome = { value: body() };
  } catch (error) {
    outcome = { error };
  } finally {
    for (const { patch, original } of installed.reverse()) {
      if (original === undefined) {
        Reflect.deleteProperty(patch.target, patch.key);
      } else {
        Object.defineProperty(patch.target, patch.key, original);
      }
    }
  }
  if (used !== undefined) throw forbidden(used);
  if ('error' in outcome) throw outcome.error;
  return outcome.value;
}
