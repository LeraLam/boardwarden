/** `JSON.stringify` typed honestly: it returns `undefined` for `undefined`, functions and symbols. */
const stringify: (value: unknown) => string | undefined = JSON.stringify;

/**
 * Serialises a value to a string in which object keys are sorted, so that two
 * values that differ only by key order give the same string.
 *
 * Arrays keep their order. Primitives are written as by `JSON.stringify`, and
 * `undefined` (which `JSON.stringify` cannot write) as `'undefined'`, so that
 * `{ a: undefined }` and `{}` stay different.
 *
 * @param value - Any JSON-like value.
 * @returns The canonical string of `value`.
 */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    const fields = Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`);
    return `{${fields.join(',')}}`;
  }
  return stringify(value) ?? 'undefined';
}

/**
 * Compares two values structurally, ignoring object key order.
 *
 * @param a - First value.
 * @param b - Second value.
 * @returns `true` when `canonical(a) === canonical(b)`.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}
