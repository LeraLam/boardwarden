import { sameValue } from '../canonical.js';
import type { Expectation, GameDefinition, Seat, Viewer } from '../contract.js';
import { BoardwardenError } from '../errors.js';
import { canUndo, play, startMatch, undo } from '../match.js';
import type { Match } from '../match.js';
import { deriveSeed, nextInt, seedRng } from '../rng.js';
import type { RngState } from '../rng.js';
import { difference, member, show, who } from './compare.js';
import { GuardsUnavailable, withGuards } from './guards.js';

/**
 * The name of one check of {@link checkGame}.
 *
 * - `json`: at every step, the state is pure JSON: only plain objects,
 *   arrays, strings, finite numbers, booleans and `null`, so that it equals
 *   (by `canonical`) its own `JSON.parse(JSON.stringify(state))`. The kit
 *   walks the state to name the faulty path, which also catches a `Map`,
 *   `Set` or class instance that a canonical comparison alone cannot see.
 * - `determinism`: replaying the run's trail from `startMatch` with the same
 *   seed gives the same final state.
 * - `purity`: game functions never modify what they receive (every state,
 *   action and setup context is deep-frozen, so a write throws), and never
 *   call `Math.random`, `Date.now` or `performance.now` (they throw during
 *   every call into game code).
 * - `idle_seats`: a seat that `awaiting` does not list has no legal action.
 * - `progress`: while the game runs, at least one seat is awaited, every
 *   awaited seat exists and has at least one legal action; once it is over,
 *   nobody is awaited; random play ends within `maxSteps` steps.
 * - `default_action`: at every step, `defaultAction` is legal for every
 *   awaited seat.
 * - `default_terminates`: one game per seat count, played only with the
 *   `defaultAction` of the first awaited seat, ends within `maxSteps` steps.
 * - `non_interference` (needs `scramble`): at every step, for every seat and
 *   for the spectator `v`, with `blurred = scramble(state, v, s2)` (`s2` a
 *   seed drawn by the kit): `viewFor(state, v)` equals `viewFor(blurred, v)`,
 *   and both views are pure JSON
 *   (the same walk as `json`: a `Date`, for example, compares as `{}` but is
 *   sent with its value, so a view that is not pure JSON fails this check and
 *   the hint names `viewFor`). For every seat `v`, which also learns from its
 *   legal actions and from how it is awaited, `legalActions(state, v)` equals
 *   `legalActions(blurred, v)` and the entries of `awaiting(state)` for `v`
 *   equal those of `awaiting(blurred)` (by `canonical`, order included).
 * - `undo_restores`: after an undo, the state equals the state recorded
 *   just before the undone action. This is a self-check of the referee: the
 *   states are frozen and `undo` restores the recorded state, so a failure
 *   can only come from a bug in the referee, never from a defect of the game.
 * - `undo_reveals_nothing` (needs `scramble`): for every applied action that
 *   `isUndoable` declares undoable (whether or not it became provisional),
 *   the action is legal on `b2 = scramble(before, seat, s2)` and
 *   `viewFor(apply(b2, seat, action), seat)` equals the author's view after
 *   the real action. Limit: without `rngOf` the kit cannot tell whether the
 *   game's generator advanced (the contract does not say where a game keeps
 *   it), so a random draw that the author cannot see is not detected; such a
 *   draw teaches the author nothing, but it is still forbidden in an undoable
 *   action. The limit disappears when the game provides `rngOf`: see
 *   `generator`.
 * - `generator` (needs `rngOf`): at every step, `rngOf(state)` is an array of
 *   valid generator states (four integers from 0 to 2^32 - 1, not all zero).
 *   For every applied action that `isUndoable` declares undoable,
 *   `rngOf(before)` equals `rngOf(after)`: the action did not draw at random.
 *   When the game also provides `scramble`, for every seat and for the
 *   spectator `v`, `rngOf(scramble(state, v, s2))` is an array of valid
 *   generator states too, has as many generators as `rngOf(state)`, and none
 *   equals the one at the same index; these failures name `scramble`.
 */
export type CheckName =
  | 'json'
  | 'determinism'
  | 'purity'
  | 'idle_seats'
  | 'progress'
  | 'default_action'
  | 'default_terminates'
  | 'non_interference'
  | 'undo_restores'
  | 'undo_reveals_nothing'
  | 'generator';

/**
 * Settings of {@link checkGame}; every field is optional.
 *
 * @typeParam O - Game options.
 */
export interface CheckOptions<O> {
  /** Number of random games to play, a whole number (`0` allowed). Default `200`. */
  readonly runs?: number;
  /** Seat counts to play, each within the game's `seats` bounds. Default: every count from `seats.min` to `seats.max`. */
  readonly seats?: readonly number[];
  /** Seed of the kit itself, 32 hexadecimal characters; each game's seed is drawn from it. Default `'0'.repeat(32)`. */
  readonly seed?: string;
  /** Options to start a game with, given its seat count; called once per seat count, before any game. Default: `game.parseOptions(undefined, seats)`, or `undefined` when the game has no `parseOptions`. */
  readonly options?: (seats: number) => O;
  /** Number of steps (actions and undos) after which a game that has not ended fails `progress` or `default_terminates`. Default `10000`. */
  readonly maxSteps?: number;
}

/**
 * One failed check, with what is needed to reproduce it.
 *
 * To reproduce: `startMatch(game, { seed, seats, options })` (with the same
 * options as the check), then, for each entry of `trail` in order,
 * `play(game, match, entry.seat, entry.action)` or, for an entry with
 * `undo: true`, `undo(game, match, entry.seat)`. The state reached is the
 * state the failure was found on. When the failure concerns an action
 * (`undo_reveals_nothing`), that action is the last entry of the trail; when
 * game code threw while applying an action, that action is not in the trail
 * and the message names it.
 */
