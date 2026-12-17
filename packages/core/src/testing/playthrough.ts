import { randomAction } from '../bot.js';
import { sameValue } from '../canonical.js';
import type { Expectation, GameDefinition, Outcome, Seat, Viewer } from '../contract.js';
import { BoardwardenError } from '../errors.js';
import type { ErrorCode } from '../errors.js';
import { mismatch } from '../journal.js';
import { play, startMatch, undo, viewOf } from '../match.js';
import type { Match } from '../match.js';
import { RNG_VERSION, deriveSeed, seedRng } from '../rng.js';
import { difference, show, who } from './compare.js';

/**
 * The only playthrough format this version reads and writes. A
 * {@link Playthrough} carries it so that a future, incompatible format can be
 * told apart and refused.
 */
export const PLAYTHROUGH_FORMAT = 1;
/** `JSON.stringify` typed honestly: it returns `undefined` for `undefined`. */
const stringify: (value: unknown) => string | undefined = JSON.stringify;
const DEFAULT_MAX_STEPS = 10_000;
/** The codes with which the referee refuses an action or an undo: a recorded entry it no longer accepts. */
const REFUSALS: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'illegal_action',
  'not_awaited',
  'nothing_to_undo',
  'game_over',
]);
const RECORD_AGAIN =
  'If the new behaviour is intended, record the playthrough again with recordPlaythrough.';

/**
 * What led to a step of a {@link Playthrough}: an action played, or an undo.
 * Same shape as an entry of `CheckFailure.trail`.
 *
 * @typeParam A - Game action.
 */
export type PlaythroughEntry<A> =
  | {
      /** The seat that played. */
      readonly seat: Seat;
      /** The action it played. */
      readonly action: A;
    }
  | {
      /** The seat that took its last provisional action back. */
      readonly seat: Seat;
      /** Marks an undo entry. */
      readonly undo: true;
    };

/**
 * What every viewer could observe at one step of a {@link Playthrough}.
 *
 * @typeParam A - Game action.
 * @typeParam V - What a viewer sees.
 */
export interface PlaythroughStep<A, V> {
  /** The action or undo that led to this step; absent at step 0, the initial state. */
  readonly entry?: PlaythroughEntry<A>;
  /**
   * The view of every viewer, `viewOf(game, match, viewer)` in its JSON form:
   * one key per seat (`"0"`, `"1"`, ...) and `"spectator"`.
   */
  readonly views: Readonly<Record<string, V>>;
  /** `game.awaiting(state)` at this step, in its JSON form. */
  readonly awaiting: readonly Expectation[];
  /** `game.result(state)` at this step, in its JSON form. */
  readonly result: Outcome;
}

/**
 * A reference playthrough: a whole match recorded step by step, with what
 * each seat and the spectator saw, who was awaited and the result. Meant to
 * be stored as JSON next to a game's tests and checked again with
 * {@link checkPlaythrough} after every change of the rules or the library.
 *
 * Observations (views, `awaiting`, `result`) and options are stored in their
 * JSON form, as `JSON.parse(JSON.stringify(value))` gives them, which is what
 * a client receives: a key holding `undefined` is left out, for example. A
 * playthrough therefore reads back from JSON unchanged, as long as the
 * recorded actions are pure JSON.
 *
 * The full state is never recorded: a game may change how it stores its
 * state without breaking its playthroughs, as long as nobody sees a
 * difference.
 *
 * **Never record a playthrough with the seed of a real match.** The seed is
 * stored in clear so that the playthrough can be replayed, and the views of
 * every seat are stored too: a playthrough reveals every hidden card of its
 * match. Use a seed made for the test.
 *
 * @typeParam A - Game action.
 * @typeParam V - What a viewer sees.
 * @typeParam O - Game options.
 */
