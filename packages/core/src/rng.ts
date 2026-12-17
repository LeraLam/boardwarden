import { BoardwardenError } from './errors.js';

// Seeded generator: xoshiro128**, 128-bit state held as four unsigned 32-bit words.
// Every function is pure: the received state is never modified, the next state is returned.

/**
 * Generator state: four unsigned 32-bit words, never all zero.
 * It is plain data, so it can live inside a JSON game state.
 */
export type RngState = readonly [number, number, number, number];

/**
 * Version of the generator algorithm. Any change to the draws produced by
 * {@link seedRng}, {@link nextInt}, {@link shuffle} or {@link deriveSeed}
 * must bump this number.
 */
export const RNG_VERSION = 1;

const HEX32 = /^[0-9a-f]{32}$/i;
/** Constants added to each seed word before mixing, so that close seeds diverge. */
const SALT: RngState = [0x9e3779b9, 0x7f4a7c15, 0xf39cc060, 0x5ced5bd3];
/** Outputs discarded after initialisation. */
const WARMUP = 8;
/** FNV-1a 32-bit offset basis and prime. */
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

const rotl = (x: number, k: number): number => ((x << k) | (x >>> (32 - k))) >>> 0;

/** MurmurHash3 finaliser: a bijection on 32 bits, so no seed entropy is lost. */
function fmix32(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** One xoshiro128** step: the 32-bit unsigned output and the next state. */
function step(s: RngState): [number, RngState] {
  const [s0, s1, s2, s3] = s;
  const out = Math.imul(rotl(Math.imul(s1, 5) >>> 0, 7), 9) >>> 0;
  const t = (s1 << 9) >>> 0;
  let a2 = (s2 ^ s0) >>> 0;
  let a3 = (s3 ^ s1) >>> 0;
  const a1 = (s1 ^ a2) >>> 0;
  const a0 = (s0 ^ a3) >>> 0;
  a2 = (a2 ^ t) >>> 0;
  a3 = rotl(a3, 11);
  return [out, [a0, a1, a2, a3]];
}

/**
 * Builds the initial state from a 128-bit seed written as 32 hexadecimal characters.
 *
 * @param seed - 32 hexadecimal characters (case-insensitive).
 * @throws BoardwardenError with code `invalid_seed` if the seed is not 32 hexadecimal characters.
 */
export function seedRng(seed: string): RngState {
  if (typeof seed !== 'string' || !HEX32.test(seed)) {
    throw new BoardwardenError(
      'invalid_seed',
      'Invalid seed: expected 32 hexadecimal characters',
      'Pass a string of exactly 32 characters from 0-9 and a-f, for example "00112233445566778899aabbccddeeff".',
    );
  }
  const word = (i: 0 | 1 | 2 | 3): number =>
    fmix32((parseInt(seed.slice(i * 8, i * 8 + 8), 16) + SALT[i]) >>> 0);
  let s: RngState = [word(0), word(1), word(2), word(3)];
  // Only one seed in 2^128 would give the all-zero state, which xoshiro cannot leave.
  if (s.every((w) => w === 0)) {
    throw new BoardwardenError(
      'invalid_seed',
      'Invalid seed: it produces the all-zero state',
      'Pass any other 32-character hexadecimal seed; only one seed in 2^128 is affected.',
    );
  }
  for (let i = 0; i < WARMUP; i++) s = step(s)[1];
  return s;
}

/**
 * Draws a uniform integer in `[0, n)` without modulo bias: draws at or above
 * the last multiple of `n` are rejected.
 *
 * @param state - Current generator state (left untouched).
 * @param n - Exclusive upper bound, an integer with `1 <= n <= 2**32`.
 * @returns The drawn integer and the next state.
 * @throws BoardwardenError with code `invalid_bound` if `n` is not an integer in `[1, 2**32]`.
 */
export function nextInt(state: RngState, n: number): readonly [number, RngState] {
  if (!Number.isInteger(n) || n < 1 || n > 2 ** 32) {
    throw new BoardwardenError(
      'invalid_bound',
      `Invalid bound: ${String(n)}`,
      'Pass an integer n with 1 <= n <= 2**32, for example the number of items to choose from.',
    );
  }
  const limit = Math.floor(2 ** 32 / n) * n;
  let current = state;
  for (;;) {
    const [u, next] = step(current);
    current = next;
    if (u < limit) return [u % n, current];
  }
}

/**
 * Fisher-Yates shuffle.
 *
 * @param state - Current generator state (left untouched).
 * @param items - Items to shuffle; the array is not modified.
 * @returns A new shuffled array and the next state.
 */
export function shuffle<T>(state: RngState, items: readonly T[]): readonly [T[], RngState] {
  const out = items.slice();
  let current = state;
  for (let i = out.length - 1; i > 0; i--) {
    const [j, next] = nextInt(current, i + 1);
    current = next;
    const tmp = out[i] as T;
    out[i] = out[j] as T;
    out[j] = tmp;
  }
  return [out, current];
}

/**
 * Derives a new seed from a seed and a label, so that independent random
 * streams can be obtained from one game seed.
 *
 * The label is hashed with FNV-1a (32 bits, over its UTF-16 code units). The
 * hash, rotated by a different multiple of 8 bits for each word, is XORed into
 * the state of `seedRng(seed)`, and the low bit of the last word is set,
 * which makes the all-zero state impossible. The four outputs of the generator
 * from that state are then written as 8 lowercase hexadecimal characters each.
 *
 * @param seed - 32 hexadecimal characters.
 * @param label - Any string naming the stream.
 * @returns A new seed of 32 lowercase hexadecimal characters.
 * @throws BoardwardenError with code `invalid_seed` if `seed` is not 32 hexadecimal characters.
 */
export function deriveSeed(seed: string, label: string): string {
  const base = seedRng(seed);
  let h = FNV_OFFSET;
  for (let i = 0; i < label.length; i++) {
    h = Math.imul(h ^ label.charCodeAt(i), FNV_PRIME) >>> 0;
  }
  const [b0, b1, b2, b3] = base;
  // Setting the low bit of the last word makes the all-zero state impossible.
  let state: RngState = [
    (b0 ^ h) >>> 0,
    (b1 ^ rotl(h, 8)) >>> 0,
    (b2 ^ rotl(h, 16)) >>> 0,
    ((b3 ^ rotl(h, 24)) | 1) >>> 0,
  ];
  let hex = '';
  for (let i = 0; i < 4; i++) {
    const [out, next] = step(state);
    state = next;
    hex += out.toString(16).padStart(8, '0');
  }
  return hex;
}