export interface CheckFailure {
  /** The check that failed. */
  readonly check: CheckName;
  /** What went wrong, naming the contract function involved. */
  readonly message: string;
  /** What to fix, naming the contract function to change. */
  readonly hint: string;
  /** The seed of the failing game (not the kit's seed), to pass to `startMatch`. */
  readonly seed: string;
  /** The number of seats of the failing game. */
  readonly seats: number;
  /** The number of actions and undos applied before the failure: always `trail.length`. */
  readonly step: number;
  /** Every action and undo applied in the failing game, in order. */
  readonly trail: readonly (
    | {
        /** The seat that played. */
        readonly seat: Seat;
        /** The action it played. */
        readonly action: unknown;
      }
    | {
        /** The seat that took its last provisional action back. */
        readonly seat: Seat;
        /** Marks an undo entry. */
        readonly undo: true;
      }
  )[];
}

/** What {@link checkGame} found. */
export interface CheckReport {
  /** Number of random games played (the default-only games of `default_terminates` are not counted). */
  readonly runs: number;
  /** Total number of actions and undos applied in the random games. */
  readonly steps: number;
  /** Checks that could not run: `non_interference` and `undo_reveals_nothing` when the game has no `scramble`, `generator` when it has no `rngOf`. */
  readonly skipped: readonly CheckName[];
  /** Every failure found, at most one per game: a game stops at its first failure. Empty when the game passes. */
  readonly failures: readonly CheckFailure[];
}

const DEFAULT_RUNS = 200;
const DEFAULT_SEED = '0'.repeat(32);
const DEFAULT_MAX_STEPS = 10_000;
/** An undo is tried with probability 1 / UNDO_ODDS when it is possible. */
const UNDO_ODDS = 10;
/** Messages of the TypeError thrown by a write to a frozen object (V8, SpiderMonkey, JavaScriptCore). */
const FROZEN_WRITE =
  /read[- ]?only|not extensible|non-configurable|Cannot (?:add|delete|define|redefine) property/i;

/** The functions of the contract, as named in messages. */
type GameFunction =
  | 'parseOptions'
  | 'setup'
  | 'awaiting'
  | 'legalActions'
  | 'apply'
  | 'defaultAction'
  | 'viewFor'
  | 'result'
  | 'isUndoable'
  | 'rngOf'
  | 'scramble';

/** What each contract function must do, quoted in the hint when it throws. */
const CONTRACT: Record<GameFunction, string> = {
  parseOptions:
    'it must accept undefined (the default options) for every seat count checked, or pass options to checkGame with options.options',
  setup: 'it must build the initial state for any valid seed, seat count and options',
  awaiting: 'it must list the awaited seats of any state the game can reach',
  legalActions:
    'it must answer for any seat and any reachable state, with [] for a seat that cannot play',
  apply:
    'it must accept every action that legalActions offers to an awaited seat and return a new state',
  defaultAction: 'it must return one of legalActions(state, seat) for every awaited seat',
  viewFor: 'it must build a view for every seat and for "spectator", on real and scrambled states',
  result: 'it must tell the outcome of any reachable state',
  isUndoable: 'it must answer for every action applied',
  rngOf:
    'it must list every generator stored in the state, each an array of four integers (the value seedRng returns)',
  scramble:
    'it must return a scrambled copy of any reachable state, for every seat and for "spectator"',
};

/** The `progress` failure of a running game that awaits nobody, found by random and default-only games alike. */
const NOBODY_AWAITED =
  'The game is still running (result says "playing") but awaiting lists nobody, so nobody can ever play again.';
const NOBODY_AWAITED_HINT =
  'Fix awaiting so that it lists at least one seat while the game runs, or result so that it says "over" when the game has ended.';

/** One entry of a trail. */
type Step<A> =
  { readonly seat: Seat; readonly action: A } | { readonly seat: Seat; readonly undo: true };

/** Thrown inside a game run to stop it on its first failure. */
class RunStop extends Error {
  readonly failure: CheckFailure;

  constructor(failure: CheckFailure) {
    super(failure.message);
    this.failure = failure;
  }
}

/** An exception thrown by game code, with the call that threw it. */
class GameFault extends Error {
  /** The contract function. */
  readonly fn: GameFunction;
  /** The call, written for a message, for example `apply(state, 1, {"type":"draw"})`. */
  readonly call: string;
  /** What the game threw. */
  readonly original: unknown;

  constructor(fn: GameFunction, call: string, original: unknown) {
    super(`game.${call} threw`);
    this.fn = fn;
    this.call = call;
    this.original = original;
  }
}

/** The message of a thrown value on one line, prefixed by its code for a `BoardwardenError`. */
function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const code = error instanceof BoardwardenError ? `${error.code}: ` : '';
  return code + text.replace(/\s*\n\s*/g, ' ');
}

/**
 * Where `value` stops being pure JSON, as a sentence naming the path, or
 * `undefined` when it is pure JSON.
 */
function jsonProblem(
  value: unknown,
  path: string,
  parents: readonly object[] = [],
): string | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return undefined;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? undefined : `${path} is ${String(value)}`;
  }
  if (typeof value !== 'object') {
    return `${path} is ${value === undefined ? 'undefined' : `a ${typeof value}`}`;
  }
  if (parents.includes(value)) return `${path} contains itself (a cycle)`;
  const inner = [...parents, value];
  if (Array.isArray(value)) {
    const items: readonly unknown[] = value;
    for (let i = 0; i < items.length; i++) {
      if (!(i in items)) return `${path}[${String(i)}] is an empty array slot`;
      const problem = jsonProblem(items[i], `${path}[${String(i)}]`, inner);
      if (problem !== undefined) return problem;
    }
    return undefined;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    const name: unknown = (value as { constructor?: { name?: unknown } }).constructor?.name;
    const kind = typeof name === 'string' && name !== '' ? name : 'non-plain object';
    return `${path} is a ${kind}, not a plain object or array`;
  }
  for (const [key, item] of Object.entries(value)) {
    const problem = jsonProblem(item, `${path}${member(key)}`, inner);
    if (problem !== undefined) return problem;
  }
  return undefined;
}

