import { describe, expect, it } from 'vitest';
import { BoardwardenError } from '../src/errors.js';
import { seedRng } from '../src/rng.js';

describe('BoardwardenError', () => {
  const error = new BoardwardenError(
    'illegal_action',
    'Action not allowed',
    'Pick one of legalActions(state, seat).',
  );

  it('carries its code, hint and name', () => {
    expect(error.code).toBe('illegal_action');
    expect(error.hint).toBe('Pick one of legalActions(state, seat).');
    expect(error.name).toBe('BoardwardenError');
  });

  it('is an Error whose message ends with the hint', () => {
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain('Hint: Pick one of legalActions');
    expect(error.message.startsWith('Action not allowed')).toBe(true);
    expect(error.message.endsWith('Hint: Pick one of legalActions(state, seat).')).toBe(true);
  });

  it('is raised by the generator with a code', () => {
    let caught: unknown;
    try {
      seedRng('xyz');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(BoardwardenError);
    expect((caught as BoardwardenError).code).toBe('invalid_seed');
  });
});
