import type { GameDefinition, Match, Seat } from '@boardwarden/core';
import type { Clock } from './clock.js';
import type { Limits, RoomConfig } from './config.js';
import type { MatchFlow } from './match-flow.js';
import type { Member, Room, RoomTimer } from './room.js';
import type { LogEntry } from './runtime.js';
import type { AutoReason, RoomRecord } from './storage.js';

/** What the timers need from the runtime. */
export interface TimersContext<S, A, V, O, M extends Member> {
  /** The game of the runtime, played in a room without `definition`. */
  readonly game: GameDefinition<S, A, V, O>;
  /** The room settings of the game. */
  readonly config: Readonly<RoomConfig>;
  /** The limits of the runtime. */
  readonly limits: Readonly<Limits>;
  /** The clock: every timer is armed through it. */
  readonly clock: Clock;
  /** The match flow, to play the `defaultAction`s and to stop a match. */
  readonly flow: Pick<MatchFlow<M, Match<S, A, O>, GameDefinition<S, A, V, O>>, 'auto' | 'stop'>;
  /** Receives the log entries. */
  readonly log: (entry: LogEntry) => void;
  /** Whether the runtime is stopping: then no timer is armed any more. */
  readonly stopping: () => boolean;
}

/** The timers and the automatic actions of every room of a runtime. */
export interface Timers<M extends Member, T, G = unknown> {
  /**
   * Brings the room up to date after any change of it: its match, its connections or its seats.
   * Call it on the room's queue, at the end of every task that may have changed the room. A
   * deleted room (`closed`), or any room once the runtime is stopping, only has its timers
   * removed.
   *
   * @param played - The seats that have just played or undone: their turn timer starts again.
   */
  update(room: Room<M, T, G>, played?: readonly Seat[]): Promise<void>;
  /** Disarms every timer of the room, and forgets its absent seats. */
  clear(room: Room<M, T, G>): void;
}

/**
 * Whether a room has outlived its time at `now`: created more than `pendingTtlMs` ago when no
 * match was ever started in it, else without activity for more than `idleTtlMs`.
 */
export function isExpired(record: RoomRecord, now: number, limits: Readonly<Limits>): boolean {
  return record.matchNo === 0
    ? now - record.createdAt > limits.pendingTtlMs
    : now - record.lastActivity > limits.idleTtlMs;
}

/**
 * Creates the timers of a runtime. While a room plays a match:
 * - the turn timer (`turnTimeoutMs`) of a seat is armed when the seat becomes awaited, kept
 *   while it stays awaited without playing, armed again when it plays or undoes and stays
 *   awaited, and removed when it is no longer awaited; when it expires, the seat's
 *   `defaultAction` is played (`auto: 'timeout'`);
 * - the grace timer (`reconnectGraceMs`) of a seat starts when it has no connection (or when the
 *   match starts without one); when it expires, the seat is absent until it reconnects;
 * - an awaited seat that is absent, or that has left with `onLeave: 'default-actions'`, has its
 *   `defaultAction` played at once (`auto: 'absent'` or `'left'`), again as long as it stays
 *   awaited;
 * - a departure stops the match (`stopped / left`) with `onLeave: 'stop'`, or once every seat
 *   has left;
 * - more than `maxAutoActions` `defaultAction`s in a row, without an action or undo of a player,
 *   stop the match (`stopped / default_loop`).
 * Every timer runs on the room's queue; outside a match, a room has none.
 */
