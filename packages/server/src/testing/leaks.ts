import { canonical, canUndo, committedState, deriveSeed, rebuild } from '@boardwarden/core';
import type { GameDefinition, JournalHeader, Match, Seat, Viewer } from '@boardwarden/core';
import { DEFAULT_LIMITS, DEFAULT_ROOM_CONFIG, type RoomConfig } from '../config.js';
import { historyFor } from '../history.js';
import { entriesOf, replay } from '../journal-replay.js';
import { keyOf, statesOf, type StateMessage } from '../match-flow.js';
import { memoryStorage } from '../memory-storage.js';
import {
  ERROR_TEXT,
  PROTOCOL_VERSION,
  type RoomView,
  type ServerMessage,
  type StopReason,
} from '../protocol.js';
import type { StoredMatch } from '../storage.js';
import { hashToken } from '../tokens.js';
import { simulate, type Probe, type SimulationOptions } from './simulate.js';

/**
 * What {@link checkMessageLeaks} found: nothing, or the first message that leaks, with its
 * recipient (the viewer it joined as), its index among the messages sent, its type and why.
 */
export type LeakReport =
  | {
      /** No message leaks. */
      readonly ok: true;
    }
  | {
      /** A message leaks. */
      readonly ok: false;
      /** The viewer its recipient joined as. */
      readonly to: Viewer;
      /** Its index among the messages sent, all recipients together. */
      readonly index: number;
      /** Its type. */
      readonly type: ServerMessage['type'];
      /** Why it leaks. */
      readonly reason: string;
    };

/** What a probed simulation observed: what {@link findLeaks} checks (internal). */
export interface Observation {
  /** Every message sent, in order, with its recipient: the viewer it joined as. */
  readonly messages: readonly { readonly to: Viewer; readonly message: ServerMessage }[];
  /** The matches of the room, by number. */
  readonly matches: ReadonlyMap<number, StoredMatch>;
  /** The token of each seat, by the seat it joined as. */
  readonly tokens: ReadonlyMap<Seat, string>;
  /** The settings of the room. */
  readonly room: Readonly<RoomConfig>;
  /** The most entries in one page of history. */
  readonly maxHistoryEntries: number;
  /** Every options a client set (at the room's creation, or in `options`), as JSON. */
  readonly options: readonly unknown[];
}

/** The illegal action the probes send (no game has it among its legal actions). */
const ILLEGAL = { __boardwarden_probe: 'illegal' } as const;

/** On how many scrambled states the fields of a `state` other than its view are checked. */
const SCRAMBLES = 3;

/** A `welcome` message. */
type Welcome = Extract<ServerMessage, { type: 'welcome' }>;

/** Every reason to stop a match (the compiler keeps it in step with `StopReason`). */
const STOP_REASONS: Readonly<Record<StopReason, true>> = {
  left: true,
  expired: true,
  admin: true,
  game_version_unavailable: true,
  journal_unreadable: true,
  default_loop: true,
};

/** Every phase of a room (the compiler keeps it in step with `RoomView`). */
const PHASES: Readonly<Record<RoomView['phase'], true>> = {
  lobby: true,
  playing: true,
  over: true,
};

/** Whether `value` is a whole number from 0 to `count - 1`. */
const isIndex = (value: unknown, count: number): boolean =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < count;

/** The keys of each message type: those it must have, then those it may have. */
const KEYS = {
  welcome: [['type', 'protocol', 'seat'], ['token']],
  room: [['type', 'room'], []],
  state: [['type', 'version', 'view', 'awaiting', 'legal', 'canUndo', 'result'], []],
  error: [['type', 'code', 'message'], []],
  history: [['type', 'entries', 'next'], []],
} as const;

/**
 * The keys of a room view, but `options`: absent from its JSON while no options are set
 * (`undefined`).
 */
const ROOM_KEYS = [
  'phase',
  'you',
  'host',
  'seats',
  'spectators',
  'optionsBy',
  'minSeats',
  'maxSeats',
  'proposal',
  'matchNo',
  'rematch',
  'ending',
];

/** The keys of a proposal, in a room view. */
const PROPOSAL_KEYS = ['n', 'options', 'by', 'accepted'];

const named = (viewer: Viewer): string =>
  viewer === 'spectator' ? 'the spectator' : `seat ${String(viewer)}`;

