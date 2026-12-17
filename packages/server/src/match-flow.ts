import {
  BoardwardenError,
  canonical,
  canUndo,
  committedState,
  play,
  rebuild,
  undo,
  viewOf,
} from '@boardwarden/core';
import type {
  GameDefinition,
  JournalHeader,
  Match,
  Outcome,
  Seat,
  Viewer,
} from '@boardwarden/core';
import type { Clock } from './clock.js';
import { entriesOf, readJournal } from './journal-replay.js';
import type { RoomConfig } from './config.js';
import type {
  ClientMessage,
  EndOutcome,
  ProtocolErrorCode,
  ServerMessage,
  StopReason,
} from './protocol.js';
import { fail, type Member, type Room } from './room.js';
import type { LogEntry } from './runtime.js';
import type { AutoReason, EndLine, EntryLine, Storage } from './storage.js';

/** A `state` message. */
export type StateMessage<V, A> = Extract<ServerMessage<V, A>, { type: 'state' }>;

/**
 * The `state` message of `match` for `viewer`. A seat that sees the provisional
 * actions (its own, or everyone's with `'everyone'`) gets `awaiting` and `result` from the current
 * state, the others from the committed state; `legal` always comes from the current state.
 * A spectator gets no legal action and cannot undo.
 *
 * @param game - The game of the match.
 * @param match - The match.
 * @param viewer - A seat of the match, or `'spectator'`.
 * @param provisional - Who sees the provisional actions.
 * @returns The message, at the version of the match.
 */
export function stateFor<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  match: Match<S, A, O>,
  viewer: Viewer,
  provisional: RoomConfig['provisional'],
): StateMessage<V, A> {
  const undoable = viewer !== 'spectator' && canUndo(match, viewer);
  const seen = provisional === 'everyone' || undoable ? match.state : committedState(match);
  return {
    type: 'state',
    version: match.version,
    view: viewOf(game, match, viewer, provisional),
    awaiting: game.awaiting(seen),
    legal: viewer === 'spectator' ? [] : game.legalActions(match.state, viewer),
    canUndo: undoable,
    result: game.result(seen),
  };
}

/**
 * The canonical form of what a `state` shows, its version left out: a viewer is shown a new
 * `state` only when it changes.
 */
export function keyOf(message: StateMessage<unknown, unknown>): string {
  const { view, awaiting, legal, canUndo: undoable, result } = message;
  return canonical({ view, awaiting, legal, canUndo: undoable, result });
}

/** The `state` of `match` for every seat, then for `'spectator'`. Runs game code. */
export function statesOf<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  match: Match<S, A, O>,
  provisional: RoomConfig['provisional'],
): [Viewer, StateMessage<V, A>][] {
  const viewers: Viewer[] = [
    ...Array.from({ length: match.init.seats }, (_, seat) => seat),
    'spectator',
  ];
  return viewers.map((viewer) => [viewer, stateFor(game, match, viewer, provisional)]);
}

/**
 * Records, for each viewer whose `state` shows something else than the last one it was shown,
 * the new one, and sends it to that viewer's connections, if any. A viewer whose
 * `state` is unchanged keeps its version and receives nothing.
 */
export function publish<M extends Member, T>(
  room: Room<M, T>,
  states: readonly [Viewer, StateMessage<unknown, unknown>][],
): void {
  for (const [viewer, message] of states) {
    const key = keyOf(message);
    if (room.shown.get(viewer)?.key === key) continue;
    room.shown.set(viewer, { version: message.version, key });
    if (viewer === 'spectator') {
      for (const spectator of room.spectators) spectator.send(message);
    } else {
      room.seated.get(viewer)?.send(message);
    }
  }
}

/**
 * Sends `viewer`'s `state` to one of its connections: a newcomer, or a seat answered
 * `stale_version`. While it shows what the viewer was last shown, it carries that version, so
 * that no one learns from a version that the match moved without showing it a change.
 */