/**
 * Deep-freezes plain objects and arrays, once each. Other objects (a `Map`,
 * a class instance) are left alone: the `json` check reports them.
 */
function freezer(): <T>(value: T) => T {
  const done = new WeakSet<object>();
  const freeze = <T>(value: T): T => {
    if (typeof value !== 'object' || value === null || done.has(value)) return value;
    done.add(value);
    const proto: unknown = Object.getPrototypeOf(value);
    if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) return value;
    Object.freeze(value);
    for (const item of Object.values(value)) freeze(item);
    return value;
  };
  return freeze;
}

/** `GameDefinition.rngOf` as the kit calls it. */
type RngOf<S> = (state: S) => readonly RngState[];

/** The game as the kit calls it: every call guarded, its inputs and outputs deep-frozen. */
interface Guarded<S, A, V, O> {
  /** Every function wraps the original; `isUndoable` is always present (`false` when the game has none). */
  readonly game: GameDefinition<S, A, V, O>;
  readonly scramble: ((state: S, viewer: Viewer, seed: string) => S) | undefined;
  readonly rngOf: RngOf<S> | undefined;
  readonly parseOptions: ((seats: number) => O) | undefined;
}

/** The parameters of each contract function, to write a call in a message. */
const PARAMETERS: Record<GameFunction, readonly string[]> = {
  parseOptions: ['raw', 'seats'],
  setup: ['ctx'],
  awaiting: ['state'],
  legalActions: ['state', 'seat'],
  apply: ['state', 'seat', 'action'],
  defaultAction: ['state', 'seat'],
  viewFor: ['state', 'viewer'],
  result: ['state'],
  isUndoable: ['before', 'seat', 'action', 'after'],
  rngOf: ['state'],
  scramble: ['state', 'viewer', 'seed'],
};

/** Parameters written by name rather than by value: states are too long for a message. */
const STATE_PARAMETERS: readonly string[] = ['state', 'before', 'after'];

/** A call written for a message, for example `apply(state, 1, {"type":"draw"})`. */
function describeCall(fn: GameFunction, args: readonly unknown[]): string {
  const written = PARAMETERS[fn].map((name, i) =>
    STATE_PARAMETERS.includes(name) ? name : show(args[i]),
  );
  return `${fn}(${written.join(', ')})`;
}

function guard<S, A, V, O>(game: GameDefinition<S, A, V, O>): Guarded<S, A, V, O> {
  const freeze = freezer();
  const call = <R>(fn: GameFunction, args: readonly unknown[], body: () => R): R => {
    try {
      for (const arg of args) freeze(arg);
      return freeze(withGuards(body));
    } catch (error) {
      // A guard that cannot be installed is a fault of the environment, not of the game.
      if (error instanceof GuardsUnavailable) throw error;
      throw new GameFault(fn, describeCall(fn, args), error);
    }
  };
  const scramble = game.scramble?.bind(game);
  const rngOf = game.rngOf?.bind(game);
  const parseOptions = game.parseOptions?.bind(game);
  return {
    game: {
      name: game.name,
      version: game.version,
      seats: game.seats,
      setup: (ctx) => call('setup', [ctx], () => game.setup(ctx)),
      awaiting: (state) => call('awaiting', [state], () => game.awaiting(state)),
      legalActions: (state, seat) =>
        call('legalActions', [state, seat], () => game.legalActions(state, seat)),
      apply: (state, seat, action) =>
        call('apply', [state, seat, action], () => game.apply(state, seat, action)),
      defaultAction: (state, seat) =>
        call('defaultAction', [state, seat], () => game.defaultAction(state, seat)),
      viewFor: (state, viewer) =>
        call('viewFor', [state, viewer], () => game.viewFor(state, viewer)),
      result: (state) => call('result', [state], () => game.result(state)),
      isUndoable: (before, seat, action, after) =>
        call(
          'isUndoable',
          [before, seat, action, after],
          () => game.isUndoable?.(before, seat, action, after) === true,
        ),
    },
    scramble:
      scramble === undefined
        ? undefined
        : (state, viewer, seed) =>
            call('scramble', [state, viewer, seed], () => scramble(state, viewer, seed)),
    rngOf: rngOf === undefined ? undefined : (state) => call('rngOf', [state], () => rngOf(state)),
    parseOptions:
      parseOptions === undefined
        ? undefined
        : (seats) => call('parseOptions', [undefined, seats], () => parseOptions(undefined, seats)),
  };
}

/** Settings shared by every game of one `checkGame` call. */
interface Kit<S, A, V, O> extends Guarded<S, A, V, O> {
  readonly maxSteps: number;
  /** The options given through `CheckOptions.options`, by seat count; `undefined` to use `parseOptions`. */
  readonly options: ReadonlyMap<number, O> | undefined;
}

/** One game played by the kit. */
interface Run<A> {
  readonly seed: string;
  readonly seats: number;
  readonly trail: Step<A>[];
  /** The check in progress: an exception of game code is reported as its failure. */
  phase: CheckName;
  /** The kit's generator for this game (choices and scramble seeds), apart from the game's own. */
  rng: RngState;
}

/** Draws a 32-character hexadecimal seed from a generator. */
function drawSeed(rng: RngState): [string, RngState] {
  let state = rng;
  let hex = '';
  for (let i = 0; i < 4; i++) {
    const [word, next] = nextInt(state, 2 ** 32);
    state = next;
    hex += word.toString(16).padStart(8, '0');
  }
  return [hex, state];
}

/** Item `i` of a non-empty list read as a cycle: item `i % items.length`. */
function cycle<T>(items: readonly T[], i: number): T {
  return items[i % items.length] as T;
}

/** Draws an integer in `[0, n)` from the game's kit generator. */
function draw(run: { rng: RngState }, n: number): number {
  const [value, next] = nextInt(run.rng, n);
  run.rng = next;
  return value;
}

/** Draws one item of a non-empty list from the game's kit generator. */
function pick<T>(run: { rng: RngState }, items: readonly T[]): T {
  return items[draw(run, items.length)] as T;
}