/** Whether `a`, sent as JSON, is `b`, key order ignored. */
const sameWire = (a: unknown, b: unknown): boolean =>
  canonical(JSON.parse(JSON.stringify(a))) === canonical(b);

/**
 * What `value`, called `what`, has more or less than the keys of `kind`, or `null`.
 *
 * @param optional - The keys it may have, besides `required`.
 */
function keysProblem(
  value: unknown,
  what: string,
  kind: string,
  required: readonly string[],
  optional: readonly string[] = [],
): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return `${what} is not ${kind}`;
  }
  const keys = Object.keys(value);
  const extra = keys.find((key) => !required.includes(key) && !optional.includes(key));
  if (extra !== undefined) return `${what} has the key "${extra}", which ${kind} does not have`;
  const missing = required.find((key) => !keys.includes(key));
  return missing === undefined ? null : `${what} lacks the key "${missing}" of ${kind}`;
}

/** Check (b): what `message` has more or less than the keys of its type, or `null`. */
function shapeProblem(message: ServerMessage): string | null {
  if (message.type === 'diff') return 'a diff is never sent in protocol version 1';
  if (!Object.hasOwn(KEYS, message.type)) return 'its type is not one of the protocol';
  const [required, optional] = KEYS[message.type];
  const own = keysProblem(message, 'it', `a ${message.type}`, required, optional);
  if (own !== null) return own;
  switch (message.type) {
    case 'history':
      return firstProblem(message.entries, (entry) =>
        keysProblem(entry, 'an entry', 'a history entry', ['version', 'view']),
      );
    case 'room': {
      const { room } = message;
      return (
        keysProblem(room, 'its room', 'a room view', ROOM_KEYS, ['options']) ??
        firstProblem(room.seats, (seat) =>
          keysProblem(seat, 'a seat of its room', 'a seat', ['connected', 'left']),
        ) ??
        (room.proposal === null
          ? null
          : keysProblem(room.proposal, 'its proposal', 'a proposal', PROPOSAL_KEYS))
      );
    }
    default:
      return null;
  }
}

/** The first problem `check` finds in `items`, or `null`. */
function firstProblem<T>(items: readonly T[], check: (item: T) => string | null): string | null {
  for (const item of items) {
    const problem = check(item);
    if (problem !== null) return problem;
  }
  return null;
}

/** Check (d): what is wrong with the code or the text of an `error`, or `null`. */
function errorProblem(message: ServerMessage): string | null {
  if (message.type !== 'error') return null;
  const { code } = message;
  if (!Object.hasOwn(ERROR_TEXT, code)) return `its code "${code}" is not a protocol error code`;
  return message.message === ERROR_TEXT[code] ? null : `its text is not ERROR_TEXT.${code}`;
}

/** Check (a): the secret that `message`, sent to `to`, contains, or `null`. */
function secretProblem(
  message: ServerMessage,
  to: Viewer,
  { matches, tokens }: Observation,
): string | null {
  const text = JSON.stringify(message);
  for (const [matchNo, { seed }] of matches) {
    if (text.includes(seed)) return `it contains the seed of match ${String(matchNo)}`;
  }
  for (const [seat, token] of tokens) {
    if (seat === to) continue;
    if (text.includes(token)) return `it contains the token of seat ${String(seat)}`;
    if (text.includes(hashToken(token)))
      return `it contains the token hash of seat ${String(seat)}`;
  }
  return null;
}

/** A `state` a viewer was shown, and the match it was computed on. */
interface Shown<S, A, O> {
  readonly state: StateMessage<unknown, unknown>;
  readonly match: Match<S, A, O>;
}

/**
 * The `state`s each viewer of `stored` was shown, by version: the journal replayed version by
 * version, as the restore does, and a `state` kept whenever it shows something else than the
 * last one, as the runtime decides it (`keyOf`).
 */
function shownStates<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  stored: StoredMatch,
  provisional: RoomConfig['provisional'],
): Map<Viewer, Map<number, Shown<S, A, O>>> {
  const shown = new Map<Viewer, Map<number, Shown<S, A, O>>>();
  const last = new Map<Viewer, string>();
  const header = stored.header as JournalHeader<O>;
  for (const match of replay(game, header, stored.seed, entriesOf<A>(stored))) {
    for (const [viewer, state] of statesOf(game, match, provisional)) {
      const key = keyOf(state);
      if (last.get(viewer) === key) continue;
      last.set(viewer, key);
      const versions = shown.get(viewer) ?? new Map<number, Shown<S, A, O>>();
      shown.set(viewer, versions.set(match.version, { state, match }));
    }
  }
  return shown;
}

