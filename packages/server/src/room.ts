import type { Seat, Viewer } from '@boardwarden/core';
import type { RoomConfig } from './config.js';
import {
  ERROR_TEXT,
  type ProtocolErrorCode,
  type RoomView,
  type ServerMessage,
} from './protocol.js';
import type { RoomRecord } from './storage.js';

/** A connection that has joined, or is joining, a room. */
export interface Member {
  /** Sends a message to the client. */
  send(message: ServerMessage): void;
  /** The seat taken, `'spectator'`, or `null` while the `hello` is not done. */
  viewer: Viewer | null;
}

/** What a viewer was last shown of a match (see {@link Room.shown}). */
export interface Shown {
  /** The version the `state` carried. */
  readonly version: number;
  /** The canonical form of `{ view, awaiting, legal, canUndo, result }`. */
  readonly key: string;
}

/** A timer armed for a room (see `timers.ts`): the handle the clock gave. */
export interface RoomTimer {
  /** The handle to pass to `clearTimeout`. */
  readonly handle: unknown;
}

/** Sends `code` to a member, with its fixed text from `ERROR_TEXT`. */
export function fail(member: Member, code: ProtocolErrorCode): void {
  member.send({ type: 'error', code, message: ERROR_TEXT[code] });
}

/** What a room needs to know about its game. */
export interface RoomSettings {
  /** The fewest seats the game allows. */
  readonly minSeats: number;
  /** The most seats the game allows. */
  readonly maxSeats: number;
  /** The room settings of the game. */
  readonly config: Readonly<RoomConfig>;
}

/**
 * A live room: its stored record, its match, who is connected, and its queue.
 *
 * Every change of the room runs on its queue, one task at a time, in the order the tasks were
 * queued: messages, departures, timers, the sweep and admin calls.
 *
 * @typeParam M - The members (connections) of the room.
 * @typeParam T - The match played in the room.
 * @typeParam G - The game definitions a match is played with.
 */
export class Room<M extends Member = Member, T = unknown, G = unknown> {
  /**
   * The stored form of the room; replaced only once the storage has accepted the new one. Three
   * exceptions: when a match journal was created but the room could not be stored, `matchNo` moves
   * on anyway, so that the next start does not create that journal again; a match that has ended
   * is `over` even when the room could not be stored; and `lastActivity` is updated in memory,
   * without a save (a `hello` that takes a seat or watches, a move accepted, a restore).
   */
  record: RoomRecord;
  /** The current or last match, once one has started. It never leaves the server. */
  match: T | null = null;
  /**
   * The game definition `match` is played with when `start()` restored it: the one whose version
   * recorded its journal, maybe an earlier one. A restored match goes on with the version that
   * started it. `null` for the runtime's game, which every match started by the room is played
   * with.
   */
  definition: G | null = null;
  /** The connection on each seat, if any. */
  readonly seated = new Map<Seat, M>();
  /** The connected spectators. */
  readonly spectators = new Set<M>();
  /**
   * The last `state` shown to each seat, connected or not, and to the spectators, who all share
   * one. Its version is the one the seat's next action or undo must carry, and the one a
   * newcomer receives while what it shows has not changed.
   */
  readonly shown = new Map<Viewer, Shown>();
  /** The turn timer of each awaited seat, while the match is played. */
  readonly turnTimers = new Map<Seat, RoomTimer>();
  /** The grace timer of each seat away, while the match is played. */
  readonly graceTimers = new Map<Seat, RoomTimer>();
  /** The seats away for longer than the grace delay, during the current match. */
  readonly absent = new Set<Seat>();
  /** How many `defaultAction`s were played in a row, without an action or undo of a player. */
  autoStreak = 0;
  /**
   * Set once the room is deleted. A deleted room is inert: the tasks still in its queue arm no
   * timer and write nothing for it, whatever state its match was left in.
   */
  closed = false;
  private tail: Promise<void> = Promise.resolve();

  constructor(
    record: RoomRecord,
    /**
     * The address that created the room, for the per-address cap; `null` for a room restored by
     * `start()`, since addresses are never stored.
     */
    readonly address: string | null,
    private readonly settings: RoomSettings,
    private readonly onError: (error: unknown) => void,
  ) {
    this.record = record;
  }

  /**
   * Queues a task. It starts once every task queued before it has finished. A task that throws
   * is reported to `onError` and does not stop the queue; nor does an `onError` that throws.
   *
   * @returns A promise that settles when the task has finished, and never rejects.
   */
  run(task: () => Promise<void> | void): Promise<void> {
    const next = this.tail.then(task).catch((error: unknown) => {
      try {
        this.onError(error);
      } catch {
        // Its callers never handle a rejection: the queue goes on.
      }
    });
    this.tail = next;
    return next;
  }

  /** The room as `viewer` sees it: nothing about tokens or the match state. */
  view(viewer: Viewer): RoomView {
    const { record, settings } = this;
    return {
      phase: record.phase,
      you: viewer,
      host: record.host,
      seats: record.seats.map((seat, i) => ({ connected: this.seated.has(i), left: seat.left })),
      spectators: this.spectators.size,
      optionsBy: settings.config.optionsBy,
      minSeats: settings.minSeats,
      maxSeats: settings.maxSeats,
      options: record.options,
      proposal:
        record.proposal === null
          ? null
          : {
              n: record.proposal.n,
              options: record.proposal.options,
              by: record.proposal.by,
              accepted: [...record.proposal.accepted],
            },
      matchNo: record.matchNo,
      rematch: [...record.rematch],
      ending: record.ending,
    };
  }

  /** Calls `fn` for every connected seat, in seat order, then for every spectator. */
  forEach(fn: (member: M, viewer: Viewer) => void): void {
    for (let seat = 0; seat < this.record.seats.length; seat++) {
      const member = this.seated.get(seat);
      if (member !== undefined) fn(member, seat);
    }
    for (const spectator of this.spectators) fn(spectator, 'spectator');
  }

  /** Sends `room` to every connected seat, in seat order, then to every spectator. */
  broadcast(): void {
    this.forEach((member, viewer) => {
      member.send({ type: 'room', room: this.view(viewer) });
    });
  }

  /**
   * Moves the connected seats to a new seat order: the seat `order[i]` becomes seat `i`. A seat
   * missing from `order` is forgotten. Call it once `record.seats` has the new order.
   *
   * @returns The members whose seat number changed, each with its new seat.
   */
  reseat(order: readonly Seat[]): { member: M; seat: Seat }[] {
    const before = new Map(this.seated);
    this.seated.clear();
    const moved: { member: M; seat: Seat }[] = [];
    order.forEach((old, seat) => {
      const member = before.get(old);
      if (member === undefined) return;
      this.seated.set(seat, member);
      member.viewer = seat;
      if (old !== seat) moved.push({ member, seat });
    });
    return moved;
  }

  /** Forgets a member that has left, and tells the others. A member already replaced is ignored. */
  detach(member: M): void {
    const { viewer } = member;
    const removed =
      viewer === 'spectator'
        ? this.spectators.delete(member)
        : viewer !== null && this.seated.get(viewer) === member && this.seated.delete(viewer);
    if (removed) this.broadcast();
  }
}
