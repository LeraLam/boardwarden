import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashToken, tokenMatches } from '../src/tokens.js';

describe('seat tokens', () => {
  it('hashes a token with SHA-256, in hexadecimal', () => {
    expect(hashToken('abc')).toBe(createHash('sha256').update('abc').digest('hex'));
  });

  it('matches a token against its hash only', () => {
    const hash = hashToken('a'.repeat(43));
    expect(tokenMatches('a'.repeat(43), hash)).toBe(true);
    expect(tokenMatches('b'.repeat(43), hash)).toBe(false);
    expect(tokenMatches('a'.repeat(43), hash.slice(0, 10))).toBe(false);
  });
});
