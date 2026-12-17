/**
 * @packageDocumentation
 * `@boardwarden/core/testing`: the verification kit. Run {@link checkGame}
 * or {@link assertGame} in a game's own tests to check that it keeps the
 * contract of `GameDefinition`, and record reference playthroughs with
 * {@link recordPlaythrough} to check with {@link assertPlaythrough} that
 * later versions still behave the same.
 */

export { assertGame, checkGame } from './check-game.js';
export type { CheckFailure, CheckName, CheckOptions, CheckReport } from './check-game.js';
export {
  PLAYTHROUGH_FORMAT,
  assertPlaythrough,
  checkPlaythrough,
  recordPlaythrough,
} from './playthrough.js';
export type {
  Playthrough,
  PlaythroughEntry,
  PlaythroughFailure,
  PlaythroughReport,
  PlaythroughStep,
  RecordSettings,
} from './playthrough.js';