/** Draws a seed (for `scramble`) from the game's kit generator. */
function nextSeed(run: { rng: RngState }): string {
  const [seed, next] = drawSeed(run.rng);
  run.rng = next;
  return seed;
}

function failure<A>(run: Run<A>, check: CheckName, message: string, hint: string): CheckFailure {
  return {
    check,
    message,
    hint,
    seed: run.seed,
    seats: run.seats,
    step: run.trail.length,
    trail: [...run.trail],
  };
}

function fail<A>(run: Run<A>, check: CheckName, message: string, hint: string): never {
  throw new RunStop(failure(run, check, message, hint));
}

/**
 * Turns whatever stopped a game into its failure.
 *
 * - A failed check: its own failure.
 * - Game code that called `Math.random`, `Date.now` or `performance.now`
 *   (`nondeterminism`), or wrote into a frozen input (a `TypeError` about a
 *   read-only or non-extensible object): `purity`.
 * - Any other exception of game code: a failure of the check in progress,
 *   quoting the original message and naming the function.
 * - A `BoardwardenError` of the referee (`play` refusing an action the kit
 *   took from `legalActions`): a failure of the check in progress.
 * - Any other error (for example a stack overflow while comparing a cyclic
 *   value the game returned): a failure of the check in progress that says
 *   so plainly, without blaming the referee.
 */
function toFailure<A>(run: Run<A>, error: unknown): CheckFailure {
  if (error instanceof RunStop) return error.failure;
  if (error instanceof GameFault) {
    const original = error.original;
    if (original instanceof BoardwardenError && original.code === 'nondeterminism') {
      return failure(
        run,
        'purity',
        `game.${error.call} is not deterministic: ${original.message.replace(/\n[\s\S]*$/, '')}`,
        `Fix ${error.fn}: draw randomness with seedRng, nextInt and shuffle from the generator stored in the state, and never read a clock (Math.random, Date.now and performance.now are forbidden in game code).`,
      );
    }
    if (original instanceof TypeError && FROZEN_WRITE.test(original.message)) {
      return failure(
        run,
        'purity',
        `game.${error.call} modified a value it received (${errorText(original)}).`,
        `Fix ${error.fn}: never change its arguments; build and return new objects and arrays instead (spread, map, filter, slice).`,
      );
    }
    return failure(
      run,
      run.phase,
      `game.${error.call} threw while the kit was checking ${run.phase}: ${errorText(original)}`,
      `Fix ${error.fn}: ${CONTRACT[error.fn]}.`,
    );
  }
  if (error instanceof BoardwardenError) {
    return failure(
      run,
      run.phase,
      `The referee refused a step while the kit was checking ${run.phase}: ${errorText(error)}`,
      'Make awaiting, legalActions and apply agree and stay pure: the referee asks legalActions again before applying an action and must get the same answer.',
    );
  }
  return failure(
    run,
    run.phase,
    `checkGame stopped on an unexpected error while checking ${run.phase}: ${errorText(error)}`,
    'This usually means the game returned a value that is not plain JSON (a cycle makes comparisons overflow the stack): check what viewFor, legalActions, defaultAction and awaiting return. If every value is plain JSON, this is a bug in checkGame.',
  );
}

/** Plays one game with `body`; returns its failure, if any. */
function execute<A>(run: Run<A>, body: () => void): CheckFailure | undefined {
  try {
    body();
    return undefined;
  } catch (error) {
    if (error instanceof GuardsUnavailable) throw error;
    return toFailure(run, error);
  }
}

function newRun<A>(seed: string, seats: number, phase: CheckName): Run<A> {
  return { seed, seats, trail: [], phase, rng: seedRng(deriveSeed(seed, 'checkGame')) };
}

/** The options to start a `seats`-seat game with. */
function optionsFor<S, A, V, O>(kit: Kit<S, A, V, O>, seats: number): O {
  if (kit.options !== undefined) return kit.options.get(seats) as O;
  return kit.parseOptions === undefined ? (undefined as O) : kit.parseOptions(seats);
}

/** `default_action`: returns the default action of `seat` when it is legal, fails otherwise. */
function checkDefault<S, A, V, O>(
  kit: Kit<S, A, V, O>,
  run: Run<A>,
  state: S,
  seat: Seat,
  legal: readonly A[],
): A {
  const action = kit.game.defaultAction(state, seat);
  if (!legal.some((candidate) => sameValue(candidate, action))) {
    fail(
      run,
      'default_action',
      `defaultAction(state, ${String(seat)}) returned ${show(action)}, which is not among the ${String(legal.length)} legal action(s) of seat ${String(seat)}.`,
      'Fix defaultAction: always return one of legalActions(state, seat) for an awaited seat, for example a pass or the first legal action.',
    );
  }
  return action;
}

/** Part of `non_interference`: a view is pure JSON, so that comparing views compares what is sent. */
function checkViewJson<A>(run: Run<A>, view: unknown, call: string): void {
  const problem = jsonProblem(view, 'view');
  if (problem !== undefined) {
    fail(
      run,
      'non_interference',
      `${call} is not pure JSON: ${problem}. Such a value can carry hidden information past the comparison of views: a Date, for example, compares as {} but JSON.stringify writes its value.`,
      'Fix viewFor: build the view from plain objects, arrays, strings, finite numbers, booleans and null only (no Map, Set, Date, class instance, undefined, NaN or function).',
    );
  }
}

/** The awaiting entries of one seat. */
function entriesOf(awaited: readonly Expectation[], seat: Seat): readonly Expectation[] {
  return awaited.filter((expectation) => expectation.seat === seat);
}

/**
 * `non_interference`: what reaches a viewer does not change when what it
 * cannot see is scrambled. For every viewer: its view, which must also be
 * pure JSON; for every seat, also its legal actions and its awaiting entries.
 */
