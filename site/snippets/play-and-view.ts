import { play, viewOf } from '@boardwarden/core';
import { game } from './define-game.js';
import { match } from './start-match.js';

// Seat 0 adds 2. The referee returns a new match; the old one is untouched.
const next = play(game, match, 0, { type: 'add', n: 2 });

// What seat 1 sees: { total: 2, active: 1, winner: null }
export const view = viewOf(game, next, 1);