export function showState<M extends Member, T>(
  room: Room<M, T>,
  member: M,
  viewer: Viewer,
  message: StateMessage<unknown, unknown>,
): void {
  const key = keyOf(message);
  const shown = room.shown.get(viewer);
  if (shown?.key === key) {
    member.send({ ...message, version: shown.version });
    return;
  }
  room.shown.set(viewer, { version: message.version, key });
  member.send(message);
}

/** The core errors that refuse a message as it is: their code goes to the client. */
function refusal(error: unknown): ProtocolErrorCode | null {
  if (!(error instanceof BoardwardenError)) return null;
  switch (error.code) {
    case 'game_over':
    case 'not_awaited':
    case 'illegal_action':
    case 'nothing_to_undo':
      return error.code;
    default:
      return null;
  }
}

/** The messages the match flow handles. */
export type FlowMessage = Extract<ClientMessage, { type: 'action' | 'undo' }>;

/** What the match flow needs from the runtime. */
export interface MatchFlowContext<S, A, V, O> {
  /** The game played in the room. */
  readonly game: GameDefinition<S, A, V, O>;
  /** Earlier versions of the game, to replay the journals they recorded. */
  readonly previousVersions: readonly GameDefinition<S, A, V, O>[];
  /** The room settings of the game. */
  readonly config: Readonly<RoomConfig>;
  /** Where the rooms and match journals are kept. */
  readonly storage: Storage;
  /** The clock. */
  readonly clock: Clock;
  /** Receives the log entries. */
  readonly log: (entry: LogEntry) => void;
}

/**
 * The match of every room of a runtime: actions, undos, automatic actions, the end, and the admin
 * tools. A match is played with the room's `definition`, else with the runtime's game.
 */
export interface MatchFlow<M extends Member, T, G = unknown> {
  /**
   * Handles `action` or `undo` from `viewer`. Refusals, in this order: `not_playing` in the
   * lobby, `game_over` once the match is over, `stale_version` (followed by the state again)
   * when the message does not carry the version `viewer` was last shown, then the
   * core's `game_over`, `not_awaited`, `illegal_action` or `nothing_to_undo`. Any other failure,
   * of the game or of the storage, gets `unavailable` and changes nothing. An action or undo
   * accepted counts as activity, and sets the room's `autoStreak` back to 0.
   */
  handle(room: Room<M, T, G>, member: M, viewer: Viewer, message: FlowMessage): Promise<void>;
  /**
   * Plays the game's `defaultAction` for `seat`, as an action of that seat, with a journal line
   * marked `auto: reason`. It does not count as activity. Call it only while the room plays a
   * match.
   *
   * @returns `false` when the game or the storage failed (logged); nothing changed then.
   */
  auto(room: Room<M, T, G>, seat: Seat, reason: AutoReason): Promise<boolean>;
  /**
   * Takes the match back to version `to`, which it must have reached, with a `rollback` line.
   *
   * @throws When the room plays no match, when the journal cannot be replayed up to `to`, or when
   * the line cannot be written; nothing changes then.
   */
  rollback(room: Room<M, T, G>, to: number): Promise<void>;
  /**
   * Stops the match: an `end` line `stopped / reason`, then the room is `over`, and everyone
   * receives `room`.
   *
   * @throws When the room plays no match, or when the end line cannot be written; nothing
   * changes then.
   */
  stop(room: Room<M, T, G>, reason: StopReason): Promise<void>;
}