function checkViews<S, A, V, O>(
  kit: Kit<S, A, V, O>,
  run: Run<A>,
  scramble: (state: S, viewer: Viewer, seed: string) => S,
  state: S,
): void {
  const { game } = kit;
  const viewers: Viewer[] = [...Array.from({ length: run.seats }, (_, seat) => seat), 'spectator'];
  for (const viewer of viewers) {
    const seed = nextSeed(run);
    const scrambled = `scramble(state, ${show(viewer)}, "${seed}")`;
    const real = game.viewFor(state, viewer);
    checkViewJson(run, real, `viewFor(state, ${show(viewer)})`);
    const blurredState = scramble(state, viewer, seed);
    const blurred = game.viewFor(blurredState, viewer);
    checkViewJson(run, blurred, `viewFor(${scrambled}, ${show(viewer)})`);
    if (!sameValue(real, blurred)) {
      fail(
        run,
        'non_interference',
        `${who(viewer)} sees hidden information: viewFor(state, ${show(viewer)}) changes when ${scrambled} randomises what that viewer cannot see (first difference at ${difference(real, blurred, 'view')}).`,
        `Fix viewFor so that it shows this viewer nothing hidden from it (other hands, deck order, generator state); if that part is public, fix scramble so that it keeps it unchanged.`,
      );
    }
    if (viewer === 'spectator') continue;
    const legal = game.legalActions(state, viewer);
    const blurredLegal = game.legalActions(blurredState, viewer);
    if (!sameValue(legal, blurredLegal)) {
      fail(
        run,
        'non_interference',
        `${who(viewer)} can learn hidden information from its legal actions: legalActions(state, ${show(viewer)}) changes when ${scrambled} randomises what that seat cannot see (first difference at ${difference(legal, blurredLegal, 'legalActions')}).`,
        'Fix legalActions so that what a seat may play depends only on what that seat can see (its own hand, public facts); if that part is public, fix scramble so that it keeps it unchanged.',
      );
    }
    const awaited = entriesOf(game.awaiting(state), viewer);
    const blurredAwaited = entriesOf(game.awaiting(blurredState), viewer);
    if (!sameValue(awaited, blurredAwaited)) {
      fail(
        run,
        'non_interference',
        `${who(viewer)} can learn hidden information from awaiting: its entries in awaiting(state) change when ${scrambled} randomises what that seat cannot see (first difference at ${difference(awaited, blurredAwaited, 'entries')}).`,
        'Fix awaiting so that whether a seat is awaited, and the kind of request, depend only on what that seat can see; if that part is public, fix scramble so that it keeps it unchanged.',
      );
    }
  }
}

/** `undo_reveals_nothing`: an action declared undoable gives its author the same view on a scrambled state. */
function checkUndoable<S, A, V, O>(
  kit: Kit<S, A, V, O>,
  run: Run<A>,
  scramble: (state: S, viewer: Viewer, seed: string) => S,
  before: S,
  seat: Seat,
  action: A,
  after: S,
): void {
  const seed = nextSeed(run);
  const blurred = scramble(before, seat, seed);
  const declared = `isUndoable declares the action ${show(action)} of seat ${String(seat)} undoable`;
  const hint =
    'Fix isUndoable: return false for an action that draws at random, reveals hidden information to its author or passes the turn. If the action reveals nothing, fix scramble so that it keeps everything this seat can see.';
  if (!kit.game.legalActions(blurred, seat).some((candidate) => sameValue(candidate, action))) {
    fail(
      run,
      'undo_reveals_nothing',
      `${declared}, but it is not legal on scramble(before, ${String(seat)}, "${seed}"): whether it is allowed depends on information hidden from that seat.`,
      hint,
    );
  }
  const real = kit.game.viewFor(after, seat);
  const replayed = kit.game.viewFor(kit.game.apply(blurred, seat, action), seat);
  if (!sameValue(real, replayed)) {
    fail(
      run,
      'undo_reveals_nothing',
      `${declared}, but it shows that seat something hidden: replayed on scramble(before, ${String(seat)}, "${seed}"), the author's view after it differs (first difference at ${difference(real, replayed, 'view')}).`,
      hint,
    );
  }
}

/** What is wrong with a generator state, or `undefined` when it is valid: four integers in [0, 2^32 - 1], not all zero. */
function rngProblem(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length !== 4) return 'it is not an array of four numbers';
  const words: readonly unknown[] = value;
  const valid = (w: unknown): boolean =>
    typeof w === 'number' && Number.isInteger(w) && w >= 0 && w <= 0xffffffff;
  if (!words.every(valid)) return 'its numbers are not all integers from 0 to 4294967295';
  return words.every((w) => w === 0) ? 'its four numbers are all zero' : undefined;
}

/** What `rngOf` must return, quoted in the hints of `generator`. */
const RNG_LIST =
  'an array holding every generator stored in the state, each one an array of four integers from 0 to 4294967295 that are not all zero (the value seedRng returns)';

/**
 * `generator`, shape: `generators`, returned by the call written `call`, is
 * an array of valid generator states. Returns it once checked.
 */
function checkRngShape<A>(
  run: Run<A>,
  generators: unknown,
  call: string,
  hint: string,
): readonly unknown[] {
  if (!Array.isArray(generators)) {
    fail(run, 'generator', `${call} did not return an array (got ${show(generators)}).`, hint);
  }
  const list: readonly unknown[] = generators;
  list.forEach((generator, i) => {
    const problem = rngProblem(generator);
    if (problem !== undefined) {
      fail(
        run,
        'generator',
        `${call} returned an invalid generator at index ${String(i)}: ${show(generator)}; ${problem}.`,
        hint,
      );
    }
  });
  return list;
}

/** `generator`, part 1: `rngOf(state)` is an array of valid generator states. */
function checkRngOf<A, S>(run: Run<A>, rngOf: RngOf<S>, state: S): void {
  checkRngShape(run, rngOf(state), 'rngOf(state)', `Fix rngOf: return ${RNG_LIST}.`);
}

/**
 * `generator`, part 2: on the state `scramble` returns, for every viewer,
 * `rngOf` still gives valid generator states, as many as before, and none is
 * kept.
 */