export interface Playthrough<A, V, O> {
  /** Playthrough format, always {@link PLAYTHROUGH_FORMAT}. */
  readonly format: typeof PLAYTHROUGH_FORMAT;
  /** Name of the game (`game.name`). */
  readonly game: string;
  /** Version of the game rules (`game.version`) at recording time; for information, never checked. */
  readonly gameVersion: string;
  /** Version of the random generator (`RNG_VERSION`) at recording time. */
  readonly rngVersion: number;
  /** Seed of the match, 32 hexadecimal characters. Never the seed of a real match. */
  readonly seed: string;
  /** Number of seats of the match. */
  readonly seats: number;
  /**
   * The options the match was started with, in their JSON form. The key is
   * absent when the options are `undefined` (a game without `parseOptions`),
   * as in the JSON text; replaying then starts the match with `undefined`.
   */
  readonly options: O;
  /** Every step, the initial state first. */
  readonly steps: readonly PlaythroughStep<A, V>[];
}

/**
 * Settings of {@link recordPlaythrough}.
 *
 * @typeParam A - Game action.
 * @typeParam O - Game options.
 */
export interface RecordSettings<A, O> {
  /** Seed of the match, 32 hexadecimal characters. Never the seed of a real match: it is stored in the playthrough. */
  readonly seed: string;
  /** Number of seats, within the game's `seats` bounds. */
  readonly seats: number;
  /** Options of the match. Default: `game.parseOptions(undefined, seats)`, or `undefined` when the game has no `parseOptions`. */
  readonly options?: O;
  /** The actions and undos to play, in order. Default: let a random bot play (see {@link recordPlaythrough}). */
  readonly trail?: readonly PlaythroughEntry<A>[];
  /** Seed of the bot's generator, 32 hexadecimal characters; ignored with a `trail`. Default: `deriveSeed(seed, 'bot')`. */
  readonly botSeed?: string;
  /** Number of bot actions after which recording stops, a whole number (`0` allowed); ignored with a `trail`. Default `10000`. */
  readonly maxSteps?: number;
}

/**
 * The first step where a replay differs from its {@link Playthrough}.
 * `what` names what differs: the step's recorded entry, which the current
 * game refuses, or an observation; for a view, `viewer` names who sees it.
 */
export type PlaythroughFailure =
  | {
      /** The replay differs. */
      readonly ok: false;
      /** Index of the first step that differs in `steps` (0 is the initial state). */
      readonly step: number;
      /** A view differs. */
      readonly what: 'view';
      /** The seat or spectator whose view differs (the first one, seats in order, then the spectator). */
      readonly viewer: Viewer;
      /** What differs, naming the viewer and the path of the first difference. */
      readonly message: string;
      /** What to fix, naming the contract function involved. */
      readonly hint: string;
    }
  | {
      /** The replay differs. */
      readonly ok: false;
      /** Index of the first step that differs in `steps` (0 is the initial state). */
      readonly step: number;
      /**
       * - `entry`: the referee refuses the step's recorded action or undo
       *   (`illegal_action`, `not_awaited`, `nothing_to_undo`, `game_over`):
       *   the current game no longer accepts what was recorded.
       * - `awaiting` or `result`: that observation differs (checked after
       *   the views, in this order).
       */
      readonly what: 'entry' | 'awaiting' | 'result';
      /** What differs: the step, the entry and the referee's error code, or the path of the first difference. */
      readonly message: string;
      /** What to fix, naming the contract function involved. */
      readonly hint: string;
    };

/** What {@link checkPlaythrough} found: `{ ok: true }`, or the first difference. */
export type PlaythroughReport =
  | {
      /** The replay matches the playthrough at every step. */
      readonly ok: true;
    }
  | PlaythroughFailure;

/** Every viewer of a `seats`-seat match: the seats in order, then the spectator. */
function viewers(seats: number): Viewer[] {
  return [...Array.from({ length: seats }, (_, seat) => seat), 'spectator'];
}

/**
 * `value` in its JSON form, as a client receives it: written with
 * `JSON.stringify` and read back. `undefined` stays `undefined`.
 */
function asJson<T>(value: T): T {
  const text = stringify(value);
  return text === undefined ? (undefined as T) : (JSON.parse(text) as T);
}