/**
 * The check with `scramble`: what of `awaiting`, `result` and `legal` in `shown`, shown to
 * `viewer`, changes when what it cannot see is scrambled, or `null`. Each field is computed again
 * on the state it comes from: `awaiting` and `result` on the state the viewer sees
 * (the current one if it sees the provisional actions, else the committed one), `legal` on the
 * current state.
 */
function scrambleProblem<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  { state, match }: Shown<S, A, O>,
  viewer: Viewer,
  provisional: RoomConfig['provisional'],
  seed: string,
): string | null {
  if (game.scramble === undefined) return null;
  const sees = provisional === 'everyone' || (viewer !== 'spectator' && canUndo(match, viewer));
  const seen = sees ? match.state : committedState(match);
  const changes = (field: string): string =>
    `its ${field} changes when what ${named(viewer)} cannot see is scrambled`;
  for (let n = 0; n < SCRAMBLES; n++) {
    const blur = deriveSeed(seed, `leak-scramble-${String(n)}`);
    const blurred = game.scramble(seen, viewer, blur);
    if (canonical(game.awaiting(blurred)) !== canonical(state.awaiting)) return changes('awaiting');
    if (canonical(game.result(blurred)) !== canonical(state.result)) return changes('result');
    if (viewer === 'spectator') continue;
    const legal = game.legalActions(game.scramble(match.state, viewer, blur), viewer);
    if (canonical(legal) !== canonical(state.legal)) return changes('legal actions');
  }
  return null;
}

/**
 * Checks every message of `observation` (internal: {@link checkMessageLeaks} runs it on a probed
 * simulation): see {@link checkMessageLeaks} for the checks. A `state` or a `history` is checked
 * against the match its recipient last received a `room` of, and for the seat its last `welcome`
 * gave it.
 *
 * @returns The first message that leaks, or `{ ok: true }`.
 */