function checkScrambledRng<A, S>(
  run: Run<A>,
  rngOf: RngOf<S>,
  scramble: (state: S, viewer: Viewer, seed: string) => S,
  state: S,
): void {
  const real = rngOf(state);
  const viewers: Viewer[] = [...Array.from({ length: run.seats }, (_, seat) => seat), 'spectator'];
  const hint =
    'Fix scramble: it must replace every generator listed by rngOf with a fresh one (for example seedRng(deriveSeed(seed, "rng"))) and keep their number.';
  for (const viewer of viewers) {
    const seed = deriveSeed(run.seed, `generator:${String(run.trail.length)}:${String(viewer)}`);
    const scrambled = `scramble(state, ${show(viewer)}, "${seed}")`;
    const blurred = checkRngShape(
      run,
      rngOf(scramble(state, viewer, seed)),
      `rngOf(${scrambled})`,
      `Fix scramble: on the state it returns, rngOf must still give ${RNG_LIST}; replace each generator with a valid fresh one (for example seedRng(deriveSeed(seed, "rng"))). If scramble is right, fix rngOf so that it reads the generators of a scrambled state too.`,
    );
    if (blurred.length !== real.length) {
      fail(
        run,
        'generator',
        `${scrambled} changes the number of generators: rngOf returns ${String(blurred.length)} instead of ${String(real.length)}.`,
        hint,
      );
    }
    const kept = real.findIndex((generator, i) => sameValue(generator, blurred[i]));
    if (kept !== -1) {
      fail(
        run,
        'generator',
        `${scrambled} keeps the generator at index ${String(kept)} of rngOf unchanged: a hidden generator would reveal what it will draw.`,
        hint,
      );
    }
  }
}

/** `generator`, part 3: an action declared undoable leaves every generator unchanged. */
function checkUndoableRng<A, S>(
  run: Run<A>,
  rngOf: RngOf<S>,
  before: S,
  seat: Seat,
  action: A,
  after: S,
): void {
  const was = rngOf(before);
  const now = rngOf(after);
  if (!sameValue(was, now)) {
    fail(
      run,
      'generator',
      `isUndoable declares the action ${show(action)} of seat ${String(seat)} undoable, but it advanced a generator: rngOf changed (first difference at ${difference(was, now, 'rngOf')}).`,
      'Fix isUndoable: return false for an action that draws at random, because undoing it would let its author draw again. If the action must not draw, fix apply.',
    );
  }
}

/** `progress` and `idle_seats` on one state; returns the legal actions of each awaited seat (empty once over). */
function checkTurn<S, A, V, O>(
  kit: Kit<S, A, V, O>,
  run: Run<A>,
  state: S,
): Map<Seat, readonly A[]> {
  const { game } = kit;
  run.phase = 'progress';
  const over = game.result(state).status === 'over';
  const awaited = game.awaiting(state);
  const [first] = awaited;
  if (over && first !== undefined) {
    fail(
      run,
      'progress',
      `The game is over (result says "over") but awaiting still lists seat ${show(first.seat)}.`,
      'Fix awaiting: return [] once result(state).status is "over".',
    );
  }
  if (!over && first === undefined) {
    fail(run, 'progress', NOBODY_AWAITED, NOBODY_AWAITED_HINT);
  }
  const legal = new Map<Seat, readonly A[]>();
  for (const { seat } of awaited) {
    if (!Number.isInteger(seat) || seat < 0 || seat >= run.seats) {
      fail(
        run,
        'progress',
        `awaiting lists seat ${show(seat)}, which does not exist in a ${String(run.seats)}-seat game.`,
        `Fix awaiting: list only seats from 0 to ${String(run.seats - 1)}.`,
      );
    }
    const actions = game.legalActions(state, seat);
    if (actions.length === 0) {
      fail(
        run,
        'progress',
        `Seat ${String(seat)} is awaited but has no legal action, so the game is stuck.`,
        'Fix legalActions so that an awaited seat always has an action (a pass, for example), or awaiting so that it does not list a seat that cannot play.',
      );
    }
    legal.set(seat, actions);
  }
  run.phase = 'idle_seats';
  for (let seat = 0; seat < run.seats; seat++) {
    if (legal.has(seat)) continue;
    const actions = game.legalActions(state, seat);
    if (actions.length > 0) {
      fail(
        run,
        'idle_seats',
        `Seat ${String(seat)} is not awaited, yet legalActions(state, ${String(seat)}) offers ${String(actions.length)} action(s), for example ${show(actions[0])}.`,
        'Fix legalActions: return [] for every seat that awaiting(state) does not list, and for every seat once the game is over.',
      );
    }
  }
  return legal;
}