export function createTimers<S, A, V, O, M extends Member>(
  context: TimersContext<S, A, V, O, M>,
): Timers<M, Match<S, A, O>, GameDefinition<S, A, V, O>> {
  const { game, config, limits, clock, flow, log, stopping } = context;
  type LiveRoom = Room<M, Match<S, A, O>, GameDefinition<S, A, V, O>>;

  function disarm(timers: Map<Seat, RoomTimer>, seat: Seat): void {
    const timer = timers.get(seat);
    if (timer === undefined) return;
    clock.clearTimeout(timer.handle);
    timers.delete(seat);
  }

  /**
   * Arms the timer of `seat` in `timers`, replacing any other. When it expires, `fire` runs on
   * the room's queue, unless the timer was disarmed or replaced meanwhile.
   */
  function arm(
    room: LiveRoom,
    timers: Map<Seat, RoomTimer>,
    seat: Seat,
    ms: number,
    fire: () => Promise<void>,
  ): void {
    disarm(timers, seat);
    const timer: RoomTimer = {
      handle: clock.setTimeout(() => {
        void room.run(async () => {
          if (timers.get(seat) !== timer) return;
          timers.delete(seat);
          await fire();
        });
      }, ms),
    };
    timers.set(seat, timer);
  }

  function clear(room: LiveRoom): void {
    for (const seat of [...room.turnTimers.keys()]) disarm(room.turnTimers, seat);
    for (const seat of [...room.graceTimers.keys()]) disarm(room.graceTimers, seat);
    room.absent.clear();
    room.autoStreak = 0;
  }

  const playing = (room: LiveRoom): boolean =>
    room.record.phase === 'playing' && room.match !== null;

  /** The seats the match of `room` awaits now. */
  function awaited(room: LiveRoom, match: Match<S, A, O>): Set<Seat> {
    const definition = room.definition ?? game;
    return new Set(definition.awaiting(match.state).map((expectation) => expectation.seat));
  }

  /**
   * Plays the `defaultAction` of `seat`, or stops the match `default_loop` when `maxAutoActions`
   * were already played in a row.
   *
   * @returns Whether the action was played.
   */
  async function autoPlay(room: LiveRoom, seat: Seat, reason: AutoReason): Promise<boolean> {
    if (room.autoStreak >= limits.maxAutoActions) {
      await stop(room, 'default_loop');
      return false;
    }
    if (!(await flow.auto(room, seat, reason))) return false;
    room.autoStreak++;
    return true;
  }

  /** Stops the match; a failure is logged, and the next update tries again when it applies. */
  async function stop(room: LiveRoom, reason: 'left' | 'default_loop'): Promise<void> {
    try {
      await flow.stop(room, reason);
    } catch (error) {
      log({ level: 'error', event: 'end_match_failed', room: room.record.id, error });
    }
  }

  /** The awaited seat whose `defaultAction` must be played at once, if any. */
  function due(room: LiveRoom, match: Match<S, A, O>): { seat: Seat; reason: AutoReason } | null {
    for (const seat of awaited(room, match)) {
      if (room.record.seats[seat]?.left === true) return { seat, reason: 'left' };
      if (room.absent.has(seat)) return { seat, reason: 'absent' };
    }
    return null;
  }

  /** Starts or stops the grace timer of each seat, as its connection comes and goes. */
  function watchConnections(room: LiveRoom): void {
    const grace = config.reconnectGraceMs;
    room.record.seats.forEach((record, seat) => {
      if (room.seated.has(seat) || record.left) {
        disarm(room.graceTimers, seat);
        room.absent.delete(seat);
        return;
      }
      if (grace === null || room.absent.has(seat) || room.graceTimers.has(seat)) return;
      arm(room, room.graceTimers, seat, grace, async () => {
        room.absent.add(seat);
        await update(room);
      });
    });
  }

  /** Arms, keeps or removes the turn timer of each seat. */
  function watchTurns(room: LiveRoom, match: Match<S, A, O>, played: ReadonlySet<Seat>): void {
    const timeout = config.turnTimeoutMs;
    if (timeout === null) return;
    const now = awaited(room, match);
    for (const seat of [...room.turnTimers.keys()]) {
      if (!now.has(seat)) disarm(room.turnTimers, seat);
    }
    for (const seat of now) {
      if (room.turnTimers.has(seat) && !played.has(seat)) continue;
      // A timer still in place belongs to a seat awaited in the match being played: every task
      // that changes the room ends with `update`, which removes the others.
      arm(room, room.turnTimers, seat, timeout, async () => {
        await autoPlay(room, seat, 'timeout');
        await update(room, [seat]);
      });
    }
  }

  async function update(room: LiveRoom, played: readonly Seat[] = []): Promise<void> {
    if (room.closed || stopping()) {
      clear(room);
      return;
    }
    const { seats } = room.record;
    if (
      playing(room) &&
      seats.some((seat) => seat.left) &&
      (config.onLeave === 'stop' || seats.every((seat) => seat.left))
    ) {
      await stop(room, 'left');
      if (playing(room)) return;
    }
    // A connection back cancels the absence before any defaultAction is played.
    if (playing(room)) watchConnections(room);
    const moved = new Set(played);
    for (;;) {
      const current = room.match;
      if (current === null || !playing(room)) break;
      const next = due(room, current);
      if (next === null) break;
      if (!(await autoPlay(room, next.seat, next.reason))) break;
      moved.add(next.seat);
    }
    const { match } = room;
    if (match === null || !playing(room)) {
      clear(room);
      return;
    }
    watchTurns(room, match, moved);
  }

  return { update, clear };
}