export function findLeaks<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  observation: Observation,
): LeakReport {
  const { messages, matches, room: config, maxHistoryEntries, tokens } = observation;
  const { provisional } = config;
  const shownByMatch = new Map<number, Map<Viewer, Map<number, Shown<S, A, O>>>>();
  const results = new Map<number, unknown>();
  /** The seat each recipient has now, and the match it was last told of. */
  const seatOf = new Map<Viewer, Viewer>();
  const matchOf = new Map<Viewer, number>();
  /** Whether a client set `options`. */
  const set = (options: unknown): boolean =>
    observation.options.some((sent) => canonical(sent) === canonical(options));

  /** Check (e) on a `welcome` sent to `to`. */
  function welcomeProblem(message: Welcome, to: Viewer): string | null {
    // What was received is checked, not what its type promises.
    const protocol: unknown = message.protocol;
    if (protocol !== PROTOCOL_VERSION) {
      return `its protocol is not ${String(PROTOCOL_VERSION)}`;
    }
    const { seat, token } = message;
    if (to === 'spectator' ? seat !== 'spectator' : !isIndex(seat, game.seats.max)) {
      return `it gives ${named(to)} the seat ${JSON.stringify(seat)}`;
    }
    const own = to === 'spectator' ? undefined : tokens.get(to);
    return token === undefined || token === own
      ? null
      : 'it carries a token that is not the one of its recipient';
  }

  /** Check (e) on how match `matchNo` ended, as a room view tells it. */
  function endingProblem(ending: RoomView['ending'], matchNo: number): string | null {
    if (ending === null) return null;
    if (ending.status === 'stopped') {
      return (
        keysProblem(ending, 'its ending', 'a stop', ['status', 'reason']) ??
        (Object.hasOwn(STOP_REASONS, ending.reason)
          ? null
          : `its ending reason ${JSON.stringify(ending.reason)} is not a stop reason`)
      );
    }
    const stored = matches.get(matchNo);
    if (stored === undefined) return `match ${String(matchNo)} is unknown`;
    if (!results.has(matchNo)) {
      const header = stored.header as JournalHeader<O>;
      const last = rebuild(game, header, stored.seed, entriesOf<A>(stored));
      results.set(matchNo, game.result(last.state));
    }
    return sameWire(results.get(matchNo), ending)
      ? null
      : `its ending is not what result gives at the end of match ${String(matchNo)}`;
  }

  /** Check (e) on a room view sent to `to`. */
  function roomProblem(room: RoomView, to: Viewer): string | null {
    const viewer = seatOf.get(to) ?? to;
    const count = room.seats.length;
    const notSeat = (what: string, value: unknown): string | null =>
      isIndex(value, count) ? null : `its ${what} ${String(value)} is not a seat of the room`;
    const { proposal } = room;
    return (
      (Object.hasOwn(PHASES, room.phase)
        ? null
        : `its phase ${JSON.stringify(room.phase)} is not a phase`) ??
      (room.you === viewer
        ? null
        : `it names ${JSON.stringify(room.you)} as its viewer, not ${named(viewer)}`) ??
      (count >= 1 && count <= game.seats.max
        ? null
        : `it has ${String(count)} seats, not 1 to ${String(game.seats.max)}`) ??
      (viewer === 'spectator' ? null : notSeat('viewer', viewer)) ??
      notSeat('host', room.host) ??
      firstProblem(room.seats, ({ connected, left }) =>
        typeof connected === 'boolean' && typeof left === 'boolean'
          ? null
          : 'a seat of its room is not two booleans',
      ) ??
      (isIndex(room.spectators, config.spectators + 1)
        ? null
        : `its spectators are not 0 to ${String(config.spectators)}`) ??
      (room.optionsBy === config.optionsBy ? null : `its optionsBy is not ${config.optionsBy}`) ??
      (room.minSeats === game.seats.min ? null : `its minSeats is not ${String(game.seats.min)}`) ??
      (room.maxSeats === game.seats.max ? null : `its maxSeats is not ${String(game.seats.max)}`) ??
      (room.options === undefined || set(room.options)
        ? null
        : 'its options are none that a client set') ??
      (proposal === null
        ? null
        : ((set(proposal.options) ? null : 'its proposal options are none that a client set') ??
          (Number.isInteger(proposal.n) && proposal.n >= 1
            ? null
            : 'its proposal number is not a whole number from 1') ??
          notSeat('proposal author', proposal.by) ??
          firstProblem(proposal.accepted, (seat) => notSeat('acceptance', seat)))) ??
      (Number.isInteger(room.matchNo) && room.matchNo >= 0
        ? null
        : 'its matchNo is not a whole number') ??
      firstProblem(room.rematch, (seat) => notSeat('rematch', seat)) ??
      endingProblem(room.ending, room.matchNo)
    );
  }

  /** Check (e): the values of a `welcome` or a `room` that the protocol, the game or the room fix. */
  function valueProblem(message: ServerMessage, to: Viewer): string | null {
    if (message.type === 'welcome') return welcomeProblem(message, to);
    return message.type === 'room' ? roomProblem(message.room, to) : null;
  }

  /** Check (c), and the check with `scramble`, on a `state` or a `history`. */
  function contentProblem(message: ServerMessage, to: Viewer): string | null {
    if (message.type !== 'state' && message.type !== 'history') return null;
    const matchNo = matchOf.get(to) ?? 0;
    const stored = matches.get(matchNo);
    if (stored === undefined) {
      return matchNo === 0 ? 'it comes before any match' : `match ${String(matchNo)} is unknown`;
    }
    const seat = seatOf.get(to) ?? to;
    const journal = `the journal of match ${String(matchNo)}`;
    if (message.type === 'history') {
      const [first] = message.entries;
      if (first === undefined) {
        return message.next === null ? null : 'it is an empty page that names a next one';
      }
      const from = first.version - 1;
      const page = historyFor(game, stored, seat, provisional, from, maxHistoryEntries);
      // The journal may have grown since: a last page must be the start of the page computed now.
      const { entries } = page;
      const then =
        message.next === null
          ? { ...page, entries: entries.slice(0, message.entries.length), next: null }
          : page;
      return sameWire(then, message)
        ? null
        : `it differs from what historyFor computes from ${journal} after version ${String(from)}`;
    }
    const shown = shownByMatch.get(matchNo) ?? shownStates(game, stored, provisional);
    shownByMatch.set(matchNo, shown);
    const { version } = message;
    const entry = shown.get(seat)?.get(version);
    if (entry === undefined) {
      return `${named(seat)} was shown no change of match ${String(matchNo)} at version ${String(version)}`;
    }
    if (!sameWire(entry.state, message)) {
      return `it differs from what stateFor computes from ${journal} at version ${String(version)}`;
    }
    return scrambleProblem(game, entry, seat, provisional, stored.seed);
  }

  for (const [index, { to, message }] of messages.entries()) {
    const reason =
      shapeProblem(message) ??
      errorProblem(message) ??
      secretProblem(message, to, observation) ??
      valueProblem(message, to) ??
      contentProblem(message, to);
    if (reason !== null) return { ok: false, to, index, type: message.type, reason };
    if (message.type === 'welcome') seatOf.set(to, message.seat);
    if (message.type === 'room') matchOf.set(to, message.room.matchNo);
  }
  return { ok: true };
}