/** What every viewer observes of `match` now, in its JSON form. */
function observe<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  match: Match<S, A, O>,
  entry?: PlaythroughEntry<A>,
): PlaythroughStep<A, V> {
  const views: Record<string, V> = {};
  for (const viewer of viewers(match.init.seats)) {
    views[String(viewer)] = asJson(viewOf(game, match, viewer));
  }
  const step = {
    views,
    awaiting: asJson(game.awaiting(match.state)),
    result: asJson(game.result(match.state)),
  };
  return entry === undefined ? step : { entry, ...step };
}

/** Plays or undoes one entry with the referee. */
function applyEntry<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  match: Match<S, A, O>,
  entry: PlaythroughEntry<A>,
): Match<S, A, O> {
  return 'undo' in entry
    ? undo(game, match, entry.seat)
    : play(game, match, entry.seat, entry.action);
}

/** The options to record with when the caller gives none. */
function defaultOptions<S, A, V, O>(game: GameDefinition<S, A, V, O>, seats: number): O {
  return game.parseOptions === undefined ? (undefined as O) : game.parseOptions(undefined, seats);
}

/**
 * Records a reference playthrough of `game`: starts a match, plays it, and
 * records what every viewer observes at every step (see {@link Playthrough}).
 *
 * With a `trail`, plays its entries in order with `play` and `undo`. Without
 * one, a bot plays: at every step, {@link randomAction} picks an action for
 * the first seat listed by `awaiting`, from a generator seeded with
 * `seedRng(botSeed)` (by default `botSeed` is `deriveSeed(seed, 'bot')`, so
 * the match seed alone fixes the playthrough). The bot never undoes. It stops
 * when the game is over, when a running game awaits nobody, or after
 * `maxSteps` actions.
 *
 * **Never pass the seed of a real match:** it is stored in the playthrough,
 * next to the views of every seat.
 *
 * @param game - The game.
 * @param settings - Seed, seats, options, and the trail or the bot settings; see {@link RecordSettings}.
 * @returns The playthrough, with its observations and options in their JSON form (see {@link Playthrough}).
 * @throws {BoardwardenError} `invalid_options` when `maxSteps` is not a whole number; the errors of `startMatch` (`invalid_seats`, `invalid_seed`); the errors of `play` and `undo` for a trail entry the referee refuses; the errors of `randomAction` for the bot.
 */
export function recordPlaythrough<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  settings: RecordSettings<A, O>,
): Playthrough<A, V, O> {
  const maxSteps = settings.maxSteps ?? DEFAULT_MAX_STEPS;
  if (!Number.isInteger(maxSteps) || maxSteps < 0) {
    throw new BoardwardenError(
      'invalid_options',
      `Invalid recordPlaythrough setting: maxSteps is ${show(maxSteps)}.`,
      'Pass maxSteps as a whole number, 0 or more, or leave it out for the default.',
    );
  }
  const { seed, seats } = settings;
  const options = settings.options !== undefined ? settings.options : defaultOptions(game, seats);
  let match = startMatch(game, { seed, seats, options });
  let latest = observe(game, match);
  const steps = [latest];
  const record = (entry: PlaythroughEntry<A>): void => {
    match = applyEntry(game, match, entry);
    latest = observe(game, match, entry);
    steps.push(latest);
  };
  if (settings.trail !== undefined) {
    for (const entry of settings.trail) record(entry);
  } else {
    let rng = seedRng(settings.botSeed ?? deriveSeed(seed, 'bot'));
    while (steps.length <= maxSteps && latest.result.status === 'playing') {
      const seat = latest.awaiting[0]?.seat;
      if (seat === undefined) break;
      const pick = randomAction(game, match, seat, rng);
      rng = pick.rng;
      record({ seat, action: pick.action });
    }
  }
  const header = {
    format: PLAYTHROUGH_FORMAT,
    game: game.name,
    gameVersion: game.version,
    rngVersion: RNG_VERSION,
    seed,
    seats,
  };
  const stored = asJson(options);
  // Like JSON.stringify, leave the key out for undefined options, so that the playthrough reads back unchanged.
  return (
    stored === undefined ? { ...header, steps } : { ...header, options: stored, steps }
  ) as Playthrough<A, V, O>;
}

