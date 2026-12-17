import { describe, expect, it } from 'vitest';
import { ERROR_TEXT, PROTOCOL_VERSION, parseClientMessage, ROOM_ID, TOKEN } from '../src/index.js';
import type { ProtocolErrorCode } from '../src/index.js';

const room = 'A'.repeat(22);
const token = 'b'.repeat(43);
const parse = (v: unknown): ReturnType<typeof parseClientMessage> =>
  parseClientMessage(JSON.stringify(v));

describe('parseClientMessage: accepted messages', () => {
  it('accepts hello, bare, with a token, as a spectator, and with since', () => {
    expect(parse({ type: 'hello', room })).toEqual({ type: 'hello', room });
    expect(parse({ type: 'hello', room, token })).toEqual({ type: 'hello', room, token });
    expect(parse({ type: 'hello', room, spectator: true })).toEqual({
      type: 'hello',
      room,
      spectator: true,
    });
    expect(parse({ type: 'hello', room, since: 3 })).toEqual({ type: 'hello', room, since: 3 });
    expect(parse({ type: 'hello', room, token, spectator: true, since: 0 })).toEqual({
      type: 'hello',
      room,
      token,
      spectator: true,
      since: 0,
    });
  });
  it('accepts every other message', () => {
    expect(parse({ type: 'action', version: 0, action: { type: 'add', n: 1 } })).toEqual({
      type: 'action',
      version: 0,
      action: { type: 'add', n: 1 },
    });
    expect(parse({ type: 'action', version: 2, action: null })).toEqual({
      type: 'action',
      version: 2,
      action: null,
    });
    expect(parse({ type: 'undo', version: 4 })).toEqual({ type: 'undo', version: 4 });
    expect(parse({ type: 'options', options: { rounds: 3 } })).toEqual({
      type: 'options',
      options: { rounds: 3 },
    });
    expect(parse({ type: 'accept', n: 1 })).toEqual({ type: 'accept', n: 1 });
    expect(parse({ type: 'start' })).toEqual({ type: 'start' });
    expect(parse({ type: 'rematch' })).toEqual({ type: 'rematch' });
    expect(parse({ type: 'leave' })).toEqual({ type: 'leave' });
    expect(parse({ type: 'history', from: 0 })).toEqual({ type: 'history', from: 0 });
  });
  it('returns the action as an own __proto__ property without polluting prototypes', () => {
    const msg = parseClientMessage(
      '{"type":"action","version":0,"action":{"__proto__":{"polluted":true}}}',
    );
    expect(msg).not.toBeNull();
    if (msg?.type !== 'action') throw new Error('expected an action message');
    const action = msg.action as Record<string, unknown>;
    expect(Object.hasOwn(action, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(action)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('parseClientMessage: rejected messages', () => {
  it('rejects text that is not a JSON object', () => {
    for (const text of [
      'not json',
      '',
      'null',
      '[]',
      '[{"type":"start"}]',
      '42',
      '"start"',
      'true',
    ]) {
      expect(parseClientMessage(text)).toBeNull();
    }
  });
  it('rejects an unknown or malformed type', () => {
    expect(parse({ type: 'dance' })).toBeNull();
    expect(parse({})).toBeNull();
    expect(parse({ type: 7 })).toBeNull();
    expect(parse({ type: 'welcome' })).toBeNull();
  });
  it('rejects an extra key', () => {
    expect(parse({ type: 'start', x: 1 })).toBeNull();
    expect(parse({ type: 'rematch', x: 1 })).toBeNull();
    expect(parse({ type: 'leave', x: 1 })).toBeNull();
    expect(parse({ type: 'hello', room, x: 1 })).toBeNull();
    expect(parse({ type: 'action', version: 0, action: 1, x: 1 })).toBeNull();
    expect(parse({ type: 'undo', version: 0, x: 1 })).toBeNull();
    expect(parse({ type: 'options', options: 1, x: 1 })).toBeNull();
    expect(parse({ type: 'accept', n: 1, x: 1 })).toBeNull();
    expect(parse({ type: 'history', from: 0, x: 1 })).toBeNull();
  });
  it('rejects a missing key', () => {
    expect(parse({ type: 'hello' })).toBeNull();
    expect(parse({ type: 'action', version: 0 })).toBeNull();
    expect(parse({ type: 'action', action: {} })).toBeNull();
    expect(parse({ type: 'undo' })).toBeNull();
    expect(parse({ type: 'options' })).toBeNull();
    expect(parse({ type: 'accept' })).toBeNull();
    expect(parse({ type: 'history' })).toBeNull();
  });
  it('rejects a badly formed room or token', () => {
    expect(parse({ type: 'hello', room: 'A'.repeat(21) })).toBeNull();
    expect(parse({ type: 'hello', room: 'A'.repeat(23) })).toBeNull();
    expect(parse({ type: 'hello', room: `${'A'.repeat(21)}/` })).toBeNull();
    expect(parse({ type: 'hello', room: 22 })).toBeNull();
    expect(parse({ type: 'hello', room, token: 'b'.repeat(42) })).toBeNull();
    expect(parse({ type: 'hello', room, token: 'b'.repeat(44) })).toBeNull();
    expect(parse({ type: 'hello', room, token: 5 })).toBeNull();
  });
  it('rejects spectator unless it is true', () => {
    expect(parse({ type: 'hello', room, spectator: false })).toBeNull();
    expect(parse({ type: 'hello', room, spectator: 'true' })).toBeNull();
  });
  it('rejects a version, since or from that is not a safe non-negative integer', () => {
    for (const bad of [-1, 1.5, 1e20, '1', null, true]) {
      expect(parse({ type: 'action', version: bad, action: {} })).toBeNull();
      expect(parse({ type: 'undo', version: bad })).toBeNull();
      expect(parse({ type: 'hello', room, since: bad })).toBeNull();
      expect(parse({ type: 'history', from: bad })).toBeNull();
      expect(parse({ type: 'accept', n: bad })).toBeNull();
    }
  });
});

describe('formats and error texts', () => {
  it('names the protocol version', () => {
    expect(PROTOCOL_VERSION).toBe(1);
  });
  it('checks ids and tokens by their exact length', () => {
    expect(ROOM_ID.test(room)).toBe(true);
    expect(ROOM_ID.test(token)).toBe(false);
    expect(TOKEN.test(token)).toBe(true);
    expect(TOKEN.test(room)).toBe(false);
  });
  it('has a fixed, non-empty sentence for every code, with no brace and no file path', () => {
    const codes = Object.keys(ERROR_TEXT) as ProtocolErrorCode[];
    expect(codes).toHaveLength(22);
    for (const code of codes) {
      const text = ERROR_TEXT[code];
      expect(text.length).toBeGreaterThan(0);
      expect(text).not.toMatch(/[{}]/);
      expect(text).not.toMatch(/[\\/]|\.(?:ts|js|json|jsonl)\b/);
    }
  });
  it('tells a client of a restart to reconnect and send again', () => {
    expect(ERROR_TEXT.stopping).toMatch(/restart/i);
    expect(ERROR_TEXT.stopping).toMatch(/reconnect/i);
    expect(ERROR_TEXT.stopping).toMatch(/again/i);
  });
});