/**
 * The probes of {@link checkMessageLeaks}. Each seat, at its turns, before it plays: reconnects
 * with its token and `since`; sends an action at a version it was not shown (the one before, or
 * 1 at version 0); sends the illegal action `{ __boardwarden_probe: 'illegal' }`; and, the first
 * time it can, undoes. At the end, every client connected asks for its history from 0, then
 * every seat connected asks for a rematch, if the match is over. `tokens` receives the token of
 * each seat.
 */
function leakProbe<V>(tokens: Map<Seat, string>): Probe<V> {
  type Kind = 'reconnect' | 'stale' | 'illegal' | 'undo';
  const done = new Map<Seat, Set<Kind>>();
  return {
    beforePlay(player, state, tools) {
      const probed = done.get(player.viewer) ?? new Set<Kind>();
      done.set(player.viewer, probed);
      /** Whether `kind` is still to be probed for this seat; it is not any more. */
      const first = (kind: Kind): boolean => {
        if (probed.has(kind)) return false;
        probed.add(kind);
        return true;
      };
      const { version } = state;
      if (first('reconnect')) {
        tools.reconnect(player);
      } else if (first('stale')) {
        const stale = version === 0 ? 1 : version - 1;
        tools.send(player, { type: 'action', version: stale, action: ILLEGAL }, 'stale_version');
      } else if (first('illegal')) {
        tools.send(player, { type: 'action', version, action: ILLEGAL }, 'illegal_action');
      } else if (state.canUndo && first('undo')) {
        tools.send(player, { type: 'undo', version });
      } else {
        return false;
      }
      return true;
    },
    async atEnd(seats, spectator, tools) {
      for (const seat of seats) tokens.set(seat.viewer, seat.token);
      const clients = [...seats, ...(spectator === null ? [] : [spectator])];
      for (const client of clients.filter(({ connected }) => connected)) {
        tools.send(client, { type: 'history', from: 0 });
        await tools.settle();
      }
      if (!seats.some(({ state }) => state?.result.status === 'over')) return;
      for (const seat of seats.filter(({ connected }) => connected)) {
        tools.send(seat, { type: 'rematch' });
        await tools.settle();
      }
    },
  };
}

/**
 * Plays `game` with `simulateMatch` and the probes of {@link checkMessageLeaks}, and gathers
 * what is needed to check the messages sent (internal).
 */
export async function observeMatch<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  options: SimulationOptions,
): Promise<Observation> {
  const storage = options.storage ?? memoryStorage();
  const tokens = new Map<Seat, string>();
  const report = await simulate(game, { ...options, storage }, leakProbe<V>(tokens));
  const matches = new Map<number, StoredMatch>();
  for (const { message } of report.messages) {
    if (message.type !== 'room' || message.room.matchNo === 0) continue;
    const { matchNo } = message.room;
    if (matches.has(matchNo)) continue;
    const stored = await storage.readMatch(`${report.roomId}-${String(matchNo)}`);
    if (stored !== null) matches.set(matchNo, stored);
  }
  return {
    messages: report.messages,
    matches,
    tokens,
    room: { ...DEFAULT_ROOM_CONFIG, ...options.room },
    maxHistoryEntries: { ...DEFAULT_LIMITS, ...options.limits }.maxHistoryEntries,
    // The simulation sets its options at the room's creation, and proposes the same.
    options: options.options === undefined ? [] : [JSON.parse(JSON.stringify(options.options))],
  };
}

