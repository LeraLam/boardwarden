import type { ClientMessage } from './protocol.js';

/** The format of a room id: 16 random bytes in base64url. */
export const ROOM_ID = /^[A-Za-z0-9_-]{22}$/;
/** The format of a seat token: 32 random bytes in base64url. */
export const TOKEN = /^[A-Za-z0-9_-]{43}$/;

type Obj = Record<string, unknown>;

function isObject(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** True when `o` has every key of `required` and no key outside `required` and `optional`. */
function hasExactly(
  o: Obj,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  if (!required.every((k) => Object.hasOwn(o, k))) return false;
  return Object.keys(o).every((k) => required.includes(k) || optional.includes(k));
}

/** A safe non-negative integer: a version, a proposal number. */
function index(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

function parseHello(o: Obj): ClientMessage | null {
  if (!hasExactly(o, ['type', 'room'], ['token', 'spectator', 'since'])) return null;
  const { room, token, spectator, since } = o;
  if (typeof room !== 'string' || !ROOM_ID.test(room)) return null;
  if (Object.hasOwn(o, 'token') && (typeof token !== 'string' || !TOKEN.test(token))) return null;
  if (Object.hasOwn(o, 'spectator') && spectator !== true) return null;
  if (Object.hasOwn(o, 'since') && !index(since)) return null;
  return {
    type: 'hello',
    room,
    ...(typeof token === 'string' ? { token } : {}),
    ...(spectator === true ? { spectator: true as const } : {}),
    ...(typeof since === 'number' ? { since } : {}),
  };
}

/**
 * Reads a client message from text. The check is a whitelist: exact keys, then types.
 * Returns a fresh object, or `null` for anything else (not JSON, unknown type, missing or extra
 * key, badly formed room, token or number). The size of the text is not checked here.
 * The `action` and `options` payloads are returned as received: the game checks them.
 *
 * @param text - The text received.
 * @returns The message, or `null` when the text is not a valid client message.
 */
export function parseClientMessage(text: string): ClientMessage | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(v)) return null;
  switch (v.type) {
    case 'hello':
      return parseHello(v);
    case 'action':
      return hasExactly(v, ['type', 'version', 'action']) && index(v.version)
        ? { type: 'action', version: v.version, action: v.action }
        : null;
    case 'undo':
      return hasExactly(v, ['type', 'version']) && index(v.version)
        ? { type: 'undo', version: v.version }
        : null;
    case 'options':
      return hasExactly(v, ['type', 'options']) ? { type: 'options', options: v.options } : null;
    case 'accept':
      return hasExactly(v, ['type', 'n']) && index(v.n) ? { type: 'accept', n: v.n } : null;
    case 'start':
    case 'rematch':
    case 'leave':
      return hasExactly(v, ['type']) ? { type: v.type } : null;
    case 'history':
      return hasExactly(v, ['type', 'from']) && index(v.from)
        ? { type: 'history', from: v.from }
        : null;
    default:
      return null;
  }
}
