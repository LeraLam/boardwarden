import { createHash, timingSafeEqual } from 'node:crypto';

/** A source of random bytes: `node:crypto` `randomBytes`, or a seeded one in tests. */
export type RandomBytes = (n: number) => Uint8Array;

/** A new room id: 16 random bytes in base64url (22 characters, see `ROOM_ID`). */
export function newRoomId(randomBytes: RandomBytes): string {
  return Buffer.from(randomBytes(16)).toString('base64url');
}

/** A new seat token: 32 random bytes (256 bits) in base64url (43 characters, see `TOKEN`). */
export function newToken(randomBytes: RandomBytes): string {
  return Buffer.from(randomBytes(32)).toString('base64url');
}

/** The SHA-256 hash of a token, in hexadecimal: the only form of a token the server keeps. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Whether `token` hashes to `tokenHash`, compared in constant time. */
export function tokenMatches(token: string, tokenHash: string): boolean {
  const a = Buffer.from(hashToken(token), 'hex');
  const b = Buffer.from(tokenHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A new match seed: 16 random bytes in hexadecimal (32 characters, as `seedRng` expects). */
export function newSeed(randomBytes: RandomBytes): string {
  return Buffer.from(randomBytes(16)).toString('hex');
}
