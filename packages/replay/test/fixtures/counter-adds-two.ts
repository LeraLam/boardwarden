import { defineGame } from '@boardwarden/core';
import { counter } from '../../../core/test/fixtures/counter.js';

/** `counter` at version 1.1.0, where adding 1 adds 2, exported as `game`. */
export const game = defineGame({
  ...counter,
  version: '1.1.0',
  apply: (state, seat, action) =>
    counter.apply(state, seat, action.type === 'add' ? { type: 'add', n: 2 } : action),
});