/** One random game: every check at every step, then `determinism`. Returns its steps and failure. */
function randomGame<S, A, V, O>(
  kit: Kit<S, A, V, O>,
  seed: string,
  seats: number,
): { readonly steps: number; readonly failure: CheckFailure | undefined } {
  const run = newRun<A>(seed, seats, 'progress');
  const { game, scramble, rngOf, maxSteps } = kit;
  const failed = execute(run, () => {
    const options = optionsFor(kit, seats);
    let match: Match<S, A, O> = startMatch(game, { seed, seats, options });
    // states[k] is the state after k entries of the trail; provisional holds the trail index of each provisional action.
    const states: S[] = [match.state];
    let provisional: number[] = [];
    let lastWasUndo = false;
    for (;;) {
      const state = match.state;
      run.phase = 'json';
      const problem = jsonProblem(state, 'state');
      if (problem !== undefined) {
        const producer = run.trail.length === 0 ? 'setup' : 'apply';
        fail(
          run,
          'json',
          `The state ${run.trail.length === 0 ? 'returned by setup' : `after step ${String(run.trail.length)}`} is not pure JSON: ${problem}.`,
          `Fix ${producer}: keep only plain objects, arrays, strings, finite numbers, booleans and null in the state (no Map, Set, Date, class instance, undefined, NaN or function), so that it survives JSON.stringify and JSON.parse unchanged.`,
        );
      }
      if (scramble !== undefined) {
        run.phase = 'non_interference';
        checkViews(kit, run, scramble, state);
      }
      if (rngOf !== undefined) {
        run.phase = 'generator';
        checkRngOf(run, rngOf, state);
        if (scramble !== undefined) checkScrambledRng(run, rngOf, scramble, state);
      }
      const legal = checkTurn(kit, run, state);
      if (legal.size === 0) break; // over: checkTurn has verified that nobody is awaited
      run.phase = 'default_action';
      for (const [seat, actions] of legal) checkDefault(kit, run, state, seat, actions);
      if (run.trail.length >= maxSteps) {
        fail(
          run,
          'progress',
          `The game did not end within ${String(maxSteps)} steps of random play.`,
          'Make every game end: each turn should bring the game closer to an end condition (a score, an empty deck, a turn limit), or raise maxSteps if games are legitimately that long.',
        );
      }
      run.phase = 'progress';
      const [seat, actions] = pick(run, [...legal]);
      if (canUndo(match, seat) && !lastWasUndo && draw(run, UNDO_ODDS) === 0) {
        const index = provisional.at(-1);
        provisional = provisional.slice(0, -1);
        match = undo(game, match, seat);
        run.trail.push({ seat, undo: true });
        states.push(match.state);
        lastWasUndo = true;
        run.phase = 'undo_restores';
        const expected = states[index ?? -1];
        if (!sameValue(match.state, expected)) {
          fail(
            run,
            'undo_restores',
            `After seat ${String(seat)} undid its last action, the state differs from the state before that action (first difference at ${difference(expected, match.state, 'state')}).`,
            'This is a bug in the referee, not in the game: undo must restore the state recorded before the action. Please report it with this failure (seed, seats and trail).',
          );
        }
        continue;
      }
      const action = pick(run, actions);
      const index = run.trail.length;
      match = play(game, match, seat, action);
      run.trail.push({ seat, action });
      states.push(match.state);
      lastWasUndo = false;
      // The referee either appends the action to the provisional ones or empties them.
      provisional = match.provisional.length === 0 ? [] : [...provisional, index];
      if (scramble !== undefined) {
        run.phase = 'undo_reveals_nothing';
        if (game.isUndoable?.(state, seat, action, match.state) === true) {
          checkUndoable(kit, run, scramble, state, seat, action, match.state);
        }
      }
      if (rngOf !== undefined) {
        run.phase = 'generator';
        if (game.isUndoable?.(state, seat, action, match.state) === true) {
          checkUndoableRng(run, rngOf, state, seat, action, match.state);
        }
      }
    }
    run.phase = 'determinism';
    let again: Match<S, A, O> = startMatch(game, { seed, seats, options });
    for (const entry of run.trail) {
      again =
        'undo' in entry
          ? undo(game, again, entry.seat)
          : play(game, again, entry.seat, entry.action);
    }
    if (!sameValue(again.state, match.state)) {
      fail(
        run,
        'determinism',
        `Replaying the same seed and the same ${String(run.trail.length)} steps from startMatch gave a different final state (first difference at ${difference(match.state, again.state, 'state')}).`,
        'Make setup and apply depend only on their arguments: no module-level variable, no Math.random, no clock, and the generator state kept inside the game state.',
      );
    }
  });
  return { steps: run.trail.length, failure: failed };
}

/** `default_terminates`: one game played only with the default action of the first awaited seat. */
function defaultGame<S, A, V, O>(
  kit: Kit<S, A, V, O>,
  seed: string,
  seats: number,
): CheckFailure | undefined {
  const run = newRun<A>(seed, seats, 'default_terminates');
  const { game, maxSteps } = kit;
  return execute(run, () => {
    let match: Match<S, A, O> = startMatch(game, { seed, seats, options: optionsFor(kit, seats) });
    while (game.result(match.state).status !== 'over') {
      if (run.trail.length >= maxSteps) {
        fail(
          run,
          'default_terminates',
          `A ${String(seats)}-seat game played only with defaultAction (for the first awaited seat) did not end within ${String(maxSteps)} steps.`,
          'Fix defaultAction so that repeating it ends the game (draw, pass or concede toward an end condition), or make the rules end every game (a turn limit, an empty deck).',
        );
      }
      const [first] = game.awaiting(match.state);
      if (first === undefined) {
        fail(run, 'progress', NOBODY_AWAITED, NOBODY_AWAITED_HINT);
      }
      const legal = game.legalActions(match.state, first.seat);
      const action = checkDefault(kit, run, match.state, first.seat, legal);
      match = play(game, match, first.seat, action);
      run.trail.push({ seat: first.seat, action });
    }
  });
}

function invalidSetting(name: string, value: unknown, rule: string): never {
  throw new BoardwardenError(
    'invalid_options',
    `Invalid checkGame setting: ${name} is ${show(value)}.`,
    `Pass ${name} as ${rule}, or leave it out for the default.`,
  );
}

