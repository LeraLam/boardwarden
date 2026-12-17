import { BoardwardenError, journalHeader, startMatch } from '@boardwarden/core';
import type { GameDefinition, Match, MatchInit, Seat, Viewer } from '@boardwarden/core';
import type { Clock } from './clock.js';
import type { RoomConfig } from './config.js';
import { publish, statesOf } from './match-flow.js';
import { PROTOCOL_VERSION, type ClientMessage } from './protocol.js';
import { fail, type Member, type Room } from './room.js';
import type { LogEntry } from './runtime.js';
import type { RoomRecord, Storage } from './storage.js';

/** Options the game accepted: the copy kept as sent, and what the game made of it. */
export interface CheckedOptions<O> {
  /** A copy of the options as sent, to store and show. */
  readonly raw: unknown;
  /** The options returned by the game's `parseOptions`, to start a match with. */
  readonly parsed: O;
}

/**
 * Checks raw options with the game's `parseOptions` for `seats` seats. A game without
 * `parseOptions` accepts only `undefined`. The game parses a copy of its own, so a game that
 * changes what it receives does not change the copy kept.
 *
 * @returns The checked options, or `null` when the game refuses them. An exception other than a
 * `BoardwardenError` `invalid_options` is also a refusal, and is logged as `parse_options_failed`.
 */
export function checkOptions<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  raw: unknown,
  seats: number,
  log: (entry: LogEntry) => void,
): CheckedOptions<O> | null {
  if (game.parseOptions === undefined) {
    return raw === undefined ? { raw: undefined, parsed: undefined as O } : null;
  }
  try {
    const kept: unknown = structuredClone(raw);
    return { raw: kept, parsed: game.parseOptions(structuredClone(raw), seats) };
  } catch (error) {
    if (!(error instanceof BoardwardenError && error.code === 'invalid_options')) {
      log({ level: 'error', event: 'parse_options_failed', error });
    }
    return null;
  }
}

/** The messages the lobby handles; each only in phase `lobby`. */
export type LobbyMessage = Extract<ClientMessage, { type: 'options' | 'accept' | 'start' }>;

/** What the lobby needs from the runtime. */
export interface LobbyContext<S, A, V, O, M extends Member> {
  /** The game played in the room. */
  readonly game: GameDefinition<S, A, V, O>;
  /** The room settings of the game. */
  readonly config: Readonly<RoomConfig>;
  /** Where the rooms and match journals are kept. */
  readonly storage: Storage;
  /** The clock. */
  readonly clock: Clock;
  /** Makes the seed of a new match. */
  readonly newSeed: () => string;
  /** A random integer from 0 to `max - 1`, to draw the seat order of a rematch. */
  readonly randomInt: (max: number) => number;
  /** Receives the log entries. */
  readonly log: (entry: LogEntry) => void;
  /** Lets go of a member that has left its room: it no longer belongs to any room. */
  readonly dismiss: (member: M) => void;
}

/** The lobby of every room of a runtime: options, proposals, departures, match start and rematch. */
export interface Lobby<M extends Member, T, G = unknown> {
  /**
   * Handles `options`, `accept` or `start` from `viewer`, in a room in phase `lobby`.
   * - `optionsBy: 'host'`: the host sets the options and starts the match.
   * - `optionsBy: 'proposal'`: any seat proposes options, and the match starts as soon as every
   *   seat not left has accepted the last proposal and `seats.min` is reached.
   */
  handle(room: Room<M, T, G>, member: M, viewer: Viewer, message: LobbyMessage): Promise<void>;
  /**
   * `viewer` leaves the room, in any phase. A spectator just goes. A seat is marked left: if it
   * was the host, the smallest seat not left becomes the host. The member receives the room one
   * last time, then belongs to no room. What a departure does to a match being played is up to
   * the timers (`timers.ts`).
   */
  leave(room: Room<M, T, G>, member: M, viewer: Viewer): Promise<void>;
  /**
   * `viewer` asks for a rematch, in phase `over`. Refusals: `not_playing` in the lobby,
   * `not_lobby` during a match, `no_rematch` from a spectator or once a seat has left. Once every
   * seat has asked, the room draws a new seat order with `seats: 'shuffle'` (every connected seat
   * then receives a new `welcome`, without token), then starts the next match with the same
   * options (`options: 'keep'`) or goes back to the lobby without proposal
   * (`options: 'renegotiate'`). The same request again retries a start that failed.
   */
  rematch(room: Room<M, T, G>, member: M, viewer: Viewer): Promise<void>;
}