/** Checks what must match before replaying; throws `journal_mismatch` naming the field. */
function checkHeader<A, V, O>(name: string, playthrough: Playthrough<A, V, O>): void {
  if ((playthrough.format as number) !== PLAYTHROUGH_FORMAT) {
    throw mismatch(
      `Unknown playthrough format ${String(playthrough.format)}; expected ${String(PLAYTHROUGH_FORMAT)}.`,
      'playthrough.format',
      'use a library version that reads this format.',
    );
  }
  if (playthrough.game !== name) {
    throw mismatch(
      `Playthrough is for game "${playthrough.game}", not "${name}".`,
      'playthrough.game',
      'pass the game definition the playthrough was recorded with.',
    );
  }
  if (playthrough.rngVersion !== RNG_VERSION) {
    throw mismatch(
      `Playthrough was recorded with RNG version ${String(playthrough.rngVersion)}, not ${String(RNG_VERSION)}.`,
      'playthrough.rngVersion',
      'the same seed now gives other random draws; record the playthrough again with recordPlaythrough.',
    );
  }
  if (playthrough.steps.length === 0) {
    throw mismatch(
      'Playthrough has no steps.',
      'playthrough.steps',
      'a playthrough starts with the step of the initial state; record it again with recordPlaythrough.',
    );
  }
}

/** A recorded entry written for a message: `seat 0 played {...}` or `seat 0 undid its last action`. */
function entryName<A>(entry: PlaythroughEntry<A>): string {
  const what = 'undo' in entry ? 'undid its last action' : `played ${show(entry.action)}`;
  return `seat ${String(entry.seat)} ${what}`;
}

/**
 * Replays the entry of step `index` (1 or more): the next match, or an
 * `entry` failure when the referee refuses it (`illegal_action`,
 * `not_awaited`, `nothing_to_undo`, `game_over`). A step without entry throws
 * `journal_mismatch` naming the step. Any other error, such as one thrown by
 * game code (a `BoardwardenError` included), goes through untouched.
 */
function replayStep<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  match: Match<S, A, O>,
  step: PlaythroughStep<A, V>,
  index: number,
): Match<S, A, O> | PlaythroughFailure {
  const { entry } = step;
  const where = `step ${String(index)}`;
  if (entry === undefined) {
    throw mismatch(
      `Playthrough ${where} has no entry.`,
      where,
      'every step after the first records the action or undo that led to it; record the playthrough again with recordPlaythrough.',
    );
  }
  try {
    return applyEntry(game, match, entry);
  } catch (error) {
    if (!(error instanceof BoardwardenError) || !REFUSALS.has(error.code)) throw error;
    return {
      ok: false,
      step: index,
      what: 'entry',
      message: `The referee refuses the entry of step ${String(index)}, ${entryName(entry)} (${error.code}: ${error.message.replace(/\nHint:[\s\S]*$/, '')}).`,
      hint: `The current game no longer accepts this recorded ${'undo' in entry ? 'undo' : 'action'}: legalActions, awaiting, isUndoable or result now decide otherwise. ${RECORD_AGAIN}`,
    };
  }
}

/** Where a step is, written for a message: `at step 3 (after seat 0 played {...})`. */
function stepName<A>(index: number, entry: PlaythroughEntry<A> | undefined): string {
  if (entry === undefined) return `at step ${String(index)} (the initial state)`;
  return `at step ${String(index)} (after ${entryName(entry)})`;
}

/**
 * The first observation of `step` that the replayed `match` does not
 * reproduce, both compared in their JSON form.
 */
