/**
 * @packageDocumentation
 * `@boardwarden/core`: a pure, zero-dependency core for turn-based board games.
 */

export { RNG_VERSION, deriveSeed, nextInt, seedRng, shuffle } from './rng.js';
export type { RngState } from './rng.js';
export { canonical, sameValue } from './canonical.js';
export { BoardwardenError } from './errors.js';
export type { ErrorCode } from './errors.js';
export { defineGame } from './contract.js';
export type {
  Expectation,
  GameDefinition,
  Outcome,
  Seat,
  SetupContext,
  Viewer,
} from './contract.js';
export { randomAction } from './bot.js';
export type { RandomPick } from './bot.js';
export { canUndo, committedState, play, startMatch, undo, viewOf } from './match.js';
export type { Match, MatchInit, ProvisionalEntry } from './match.js';
export { JOURNAL_FORMAT, journalHeader, rebuild } from './journal.js';
export type { JournalEntry, JournalHeader } from './journal.js';