/**
 * Creates the match flow of a runtime. Every function runs on the queue of
 * its room.
 *
 * An action or an undo is checked and applied in memory, and every `state` it leads to is
 * computed, so that a game that throws changes nothing. Then its line is written to the journal,
 * on the condition that the journal is at the current version. Only then does the room take the
 * new match. The room keeps, for each seat (connected or not) and for the spectators, the last
 * `state` shown; a viewer whose `state` now shows something else is shown the new one, at the
 * version of the match, and its connections receive it. A seat's next action must carry the
 * version it was last shown: so no action is applied to a situation its author has not seen, and
 * a provisional action seen only by its author moves no version the others see, not even the one
 * a reconnecting seat or a new spectator receives.
 *
 * Known limit: `legal` comes from the current state, the rest from the committed state. The core
 * guarantees only that the author is the sole awaited seat after a provisional action: a game
 * where such an action removes other seats from `awaiting` shows it to them, live, through their
 * `legal`.
 */
export function createMatchFlow<S, A, V, O, M extends Member>(
  context: MatchFlowContext<S, A, V, O>,
): MatchFlow<M, Match<S, A, O>, GameDefinition<S, A, V, O>> {
  const { game, config, storage, clock, log } = context;
  type Definition = GameDefinition<S, A, V, O>;
  type LiveRoom = Room<M, Match<S, A, O>, Definition>;

  /** The game definition the match of `room` is played with. */
  const rules = (room: LiveRoom): Definition => room.definition ?? game;

  /** The legal action of `seat` that equals `action`, key order ignored. */
  function legalMatching(
    definition: Definition,
    state: S,
    seat: Seat,
    action: unknown,
  ): A | undefined {
    const wanted = canonical(action);
    return definition.legalActions(state, seat).find((legal) => canonical(legal) === wanted);
  }

  /**
   * The action of `seat` that gets written: the legal action that equals `action`, not the object
   * received. `play` refuses the received object with the right code when none matches it.
   */
  function chosen(definition: Definition, state: S, seat: Seat, action: unknown): A {
    return legalMatching(definition, state, seat, action) ?? (action as A);
  }

  /** The match and journal line that `message` of `seat` leads to. Runs game code. */
  function step(
    definition: Definition,
    match: Match<S, A, O>,
    seat: Seat,
    message: FlowMessage,
  ): { next: Match<S, A, O>; line: EntryLine } {
    if (message.type === 'undo') {
      const next = undo(definition, match, seat);
      return { next, line: { t: 'undo', seat, version: next.version } };
    }
    const action = chosen(definition, match.state, seat, message.action);
    const next = play(definition, match, seat, action);
    return { next, line: { t: 'action', seat, action, version: next.version } };
  }

  /** What a change of the match leads to, computed in full before anything is written. */
  interface Change {
    readonly next: Match<S, A, O>;
    readonly line: EntryLine;
    readonly states: [Viewer, StateMessage<V, A>][];
    readonly outcome: Outcome;
  }

  /** The change to `next`, written as `line`. Runs game code. */
  function changeTo(definition: Definition, next: Match<S, A, O>, line: EntryLine): Change {
    const states = statesOf(definition, next, config.provisional);
    return { next, line, states, outcome: definition.result(next.state) };
  }

  /**
   * Writes the line of `change` on the condition that the journal is at `from`; only then does
   * the room take the new match, end it when it is over, and show every viewer its new state.
   *
   * @returns `false` when the line could not be written (logged, and `member` told); nothing
   * changed then.
   */
  async function commit(
    room: LiveRoom,
    id: string,
    from: number,
    change: Change,
    member: M | null,
  ): Promise<boolean> {
    try {
      await storage.appendLine(id, change.line, from);
    } catch (error) {
      log({ level: 'error', event: 'append_line_failed', room: room.record.id, error });
      if (member !== null) fail(member, 'unavailable');
      return false;
    }
    const { next, outcome, states } = change;
    room.match = next;
    if (outcome.status === 'over') {
      try {
        await storage.appendLine(id, endLine(next.version, outcome), next.version);
      } catch (error) {
        log({ level: 'error', event: 'append_line_failed', room: room.record.id, error });
      }
      await conclude(room, outcome);
    }
    publish(room, states);
    return true;
  }

  /** The end line of a match at `version`. */
  function endLine(version: number, outcome: EndOutcome): EndLine {
    return { t: 'end', version, outcome, endedAt: new Date(clock.now()).toISOString() };
  }

  /** Makes the room `over` with `outcome`, stores it, and tells everyone. */
  async function conclude(room: LiveRoom, outcome: EndOutcome): Promise<void> {
    // The match has ended whatever the storage says: the room is over even if it is not stored.
    room.record = { ...room.record, lastActivity: clock.now(), phase: 'over', ending: outcome };
    try {
      await storage.saveRoom(room.record);
    } catch (error) {
      log({ level: 'error', event: 'save_room_failed', room: room.record.id, error });
    }
    room.broadcast();
  }

  /** The match being played in `room` and its journal id; throws when there is none. */
  function current(room: LiveRoom): { match: Match<S, A, O>; id: string } {
    const { match } = room;
    const { phase, match: id } = room.record;
    if (phase !== 'playing' || match === null || id === null) {
      throw new Error(`Room ${room.record.id} is not playing a match.`);
    }
    return { match, id };
  }

  async function handle(
    room: LiveRoom,
    member: M,
    viewer: Viewer,
    message: FlowMessage,
  ): Promise<void> {
    const { match } = room;
    const { phase, match: id } = room.record;
    if (phase === 'over') {
      fail(member, 'game_over');
      return;
    }
    if (phase !== 'playing' || match === null || id === null) {
      fail(member, 'not_playing');
      return;
    }
    let change: Change;
    try {
      if (message.version !== room.shown.get(viewer)?.version) {
        const again = stateFor(rules(room), match, viewer, config.provisional);
        fail(member, 'stale_version');
        showState(room, member, viewer, again);
        return;
      }
      if (viewer === 'spectator') {
        fail(member, message.type === 'action' ? 'not_awaited' : 'nothing_to_undo');
        return;
      }
      const definition = rules(room);
      const { next, line } = step(definition, match, viewer, message);
      change = changeTo(definition, next, line);
    } catch (error) {
      const code = refusal(error);
      if (code === null) {
        log({ level: 'error', event: 'game_failed', room: room.record.id, error });
      }
      fail(member, code ?? 'unavailable');
      return;
    }
    if (!(await commit(room, id, match.version, change, member))) return;
    room.record.lastActivity = clock.now();
    room.autoStreak = 0;
  }

  async function auto(room: LiveRoom, seat: Seat, reason: AutoReason): Promise<boolean> {
    const { match, id } = current(room);
    let change: Change;
    try {
      const definition = rules(room);
      const action = chosen(
        definition,
        match.state,
        seat,
        definition.defaultAction(match.state, seat),
      );
      const next = play(definition, match, seat, action);
      change = changeTo(definition, next, {
        t: 'action',
        seat,
        action,
        version: next.version,
        auto: reason,
      });
    } catch (error) {
      log({ level: 'error', event: 'game_failed', room: room.record.id, error });
      return false;
    }
    return commit(room, id, match.version, change, null);
  }

  async function rollback(room: LiveRoom, to: number): Promise<void> {
    const { match, id } = current(room);
    const { stored, definition } = await readJournal(storage, game, context.previousVersions, id);
    const line: EntryLine = { t: 'rollback', to, version: match.version + 1 };
    const next = rebuild(definition, stored.header as JournalHeader<O>, stored.seed, [
      ...entriesOf<A>(stored),
      line,
    ]);
    const states = statesOf(definition, next, config.provisional);
    await storage.appendLine(id, line, match.version);
    room.match = next;
    room.record.lastActivity = clock.now();
    publish(room, states);
  }

  async function stop(room: LiveRoom, reason: StopReason): Promise<void> {
    const { match, id } = current(room);
    const outcome: EndOutcome = { status: 'stopped', reason };
    await storage.appendLine(id, endLine(match.version, outcome), match.version);
    await conclude(room, outcome);
  }

  return { handle, auto, rollback, stop };
}
