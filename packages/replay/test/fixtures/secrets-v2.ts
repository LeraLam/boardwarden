import { defineGame } from '@boardwarden/core';
import { secrets } from '../../../server/test/fixtures/secrets.js';

/** `secrets` with the same rules, at version 2.0.0, exported as `game`. */
export const game = defineGame({ ...secrets, version: '2.0.0' });
