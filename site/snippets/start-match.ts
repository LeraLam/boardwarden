import { startMatch } from '@boardwarden/core';
import { game } from './define-game.js';

// The seed is 32 hexadecimal characters. Keep it on the server, apart from the journal.
const seed = '00112233445566778899aabbccddeeff';

export const match = startMatch(game, { seed, seats: 2, options: undefined });