/** The seats not left, in seat order. */
function remaining(record: RoomRecord): Seat[] {
  return record.seats.flatMap((seat, i) => (seat.left ? [] : [i]));
}

/** `seats` in a random order, drawn with `randomInt`. */
function drawn(seats: readonly Seat[], randomInt: (max: number) => number): Seat[] {
  const pool = [...seats];
  const order: Seat[] = [];
  while (pool.length > 0) order.push(...pool.splice(randomInt(pool.length), 1));
  return order;
}

/**
 * `record` without its seats left: the others keep their order, and the host and the proposal
 * are renumbered. A proposal whose author left is dropped. With every seat left, the host is `-1`
 * until a newcomer takes it.
 *
 * @returns The new record, and `order`: the old number of each new seat.
 */
export function compact(record: RoomRecord): { record: RoomRecord; order: Seat[] } {
  return reorder(record, remaining(record));
}

/**
 * `record` with the seats of `order` only, in that order (seat `order[i]` becomes seat `i`); the
 * host and the proposal are renumbered, and a proposal whose author is dropped is dropped.
 *
 * @returns The new record, and `order`.
 */
function reorder(record: RoomRecord, order: Seat[]): { record: RoomRecord; order: Seat[] } {
  const { proposal } = record;
  const by = proposal === null ? -1 : order.indexOf(proposal.by);
  return {
    order,
    record: {
      ...record,
      host: order.indexOf(record.host),
      seats: order.flatMap((old) => record.seats.slice(old, old + 1)),
      proposal:
        proposal === null || by < 0
          ? null
          : {
              ...proposal,
              by,
              accepted: proposal.accepted.flatMap((seat) => {
                const now = order.indexOf(seat);
                return now < 0 ? [] : [now];
              }),
            },
    },
  };
}

/**
 * Moves the connections of `room` to a new seat order (see {@link compact}): each connection whose
 * seat number changed, or every seated connection with `everyone`, receives a new `welcome`,
 * without token. What the seats were shown of a match is forgotten, since it is kept by seat
 * number.
 */
export function renumber<M extends Member, T>(
  room: Room<M, T>,
  order: readonly Seat[],
  everyone = false,
): void {
  const moved = room.reseat(order);
  room.shown.clear();
  const told = everyone ? [...room.seated].map(([seat, member]) => ({ member, seat })) : moved;
  for (const { member, seat } of told) {
    member.send({ type: 'welcome', protocol: PROTOCOL_VERSION, seat });
  }
}

/**
 * Creates the lobby of a runtime. Every function runs on the queue of its room.
 *
 * A match starts thus: the options are parsed again for the real seat count; the match is
 * created with a new seed; its journal `<roomId>-<matchNo>` is created; the seats left are
 * dropped (the others keep their order, or take the order drawn for a rematch, and each
 * connection whose seat number changed receives a new `welcome`); the room, now `playing`, is
 * stored; then every connection receives `room`, and `state`.
 */