function compareStep<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  match: Match<S, A, O>,
  step: PlaythroughStep<A, V>,
  index: number,
): PlaythroughFailure | undefined {
  const at = stepName(index, step.entry);
  for (const viewer of viewers(match.init.seats)) {
    const recorded = asJson(step.views[String(viewer)]);
    const seen = asJson(viewOf(game, match, viewer));
    if (!sameValue(recorded, seen)) {
      return {
        ok: false,
        step: index,
        what: 'view',
        viewer,
        message: `${who(viewer)} does not see what was recorded ${at} (first difference at ${difference(recorded, seen, 'view')}).`,
        hint: `Fix viewFor, or setup and apply if the state they build changed, so that ${who(viewer).toLowerCase()} sees what was recorded. ${RECORD_AGAIN}`,
      };
    }
  }
  const awaiting = asJson(game.awaiting(match.state));
  if (!sameValue(asJson(step.awaiting), awaiting)) {
    return {
      ok: false,
      step: index,
      what: 'awaiting',
      message: `awaiting(state) does not list what was recorded ${at} (first difference at ${difference(asJson(step.awaiting), awaiting, 'awaiting')}).`,
      hint: `Fix awaiting, or setup and apply if the state they build changed. ${RECORD_AGAIN}`,
    };
  }
  const result = asJson(game.result(match.state));
  if (!sameValue(asJson(step.result), result)) {
    return {
      ok: false,
      step: index,
      what: 'result',
      message: `result(state) does not give the outcome recorded ${at} (first difference at ${difference(asJson(step.result), result, 'result')}).`,
      hint: `Fix result, or setup and apply if the state they build changed. ${RECORD_AGAIN}`,
    };
  }
  return undefined;
}

/**
 * Replays a {@link Playthrough} and checks that every viewer observes exactly
 * what was recorded.
 *
 * Starts the match with `startMatch` from the playthrough's seed, seats and
 * options, then replays each step's entry with `play` or `undo`; an entry
 * that the referee refuses (`illegal_action`, `not_awaited`,
 * `nothing_to_undo`, `game_over`) is a difference (`what: 'entry'`): the
 * current game no longer accepts what was recorded. At every step, the
 * initial state included, compares in this order: the view of each seat
 * then of the spectator (`viewOf`), `awaiting` and `result`; the full state
 * is never compared. Both sides are compared in their JSON form, what a
 * client receives (a key holding `undefined` counts as absent), with
 * `sameValue` (key order does not matter). Stops at the first difference.
 *
 * The playthrough must be for this game (`game`), in format
 * {@link PLAYTHROUGH_FORMAT}, and recorded with this `RNG_VERSION`. A
 * different `gameVersion` is accepted: the point is to show that new rules
 * still behave the same.
 *
 * @param game - The game, in its current version.
 * @param playthrough - The playthrough, for example read back from a JSON file.
 * @returns `{ ok: true }`, or the first difference; see {@link PlaythroughReport}.
 * @throws {BoardwardenError} `journal_mismatch` when `format`, `rngVersion` or `game` does not fit, or when the playthrough is malformed (no steps, or a step after the first without entry); the hint names the field or the step, such as `playthrough.game` or `step 3`. The errors of `startMatch` for an invalid seed or seat count. Whatever game code throws is not caught.
 */
export function checkPlaythrough<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  playthrough: Playthrough<A, V, O>,
): PlaythroughReport {
  checkHeader(game.name, playthrough);
  const { seed, seats, options } = playthrough;
  let match = startMatch(game, { seed, seats, options });
  for (const [index, step] of playthrough.steps.entries()) {
    if (index > 0) {
      const replayed = replayStep(game, match, step, index);
      if ('ok' in replayed) return replayed;
      match = replayed;
    }
    const failure = compareStep(game, match, step, index);
    if (failure !== undefined) return failure;
  }
  return { ok: true };
}

/**
 * Runs {@link checkPlaythrough} and throws when the replay differs; does
 * nothing when it is identical. Meant for a one-line test:
 * `assertPlaythrough(myGame, playthrough)`.
 *
 * @param game - The game, in its current version.
 * @param playthrough - The playthrough.
 * @throws {BoardwardenError} `check_failed` with the message and hint of the first difference; the errors of {@link checkPlaythrough}.
 */
export function assertPlaythrough<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  playthrough: Playthrough<A, V, O>,
): void {
  const report = checkPlaythrough(game, playthrough);
  if (report.ok) return;
  throw new BoardwardenError(
    'check_failed',
    `The playthrough of "${game.name}" no longer replays identically: ${report.message}`,
    report.hint,
  );
}
