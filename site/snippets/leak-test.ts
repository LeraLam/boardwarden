import { assertGame } from '@boardwarden/core/testing';
import { it } from 'vitest';
import { game } from './define-game.js';

// A game with hidden information also declares scramble(state, viewer, seed):
// the kit compares what each seat sees on the real state and on a scrambled one.
it('leaks nothing to any seat', () => {
  assertGame(game);
});