/**
 * Plays many random games of `game` at a fixed seed and checks that it keeps
 * the contract of `GameDefinition`. Run it in the game's own tests (or use
 * {@link assertGame}, which throws when a check fails).
 *
 * **How a game is played.** The kit's generator is `seedRng(options.seed)`;
 * each game's seed is drawn from it, so the report is the same at every call.
 * Game number `i` (from 0) has `seats[i % seats.length]` seats, so the games
 * are spread evenly over the seat counts. At each step the kit runs the
 * checks on the current state, then draws one awaited seat at random; if
 * that seat can undo and the previous step was not an undo, it undoes with
 * probability 1/10, otherwise it plays one of its `legalActions` drawn at
 * random. The game stops when it is over, or at its first failure. After
 * the random games, one game per seat count is played with the default
 * action only (`default_terminates`). Each check is described in
 * {@link CheckName}.
 *
 * **How game code is called.** Every value passed to a game function (state,
 * action, setup context) is deep-frozen, and during every call `Math.random`,
 * `Date.now` and `performance.now` throw; they are restored after each call,
 * even when it throws. Exceptions of game code never escape `checkGame`: a
 * forbidden call or a write into a frozen value is a `purity` failure; any
 * other exception is a failure of the check in progress, quoting the
 * original message and naming the function.
 *
 * **Reproducing a failure.** Start a match with the failure's `seed` and
 * `seats` (and the same options), then replay its `trail` with `play` and
 * `undo`: see {@link CheckFailure}.
 *
 * **Limits.** `non_interference` and `undo_reveals_nothing` need `scramble`;
 * without it they are listed in `skipped`, and so is `generator` without
 * `rngOf`. Without `rngOf`, the kit does not check that the game's generator
 * did not advance during an undoable action (the contract does not say where
 * a game keeps it): it compares the author's view on the real and on a
 * scrambled state, and `scramble` also replaces the generator. So a random
 * draw that the author cannot see is not detected; such a draw teaches the
 * author nothing, but the contract still forbids it. The limit disappears
 * when the game provides `rngOf`: the `generator` check then catches it. Only
 * `Math.random`, `Date.now` and `performance.now` are intercepted:
 * `crypto.getRandomValues`, `crypto.randomUUID` and `process.hrtime` are not,
 * and `new Date()` or `Date()` is caught only when the time it reads reaches
 * the state: as a `Date` object (`json`), or as a value that differs on
 * replay (`determinism`). Without `scramble` the kit never calls `viewFor`,
 * so views are not checked at all.
 *
 * @param game - The game to check.
 * @param options - Number of games, seed, seat counts, options and step limit; see {@link CheckOptions}.
 * @returns The report: games played, steps, skipped checks and failures.
 * @throws {BoardwardenError} `invalid_seats` when a seat count is outside the game's bounds or `seats` is empty; `invalid_seed` when `seed` is not 32 hexadecimal characters; `invalid_options` when `runs` or `maxSteps` is not a valid whole number; `check_failed` when the guards cannot be installed because the runtime refuses to redefine `Math.random`, `Date.now` or `performance.now`. Whatever `options.options` throws is not caught: it is called once per seat count, before any game.
 */
export function checkGame<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  options: CheckOptions<O> = {},
): CheckReport {
  const runs = options.runs ?? DEFAULT_RUNS;
  if (!Number.isInteger(runs) || runs < 0) {
    invalidSetting('runs', runs, 'a whole number, 0 or more');
  }
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
  if (!Number.isInteger(maxSteps) || maxSteps < 1) {
    invalidSetting('maxSteps', maxSteps, 'a whole number, 1 or more');
  }
  const { min, max } = game.seats;
  const seatCounts = options.seats ?? Array.from({ length: max - min + 1 }, (_, i) => min + i);
  const bad = seatCounts.find((seats) => !Number.isInteger(seats) || seats < min || seats > max);
  if (seatCounts.length === 0 || bad !== undefined) {
    throw new BoardwardenError(
      'invalid_seats',
      `checkGame cannot play "${game.name}" with seats ${show(seatCounts)}: it supports ${String(min)} to ${String(max)}.`,
      `Pass seats as a non-empty list of whole numbers from ${String(min)} to ${String(max)}, or leave it out to check them all.`,
    );
  }
  let rng = seedRng(options.seed ?? DEFAULT_SEED);
  const given = options.options;
  const kit: Kit<S, A, V, O> = {
    ...guard(game),
    maxSteps,
    options:
      given === undefined ? undefined : new Map(seatCounts.map((seats) => [seats, given(seats)])),
  };
  const failures: CheckFailure[] = [];
  let steps = 0;
  const nextGame = (): string => {
    const [seed, next] = drawSeed(rng);
    rng = next;
    return seed;
  };
  for (let i = 0; i < runs; i++) {
    const seats = cycle(seatCounts, i);
    const played = randomGame(kit, nextGame(), seats);
    steps += played.steps;
    if (played.failure !== undefined) failures.push(played.failure);
  }
  for (const seats of seatCounts) {
    const failed = defaultGame(kit, nextGame(), seats);
    if (failed !== undefined) failures.push(failed);
  }
  const skipped: CheckName[] = [
    ...(kit.scramble === undefined ? (['non_interference', 'undo_reveals_nothing'] as const) : []),
    ...(kit.rngOf === undefined ? (['generator'] as const) : []),
  ];
  return { runs, steps, skipped, failures };
}

/** How many failures {@link assertGame} lists in its message. */
const SHOWN_FAILURES = 5;

/**
 * Runs {@link checkGame} and throws when any check fails; does nothing when
 * the game passes. Meant for a one-line test: `assertGame(myGame)`.
 *
 * The message lists the first 5 failures, each with its check, seat count,
 * step, seed and message; the hint is the first failure's hint followed by
 * how to reproduce a failure. Call `checkGame` for the full report,
 * including each failure's trail.
 *
 * @param game - The game to check.
 * @param options - As for {@link checkGame}.
 * @throws {BoardwardenError} `check_failed` when a check fails; the errors of {@link checkGame} for invalid options.
 */
export function assertGame<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  options: CheckOptions<O> = {},
): void {
  const report = checkGame(game, options);
  const [first] = report.failures;
  if (first === undefined) return;
  const count = report.failures.length;
  const lines = report.failures
    .slice(0, SHOWN_FAILURES)
    .map(
      (f) =>
        `- ${f.check} (${String(f.seats)} seats, step ${String(f.step)}, seed ${f.seed}): ${f.message}`,
    );
  if (count > SHOWN_FAILURES) {
    lines.push(
      `...and ${String(count - SHOWN_FAILURES)} more (call checkGame for the full report).`,
    );
  }
  throw new BoardwardenError(
    'check_failed',
    `"${game.name}" failed ${String(count)} check(s) over ${String(report.runs)} random games and the default-only games:\n${lines.join('\n')}`,
    `${first.hint} To reproduce a failure, call startMatch(game, { seed, seats, options }) with its seed and seats, then replay its trail (from checkGame) with play and undo.`,
  );
}