export function createLobby<S, A, V, O, M extends Member>(
  context: LobbyContext<S, A, V, O, M>,
): Lobby<M, Match<S, A, O>, GameDefinition<S, A, V, O>> {
  const { game, config, storage, clock, log } = context;
  type LiveRoom = Room<M, Match<S, A, O>, GameDefinition<S, A, V, O>>;

  /** Stores `record`, then makes it the room's. On failure, logs and tells `member`. */
  async function save(room: LiveRoom, record: RoomRecord, member: M | null): Promise<boolean> {
    try {
      await storage.saveRoom(record);
    } catch (error) {
      log({ level: 'error', event: 'save_room_failed', room: record.id, error });
      if (member !== null) fail(member, 'unavailable');
      return false;
    }
    room.record = record;
    return true;
  }

  /** A new match for `seats` seats, or `null` when the game or the seed fails (logged). */
  function newMatch(options: O, seats: number): Match<S, A, O> | null {
    try {
      const init: MatchInit<O> = { seed: context.newSeed(), seats, options };
      return startMatch(game, init);
    } catch (error) {
      log({ level: 'error', event: 'start_match_failed', error });
      return null;
    }
  }

  /** Whether the journal `id` is stored; `false` when the storage cannot tell. */
  async function stored(id: string): Promise<boolean> {
    try {
      return (await storage.readMatch(id)) !== null;
    } catch {
      return false;
    }
  }

  /**
   * Creates the journal of the next match of the room, `<roomId>-<matchNo>`. A number whose
   * journal exists, left by a start whose room could not be stored before a restart, is skipped.
   *
   * @returns The journal id and its number, or `null` when the storage failed (logged).
   */
  async function createJournal(
    record: RoomRecord,
    match: Match<S, A, O>,
    now: number,
  ): Promise<{ id: string; matchNo: number } | null> {
    const header = journalHeader(game, match.init, new Date(now).toISOString());
    for (let matchNo = record.matchNo + 1; ; matchNo++) {
      const id = `${record.id}-${String(matchNo)}`;
      try {
        await storage.createMatch(id, header, match.init.seed);
        return { id, matchNo };
      } catch (error) {
        if (await stored(id)) continue;
        log({ level: 'error', event: 'create_match_failed', room: record.id, error });
        return null;
      }
    }
  }

  /** The seats not left, in a new random order with `shuffle`, else in seat order. */
  function seatOrder(record: RoomRecord, shuffle: boolean): Seat[] {
    const seats = remaining(record);
    return shuffle ? drawn(seats, context.randomInt) : seats;
  }

  /**
   * Starts a match with `raw` options, the seats in a new random order with `shuffle`. `asker`
   * is told when the storage or the game fails, `blamed` when the options do not suit the seat
   * count.
   */
  async function launch(
    room: LiveRoom,
    raw: unknown,
    asker: M | null,
    blamed: M | null,
    shuffle = false,
  ): Promise<void> {
    const { record } = room;
    const reordered = reorder(record, seatOrder(record, shuffle));
    const { order } = reordered;
    const checked = checkOptions(game, raw, order.length, log);
    if (checked === null) {
      if (blamed !== null) fail(blamed, 'invalid_options');
      return;
    }
    const match = newMatch(checked.parsed, order.length);
    if (match === null) {
      if (asker !== null) fail(asker, 'unavailable');
      return;
    }
    const now = clock.now();
    const created = await createJournal(record, match, now);
    if (created === null) {
      if (asker !== null) fail(asker, 'unavailable');
      return;
    }
    const { id, matchNo } = created;
    const next: RoomRecord = {
      ...reordered.record,
      lastActivity: now,
      phase: 'playing',
      options: checked.raw,
      proposal: null,
      match: id,
      matchNo,
      rematch: [],
      ending: null,
    };
    if (!(await save(room, next, asker))) {
      // The journal `id` exists now: a later start must take the next number.
      room.record = { ...room.record, matchNo };
      return;
    }
    room.match = match;
    // A rematch of a match restored with an earlier version is played with the current one.
    room.definition = null;
    // `renumber` forgets what was shown: every seat and the spectators are shown the first state.
    renumber(room, order, shuffle);
    room.broadcast();
    publish(room, statesOf(game, match, config.provisional));
  }

  /** Goes back to the lobby after a match, without proposal, the seats drawn again with `shuffle`. */
  async function renegotiate(room: LiveRoom, asker: M, shuffle: boolean): Promise<void> {
    const { record, order } = reorder(room.record, seatOrder(room.record, shuffle));
    const next: RoomRecord = {
      ...record,
      lastActivity: clock.now(),
      phase: 'lobby',
      proposal: null,
      rematch: [],
    };
    if (!(await save(room, next, asker))) return;
    renumber(room, order, shuffle);
    room.broadcast();
  }

  async function rematch(room: LiveRoom, member: M, viewer: Viewer): Promise<void> {
    const { record } = room;
    if (record.phase !== 'over') {
      fail(member, record.phase === 'lobby' ? 'not_playing' : 'not_lobby');
      return;
    }
    if (viewer === 'spectator' || record.seats.some((seat) => seat.left)) {
      fail(member, 'no_rematch');
      return;
    }
    if (!record.rematch.includes(viewer)) {
      const asked = [...record.rematch, viewer].sort((a, b) => a - b);
      const next: RoomRecord = { ...record, lastActivity: clock.now(), rematch: asked };
      if (!(await save(room, next, member))) return;
      room.broadcast();
    }
    if (room.record.rematch.length < room.record.seats.length) return;
    const shuffle = config.rematch.seats === 'shuffle';
    if (config.rematch.options === 'keep') {
      await launch(room, room.record.options, member, member, shuffle);
    } else {
      await renegotiate(room, member, shuffle);
    }
  }

  /** In proposal mode, starts the match once every seat not left accepted the last proposal. */
  async function startIfAgreed(room: LiveRoom, asker: M | null): Promise<void> {
    const { proposal } = room.record;
    if (proposal === null) return;
    const seats = remaining(room.record);
    if (seats.length < game.seats.min || !seats.every((s) => proposal.accepted.includes(s))) {
      return;
    }
    await launch(room, proposal.options, asker, room.seated.get(proposal.by) ?? null);
  }

  async function setOptions(room: LiveRoom, member: M, seat: Seat, raw: unknown): Promise<void> {
    const { record } = room;
    if (config.optionsBy === 'host' && seat !== record.host) {
      fail(member, 'not_host');
      return;
    }
    const checked = checkOptions(game, raw, game.seats.min, log);
    if (checked === null) {
      fail(member, 'invalid_options');
      return;
    }
    const lastActivity = clock.now();
    const next: RoomRecord =
      config.optionsBy === 'host'
        ? { ...record, lastActivity, options: checked.raw }
        : {
            ...record,
            lastActivity,
            proposal: {
              n: (record.proposal?.n ?? 0) + 1,
              options: checked.raw,
              by: seat,
              accepted: [seat],
            },
          };
    if (!(await save(room, next, member))) return;
    room.broadcast();
    await startIfAgreed(room, member);
  }

  async function accept(room: LiveRoom, member: M, seat: Seat, n: number): Promise<void> {
    const { record } = room;
    const { proposal } = record;
    if (proposal?.n !== n) {
      fail(member, 'unknown_proposal');
      return;
    }
    if (proposal.accepted.includes(seat)) return;
    const accepted = [...proposal.accepted, seat].sort((a, b) => a - b);
    const next: RoomRecord = {
      ...record,
      lastActivity: clock.now(),
      proposal: { ...proposal, accepted },
    };
    if (!(await save(room, next, member))) return;
    room.broadcast();
    await startIfAgreed(room, member);
  }

  async function start(room: LiveRoom, member: M, seat: Seat): Promise<void> {
    const { record } = room;
    if (config.optionsBy === 'proposal' || seat !== record.host) {
      fail(member, 'not_host');
      return;
    }
    if (remaining(record).length < game.seats.min) {
      fail(member, 'not_enough_seats');
      return;
    }
    await launch(room, record.options, member, member);
  }

  async function handle(
    room: LiveRoom,
    member: M,
    viewer: Viewer,
    message: LobbyMessage,
  ): Promise<void> {
    if (viewer === 'spectator') {
      fail(member, 'not_host');
      return;
    }
    switch (message.type) {
      case 'options':
        await setOptions(room, member, viewer, message.options);
        return;
      case 'accept':
        await accept(room, member, viewer, message.n);
        return;
      case 'start':
        await start(room, member, viewer);
        return;
    }
  }

  async function leave(room: LiveRoom, member: M, viewer: Viewer): Promise<void> {
    if (viewer === 'spectator') {
      room.spectators.delete(member);
      member.send({ type: 'room', room: room.view(viewer) });
      context.dismiss(member);
      room.broadcast();
      return;
    }
    const { record } = room;
    const seats = record.seats.map((seat, i) => (i === viewer ? { ...seat, left: true } : seat));
    const first = seats.findIndex((seat) => !seat.left);
    const host = viewer === record.host && first >= 0 ? first : record.host;
    if (!(await save(room, { ...record, lastActivity: clock.now(), seats, host }, member))) return;
    room.seated.delete(viewer);
    member.send({ type: 'room', room: room.view(viewer) });
    context.dismiss(member);
    room.broadcast();
    await startIfAgreed(room, null);
  }

  return { handle, leave, rematch };
}