/**
 * The leak test of every message the runtime sends: no client is sent what it must not see. Plays
 * a match of `game` with `simulateMatch` and `options`, with probes added: each seat, at its
 * turns, reconnects (with its token and `since`), sends an action at a version it was not shown,
 * sends the illegal action `{ __boardwarden_probe: 'illegal' }`, and undoes the first time it can;
 * at the end, every client connected asks for its `history` from 0, and every seat asks for a
 * rematch. The errors the probes provoke do not fail the simulation. Then it checks each message
 * sent to each viewer, whatever its type:
 * - (a) its JSON text contains neither the seed of a match, nor the token or the token hash of
 *   another seat;
 * - (b) it has exactly the keys of its type of `ServerMessage`, and so has its room view (no
 *   `seed` or `match` added, for example); a `diff` is never sent;
 * - (c) each `state` equals what `stateFor` computes from the journal for its viewer, at a version
 *   where what that viewer is shown changed; each `history` page equals what
 *   `historyFor` computes (a last page, the start of it: the journal has grown since);
 * - (d) the text of an `error` is exactly `ERROR_TEXT[code]`;
 * - (e) the values of a `welcome` and a `room` that the protocol, the game, the room settings or
 *   the clients fix: the protocol version; the seat given (a seat of the game to a seat,
 *   `'spectator'` to the spectator) and the token (only the recipient's own); the phase; `you`
 *   (the recipient's seat now); the seat count, `host`, the proposal's author and acceptances,
 *   and `rematch`, seats of the room; each seat's `connected` and `left` booleans; `spectators`
 *   within the room's limit; `optionsBy`, `minSeats` and `maxSeats` those of the room and game;
 *   `options` and the proposal's options, absent or options a client set; `matchNo`, a whole
 *   number; `ending`, `null`, a stop with a `StopReason`, or exactly what `result` gives at the
 *   end of the match, recomputed from its journal;
 * - with `scramble`: the `awaiting`, `result` and `legal` of each `state` are the same on states
 *   where what its viewer cannot see is scrambled (3 scrambles per `state`).
 *
 * What it proves, on this one match (its seed, the simulated players' choices, the probes): the
 * runtime sends no secret of its own (seed, tokens) and nothing outside the protocol's keys; no
 * text but the fixed error texts; in `state` and `history`, nothing but what `stateFor` and
 * `historyFor` compute from the journal; in `welcome` and `room`, values within the sets above,
 * so no game data but the match's final `result` and the options clients set. With `scramble`,
 * the fields of a `state` other than its view reveal nothing hidden from its viewer.
 *
 * What it does not prove:
 * - which of the allowed values a `room` carries: who is `connected`, how many `spectators`,
 *   which seats accepted or asked for a rematch, `matchNo` and the proposal number are checked
 *   only in range, not against what happened;
 * - anything about when and how often messages are sent: a `room` or an unchanged `state` sent
 *   again passes, so the timing of an opponent's provisional action is not checked here (the
 *   runtime's own tests of per-viewer versions are); the messages sent while the runtime closes,
 *   after the probes, are not checked;
 * - that `viewFor` hides what it should: (c) compares the runtime's `state`s with the same
 *   functions the runtime uses. Run `checkGame` (its `non_interference` check) for that;
 * - without `scramble`, anything about `awaiting`, `legal` and `result`;
 * - the known limit of `stateFor` (`legal` from the current state, the rest from the committed
 *   one): `legal` is scrambled on the current state, so in a game where another seat's
 *   provisional action changes a seat's legal actions, that change is not found;
 * - anything about the paths this match does not take: other seeds and choices, the admin tools,
 *   a restart, a seat that leaves, a lobby refused.
 *
 * @param game - The game.
 * @param options - As for `simulateMatch`.
 * @returns `{ ok: true }`, or the first message that leaks.
 * @throws What `simulateMatch` throws, also when a probe does not get the error it provoked.
 */
export async function checkMessageLeaks<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  options: SimulationOptions,
): Promise<LeakReport> {
  return findLeaks(game, await observeMatch(game, options));
}

/**
 * Runs {@link checkMessageLeaks} and throws when a message leaks: a one-line test.
 *
 * @param game - The game.
 * @param options - As for `simulateMatch`.
 * @throws Error naming the message and why it leaks; its `cause` is the {@link LeakReport}. What
 * {@link checkMessageLeaks} throws.
 */
export async function assertNoMessageLeaks<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  options: SimulationOptions,
): Promise<void> {
  const report = await checkMessageLeaks(game, options);
  if (report.ok) return;
  const { to, index, type, reason } = report;
  throw new Error(
    `assertNoMessageLeaks: message ${String(index)}, a ${type} sent to ${named(to)}, leaks: ${reason}`,
    { cause: report },
  );
}
