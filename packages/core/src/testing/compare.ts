/**
 * Comparing values and writing them in messages, shared by the checks of the
 * verification kit (`checkGame` and `checkPlaythrough`).
 */

import { canonical, sameValue } from '../canonical.js';
import type { Viewer } from '../contract.js';

/** A value written for a message: canonical JSON, shortened. */
export function show(value: unknown): string {
  let text: string;
  try {
    text = canonical(value);
  } catch {
    text = String(value);
  }
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

/** A viewer written at the start of a sentence: `Seat 1` or `The spectator`. */
export function who(viewer: Viewer): string {
  return viewer === 'spectator' ? 'The spectator' : `Seat ${String(viewer)}`;
}

/** `.key` or `["key"]`, to extend a path. */
export function member(key: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The path of the first difference between two values that are not `sameValue`. */
export function difference(a: unknown, b: unknown, path: string): string {
  if (Array.isArray(a) && Array.isArray(b)) {
    const left: readonly unknown[] = a;
    const right: readonly unknown[] = b;
    if (left.length !== right.length) return `${path}.length`;
    for (let i = 0; i < left.length; i++) {
      if (!sameValue(left[i], right[i]))
        return difference(left[i], right[i], `${path}[${String(i)}]`);
    }
  } else if (isRecord(a) && isRecord(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    for (const key of keys) {
      // A key holding undefined on one side and absent on the other differs at that key.
      if (key in a !== key in b || !sameValue(a[key], b[key])) {
        return difference(a[key], b[key], `${path}${member(key)}`);
      }
    }
  }
  return path;
}
