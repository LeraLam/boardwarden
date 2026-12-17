import { randomBytes as cryptoRandomBytes, randomInt as cryptoRandomInt } from 'node:crypto';
import type { GameDefinition, Match, Seat, Viewer } from '@boardwarden/core';
import { systemClock, type Clock } from './clock.js';
import { resolveLimits, resolveRoomConfig, type Limits, type RoomConfig } from './config.js';
import { createHistory } from './history.js';
import { checkOptions, compact, createLobby, renumber } from './lobby.js';
import { safeLog } from './log.js';
import { createMatchFlow, showState, stateFor } from './match-flow.js';
import { parseClientMessage } from './parse.js';
import { Quotas } from './quotas.js';
import { createRestore } from './restore.js';
import { createShutdown, refusedWhileStopping } from './shutdown.js';
import {
  PROTOCOL_VERSION,
  type ClientMessage,
  type CloseReason,
  type ProtocolErrorCode,
  type ServerMessage,
} from './protocol.js';
import { fail, Room, type Member } from './room.js';
import type { RoomRecord, Storage } from './storage.js';
import { createTimers, isExpired } from './timers.js';
import {
  hashToken,
  newRoomId,
  newSeed,
  newToken,
  tokenMatches,
  type RandomBytes,
} from './tokens.js';

/**
 * One client connection, as a transport hands it to the runtime. The runtime never
 * sees sockets: the `ws` adapter, or a fake in tests, implements this.
 */
export interface Connection {
  /**
   * The address of the client. The runtime does not read it: the caps per address apply to room
   * creation, whose address `createRoom` takes from its request.
   */
  readonly address: string;
  /** Sends a message to the client. */
  send(message: ServerMessage): void;
  /** Closes the connection. The transport then calls `closed()` of its handler; calling it is harmless. */
  close(reason: CloseReason): void;
}

/** What the runtime returns for a connection: the transport calls it for each event. */
export interface ConnectionHandler {
  /** A text message arrived from the client. */
  message(text: string): void;
  /** The connection is closed, by either side. Later calls and messages are ignored. */
  closed(): void;
}

/** An entry of the runtime's log. Exceptions go here, never to a client. */
export interface LogEntry {
  /** `error` for a failure, `info` for a notable event. */
  level: 'info' | 'error';
  /** What happened, as a short stable name such as `save_room_failed`. */
  event: string;
  /** The room concerned, if any. */
  room?: string;
  /** The exception caught, if any. */
  error?: unknown;
}

/** What `start()` restored from the storage. */
export interface RestoreReport {
  /** How many unfinished matches were brought back to life. */
  restored: number;
  /** The matches that could not be restored, and were stopped. */
  stopped: {
    /** The room id. */
    room: string;
    /** Why its match could not be restored. */
    reason: 'game_version_unavailable' | 'journal_unreadable';
  }[];
}

/** The settings of {@link createRuntime}. */
export interface RuntimeOptions<S, A, V, O> {
  /** The game played in every room. */
  game: GameDefinition<S, A, V, O>;
  /** Earlier versions of the game, to finish the matches they started. */
  previousVersions?: readonly GameDefinition<S, A, V, O>[];
  /** Where rooms and match journals are kept. */
  storage: Storage;
  /** The room settings of the game; missing fields take {@link DEFAULT_ROOM_CONFIG}. */
  room?: Partial<RoomConfig>;
  /** Limits; missing fields take {@link DEFAULT_LIMITS}. */
  limits?: Partial<Limits>;
  /** The clock; {@link systemClock} by default. */
  clock?: Clock;
  /** Makes the seed of a new match; 16 random bytes in hexadecimal by default. */
  newSeed?: () => string;
  /**
   * Test hook: the source of random bytes for room ids, tokens and (without `newSeed`) seeds.
   * `node:crypto` `randomBytes` by default; anything else must be as unpredictable in production.
   */
  randomBytes?: (n: number) => Uint8Array;
  /**
   * Test hook: a random integer from 0 to `max - 1`, to draw the seat order of a rematch
   * (`rematch.seats: 'shuffle'`). `node:crypto` `randomInt` by default; anything else must be as
   * unpredictable in production.
   */
  randomInt?: (max: number) => number;
  /**
   * Receives the log entries; by default, `error` entries are written with `console.error`. A
   * `log` that throws is ignored: the entry is lost, and the runtime goes on.
   */
  log?: (entry: LogEntry) => void;
}

/** Why a room was not created. */
export type CreateRoomRefusal = 'full' | 'per_address' | 'rate' | 'invalid_options' | 'stopping';

/** The answer to `createRoom`: the new room and the creator's token, or why it was refused. */
export type CreateRoomResult =
  | {
      /** The id of the new room. */
      roomId: string;
      /** The token of seat 0, the host: the creator sends it in its `hello`. */
      token: string;
    }
  | {
      /** Why the room was not created. */
      refused: CreateRoomRefusal;
    };

/** A runtime: the rooms of one game, their connections and their storage. */
export interface Runtime {
  /** The limits in force, defaults merged with the given ones. */
  readonly limits: Readonly<Limits>;
  /**
   * Restores what the storage holds: every stored room is taken back; a match being
   * played is replayed from its journal with the game version that recorded it, the game or one
   * of `previousVersions`, and goes on from where it was, its timers armed from now as if no seat
   * were connected. A match that cannot be replayed is stopped (`game_version_unavailable` or
   * `journal_unreadable`): its seats learn it when they come back. The rooms restored count
   * toward `maxRooms`, but toward no address.
   *
   * Then it arms the sweep: every `sweepIntervalMs`, a room where no match was started and
   * created more than `pendingTtlMs` ago, or a room without activity for more than `idleTtlMs`,
   * is deleted: its match, if one is being played, ends `stopped / expired`, and its connections
   * are closed (`room_closed`). Activity is a `hello` that takes a seat or watches (a spectator's
   * counts too), and a room message, action or undo accepted; a restored match counts as active at
   * the restart. Call it once, before accepting connections.
   *
   * When `close()` is called during it, the room being restored finishes, the others are left as
   * stored for the next runtime, and no sweep is armed; `close()` waits for it.
   *
   * @throws When the storage cannot list the rooms; a match that cannot be restored is stopped
   * instead.
   */
  start(): Promise<RestoreReport>;
  /**
   * Creates a room whose seat 0 (the host) belongs to the caller.
   *
   * Refusals, in this order: `stopping` once `close()` was called, `rate` when `address`
   * already made `maxCreationsPerMinute` requests in the last minute (every request that passes
   * this check counts), `full` at `maxRooms` rooms, `per_address` at `maxRoomsPerAddress` live
   * rooms created from `address`, `invalid_options` when the game's `parseOptions` rejects
   * `options` for `seats.min` seats (a game without `parseOptions` accepts only absent options).
   * The options are kept as given.
   *
   * @throws The storage error when the room cannot be saved; nothing is counted then.
   */
  createRoom(request: { address: string; options?: unknown }): Promise<CreateRoomResult>;
  /**
   * Accepts a new connection. It must send `hello` within `helloTimeoutMs`:
   * - with a `token`, it takes back that seat, and an older connection on the seat is closed
   *   (`replaced`); a wrong token gets `bad_token` and the connection is closed; the token of a
   *   seat left (and not dropped since, see below) gets `seat_left`;
   * - with `spectator: true`, it watches (the token, if any, is ignored), up to the room's cap,
   *   else `no_spectators`;
   * - with neither, it takes the next free seat in the lobby, and `welcome` carries its token;
   *   `room_full` when there is none (seats left do not count) or outside the lobby. A room
   *   every seat has left makes the newcomer its host.
   * After `welcome`, everyone present receives `room`, and the newcomer receives `state` when the
   * room plays a match or has just ended one; with `since`, it then receives the first page of its
   * history after that version, as for a `history` request.
   * An unknown room gets `room_not_found` and the connection is closed. After a refusal that
   * keeps it open, the connection may send `hello` again; a `hello` sent before the answer to
   * the previous one gets `already_joined`. A connection that leaves the room may send `hello`
   * again too.
   *
   * Once `close()` was called, a new connection is closed at once (`server_stopping`).
   *
   * A seat leaves for good with `leave`, in any phase. During a match, `onLeave: 'stop'` stops it
   * (`stopped / left`), and `'default-actions'` plays the seat's `defaultAction` each time it is
   * awaited, until every seat has left (`stopped / left`). Once a match has ended, the seats may
   * ask for a `rematch`; a seat left makes it impossible (`no_rematch`). The seats left are
   * dropped when the next match starts, or when a newcomer needs room in the lobby; the token of
   * a seat dropped gets `bad_token`.
   *
   * A `history` request, during a match or after its end, gets the page of the viewer's history
   * after version `from`: the views a connection that seat (or a spectator) kept open
   * from the start of the match would have received, without repeats, each at the version it was
   * shown, at most `maxHistoryEntries` of them; `next` is the `from` of the next page, `null` on
   * the last one. Nothing more is stored: the history is replayed from the journal, the same
   * before and after a restart. In the lobby, it gets `not_playing`. A connection has at most one
   * page pending: a `history` received before the answer to its previous one, or to the history
   * of its `hello` with `since`, gets `unavailable`.
   */
  connect(connection: Connection): ConnectionHandler;
  /**
   * Admin tool, never reachable by a client: takes the match of `roomId` back to version `to`,
   * which it must have reached. A `rollback` line is written, the match is rebuilt from its
   * journal, and everyone receives the state of version `to`, at a new version. It runs on the
   * room's queue, after the messages received before it.
   *
   * @throws When the room is unknown or plays no match, when `to` was never reached, when the
   * journal cannot be read or written, or when the runtime is stopping; nothing changes then.
   */
  rollback(roomId: string, to: number): Promise<void>;
  /**
   * Admin tool, never reachable by a client: stops the match of `roomId` with an `end` line
   * `stopped / admin`; the room is then `over`, and everyone receives `room`. It runs on the
   * room's queue, after the messages received before it.
   *
   * @throws When the room is unknown or plays no match, when the end line cannot be written, or
   * when the runtime is stopping; nothing changes then.
   */
  stop(roomId: string): Promise<void>;
  /**
   * Stops the runtime cleanly, for a redeploy, in this order:
   * 1. from now on, every message that would change a room or its match (`action`, `undo`,
   *    `options`, `accept`, `start`, `rematch`, `leave`) gets `stopping`, also one received
   *    before that still waits in its room's queue; a `hello` gets `stopping`, then its
   *    connection is closed (`server_stopping`); a new connection is closed at once;
   *    `createRoom` answers `{ refused: 'stopping' }`, and `rollback` and `stop` throw;
   * 2. every timer is removed (turn timeouts, grace delays, hello timeouts, the sweep), and none
   *    is armed any more: no `defaultAction` is played while stopping, and no room is deleted;
   * 3. it waits for `start()` if it is still restoring (see there), then for the queue of every
   *    room, and for every `createRoom` in progress: a change being written is written, and its
   *    messages are sent; a room being created is stored, and its creator gets its answer; a
   *    `history` request is still served, also one received while stopping, and waited for;
   * 4. it closes every connection (`server_stopping`), then settles.
   *
   * Past `limits.stopTimeoutMs`, the connections are closed without waiting any longer, and
   * `log` receives `{ level: 'error', event: 'stop_timeout' }`. A write still in progress then
   * is not waited for: the version condition of `appendLine` holds only for successive runtimes
   * (the old one stopped before the new one writes), so such a late write may race the next
   * runtime's writes on the same storage. Every call returns the same promise.
   */
  close(): Promise<void>;
}

/** A connection as the runtime tracks it, in a runtime whose matches are `T`, played with `G`. */
interface SessionOf<T, G> extends Member {
  readonly connection: Connection;
  /** The room of the `hello` in progress or done, else `null`. */
  room: Room<SessionOf<T, G>, T, G> | null;
  open: boolean;
  helloTimer: unknown;
  /** Start of the current one-second rate window. */
  windowStart: number;
  /** Messages received in the current rate window. */
  windowCount: number;
  /** Whether a history page is pending: asked by `history`, or by a `hello` with `since`. */
  reading: boolean;
}

const RATE_WINDOW_MS = 1_000;
const CREATION_WINDOW_MS = 60_000;
/** The error of an admin call made while the runtime is stopping. */
const STOPPING = 'The runtime is stopping.';

/** Does nothing: settles a promise whatever its outcome. */
function ignore(): void {
  // Nothing to do.
}

function defaultLog(entry: LogEntry): void {
  if (entry.level === 'error') console.error(entry);
}

/**
 * Creates the runtime of one game. Every change of a room runs on that room's queue, one at a
 * time, in the order of reception.
 *
 * @param options - The game, the storage, and optional settings.
 * @returns The runtime, not started.
 * @throws {RangeError} When a limit or a room setting is out of its range (see {@link Limits} and
 * {@link RoomConfig}), naming it.
 */
export function createRuntime<S, A, V, O>(options: RuntimeOptions<S, A, V, O>): Runtime {
  const { game, storage } = options;
  const config = resolveRoomConfig(options.room);
  const limits = resolveLimits(options.limits);
  const clock = options.clock ?? systemClock;
  const randomBytes: RandomBytes = options.randomBytes ?? cryptoRandomBytes;
  const randomInt = options.randomInt ?? ((max: number) => cryptoRandomInt(max));
  const log = safeLog(options.log ?? defaultLog);
  const settings = { minSeats: game.seats.min, maxSeats: game.seats.max, config };
  type Definition = GameDefinition<S, A, V, O>;
  type Session = SessionOf<Match<S, A, O>, Definition>;
  type LiveRoom = Room<Session, Match<S, A, O>, Definition>;

  const rooms = new Map<string, LiveRoom>();
  const sessions = new Set<Session>();
  const lobby = createLobby<S, A, V, O, Session>({
    game,
    config,
    storage,
    clock,
    newSeed: options.newSeed ?? (() => newSeed(randomBytes)),
    randomInt,
    log,
    dismiss: (session) => {
      session.room = null;
      session.viewer = null;
      // It belongs to no room again: like a new connection, it must join one in time.
      armHelloTimer(session);
    },
  });
  const previousVersions = options.previousVersions ?? [];
  const flow = createMatchFlow<S, A, V, O, Session>({
    game,
    previousVersions,
    config,
    storage,
    clock,
    log,
  });
  const restore = createRestore<S, A, V, O, Session>({
    game,
    previousVersions,
    config,
    storage,
    clock,
    log,
  });
  const history = createHistory<S, A, V, O, Session>({
    game,
    previousVersions,
    config,
    storage,
    maxEntries: limits.maxHistoryEntries,
    log,
  });
  const timers = createTimers<S, A, V, O, Session>({
    game,
    config,
    limits,
    clock,
    flow,
    log,
    stopping: () => shutdown.stopping(),
  });
  /** The handle of the next pass of the sweep, once `start()` has armed it. */
  let sweepTimer: unknown = null;
  /** The restore of `start()`, once called: the shutdown waits for it. */
  let starting: Promise<RestoreReport> | null = null;
  /** The `createRoom` calls in progress, that the shutdown waits for. */
  const creations = new Set<Promise<CreateRoomResult>>();
  /** The `history` requests queued, that the shutdown waits for: they are served while stopping. */
  const readings = new Set<Promise<void>>();
  const shutdown = createShutdown({
    clock,
    stopTimeoutMs: limits.stopTimeoutMs,
    log,
    disarm: () => {
      clock.clearTimeout(sweepTimer);
      for (const session of sessions) stopHelloTimer(session);
      for (const room of rooms.values()) timers.clear(room);
    },
    drain: async () => {
      // A restore in progress first: it stops before its next room, so its rooms are all in the
      // map once it settles, and nothing it writes comes after `close()`.
      if (starting !== null) await starting.then(ignore, ignore);
      await Promise.all([
        ...[...rooms.values()].map((room) => room.run(() => undefined)),
        // A creation saves its room outside any queue: its room and its answer come first too.
        ...[...creations].map((creation) => creation.then(ignore, ignore)),
      ]);
      // Those received during the drain too: each waits behind the queue of its room.
      while (readings.size > 0) await Promise.all(readings);
    },
    disconnect: () => {
      for (const session of [...sessions]) shut(session, 'server_stopping');
    },
  });
  /** Rooms being saved by `createRoom`: counted in the caps before they exist. */
  const pending = new Set<string>();
  /** The rooms and the recent creation requests of each creating address. */
  const quotas = new Quotas(CREATION_WINDOW_MS);

  /** Creates a room, unless stopping; the shutdown waits for the creation (see `creations`). */
  function createRoom(request: { address: string; options?: unknown }): Promise<CreateRoomResult> {
    if (shutdown.stopping()) return Promise.resolve({ refused: 'stopping' });
    const creation = create(request);
    creations.add(creation);
    const forget = (): void => {
      creations.delete(creation);
    };
    void creation.then(forget, forget);
    return creation;
  }

  async function create(request: {
    address: string;
    options?: unknown;
  }): Promise<CreateRoomResult> {
    const { address } = request;
    const now = clock.now();
    // Every check and reservation happens before the first await, so concurrent requests
    // cannot all pass a cap before one of them is counted.
    if (quotas.recent(address, now).length >= limits.maxCreationsPerMinute) {
      return { refused: 'rate' };
    }
    quotas.request(address, now);
    if (rooms.size + pending.size >= limits.maxRooms) return { refused: 'full' };
    if (quotas.roomsOf(address) >= limits.maxRoomsPerAddress) {
      return { refused: 'per_address' };
    }
    const checked = checkOptions(game, request.options, game.seats.min, log);
    if (checked === null) return { refused: 'invalid_options' };

    let id = newRoomId(randomBytes);
    while (rooms.has(id) || pending.has(id)) id = newRoomId(randomBytes);
    const token = newToken(randomBytes);
    const tokenHash = hashToken(token);
    const record: RoomRecord = {
      id,
      game: game.name,
      createdAt: now,
      lastActivity: now,
      owner: tokenHash,
      phase: 'lobby',
      host: 0,
      seats: [{ tokenHash, left: false }],
      options: checked.raw,
      proposal: null,
      match: null,
      matchNo: 0,
      rematch: [],
      ending: null,
    };
    pending.add(id);
    quotas.count(address, 1);
    try {
      await storage.saveRoom(record);
    } catch (error) {
      quotas.count(address, -1);
      quotas.forget(address, now);
      throw error;
    } finally {
      pending.delete(id);
    }
    addRoom(record, address);
    return { roomId: id, token };
  }

  /** Makes `record` a live room, created from `address` (`null` when restored). */
  function addRoom(record: RoomRecord, address: string | null): LiveRoom {
    const { id } = record;
    const room: LiveRoom = new Room(record, address, settings, (error: unknown) => {
      log({ level: 'error', event: 'room_task_failed', room: id, error });
    });
    rooms.set(id, room);
    return room;
  }

  /**
   * Closes `session` with `hello_timeout` unless it joins a room within `helloTimeoutMs`; while
   * stopping, nothing is armed.
   */
  function armHelloTimer(session: Session): void {
    if (shutdown.stopping()) return;
    session.helloTimer = clock.setTimeout(() => {
      session.helloTimer = null;
      shut(session, 'hello_timeout');
    }, limits.helloTimeoutMs);
  }

  function stopHelloTimer(session: Session): void {
    if (session.helloTimer === null) return;
    clock.clearTimeout(session.helloTimer);
    session.helloTimer = null;
  }

  /** Marks the session closed and lets its room forget it. */
  function release(session: Session): void {
    session.open = false;
    sessions.delete(session);
    stopHelloTimer(session);
    const { room } = session;
    if (room !== null) {
      void room.run(async () => {
        room.detach(session);
        await timers.update(room);
      });
    }
  }

  /** Closes a connection from the server side. */
  function shut(session: Session, reason: CloseReason): void {
    if (!session.open) return;
    release(session);
    session.connection.close(reason);
  }

  /**
   * While stopping, answers `stopping` to a message that would change a room, and closes the
   * connection after a `hello`.
   *
   * @returns Whether the message was refused.
   */
  function refuseWhileStopping(session: Session, type: ClientMessage['type']): boolean {
    if (!shutdown.stopping() || !refusedWhileStopping(type)) return false;
    fail(session, 'stopping');
    if (type === 'hello') shut(session, 'server_stopping');
    return true;
  }

  function refuse(session: Session, code: ProtocolErrorCode): void {
    session.room = null;
    fail(session, code);
    shut(session, 'refused');
  }

  /**
   * Binds an open session to its seat and sends `welcome`, then tells everyone; then sends the
   * session the state of the match, if any, and with `since` its history after that version.
   */
  async function seat(
    room: LiveRoom,
    session: Session,
    viewer: Viewer,
    since: number | undefined,
    token?: string,
  ): Promise<void> {
    stopHelloTimer(session);
    session.viewer = viewer;
    if (viewer === 'spectator') room.spectators.add(session);
    else room.seated.set(viewer, session);
    session.send(
      token === undefined
        ? { type: 'welcome', protocol: PROTOCOL_VERSION, seat: viewer }
        : { type: 'welcome', protocol: PROTOCOL_VERSION, seat: viewer, token },
    );
    room.record.lastActivity = clock.now();
    room.broadcast();
    // Back in the lobby, the last match is over and done with: it is not shown again.
    if (room.match !== null && room.record.phase !== 'lobby') {
      const definition = room.definition ?? game;
      showState(
        room,
        session,
        viewer,
        stateFor(definition, room.match, viewer, config.provisional),
      );
    }
    if (since !== undefined && room.record.phase !== 'lobby' && room.record.match !== null) {
      await history(room, session, viewer, since);
    }
  }

  /** Runs a `hello` on the room's queue. */
  async function enter(
    room: LiveRoom,
    session: Session,
    hello: Extract<ClientMessage, { type: 'hello' }>,
  ): Promise<void> {
    if (!session.open || refuseWhileStopping(session, 'hello')) return;
    const { token } = hello;
    if (hello.spectator === true) {
      if (room.spectators.size >= config.spectators) {
        session.room = null;
        fail(session, 'no_spectators');
        return;
      }
      await seat(room, session, 'spectator', hello.since);
      return;
    }
    if (token !== undefined) {
      const taken = room.record.seats.findIndex((s) => tokenMatches(token, s.tokenHash));
      if (taken < 0) {
        refuse(session, 'bad_token');
        return;
      }
      if (room.record.seats[taken]?.left === true) {
        session.room = null;
        fail(session, 'seat_left');
        return;
      }
      const previous = room.seated.get(taken);
      if (previous !== undefined) shut(previous, 'replaced');
      await seat(room, session, taken, hello.since);
      return;
    }
    const active = room.record.seats.filter((s) => !s.left).length;
    if (room.record.phase !== 'lobby' || active >= game.seats.max) {
      session.room = null;
      fail(session, 'room_full');
      return;
    }
    // A full list makes room for the newcomer by dropping the seats left, so that the list and
    // the seat numbers stay below `seats.max`.
    const compacted = room.record.seats.length >= game.seats.max ? compact(room.record) : null;
    const base = compacted?.record ?? room.record;
    const fresh = newToken(randomBytes);
    const record: RoomRecord = {
      ...base,
      // A room every seat has left has no host any more: the newcomer takes it.
      host: active === 0 ? base.seats.length : base.host,
      seats: [...base.seats, { tokenHash: hashToken(fresh), left: false }],
    };
    try {
      await storage.saveRoom(record);
    } catch (error) {
      log({ level: 'error', event: 'save_room_failed', room: room.record.id, error });
      session.room = null;
      fail(session, 'unavailable');
      return;
    }
    if (!sessions.has(session)) {
      // The connection went away during the save: its token is lost, so the seat would be taken
      // for good. Keep the room as it was, and store it again.
      try {
        await storage.saveRoom(room.record);
      } catch (error) {
        log({ level: 'error', event: 'save_room_failed', room: room.record.id, error });
      }
      return;
    }
    room.record = record;
    if (compacted !== null) renumber(room, compacted.order);
    await seat(room, session, record.seats.length - 1, hello.since, fresh);
  }

  function receive(session: Session, text: string): void {
    if (!session.open) return;
    const now = clock.now();
    if (now - session.windowStart >= RATE_WINDOW_MS) {
      session.windowStart = now;
      session.windowCount = 0;
    }
    session.windowCount++;
    if (session.windowCount > limits.maxMessagesPerSecond) {
      shut(session, 'rate_limited');
      return;
    }
    if (Buffer.byteLength(text, 'utf8') > limits.maxMessageBytes) {
      shut(session, 'too_large');
      return;
    }
    const message = parseClientMessage(text);
    if (message === null) {
      fail(session, 'bad_message');
      return;
    }
    if (refuseWhileStopping(session, message.type)) return;
    if (message.type === 'hello') {
      if (session.room !== null) {
        fail(session, 'already_joined');
        return;
      }
      const room = rooms.get(message.room);
      if (room === undefined) {
        refuse(session, 'room_not_found');
        return;
      }
      session.room = room;
      const entered = room.run(async () => {
        await enter(room, session, message);
        await timers.update(room);
      });
      if (message.since !== undefined) {
        session.reading = true;
        void entered.then(() => {
          session.reading = false;
        });
      }
      return;
    }
    const { room } = session;
    if (room === null) {
      fail(session, 'not_joined');
      return;
    }
    // One page at a time: a connection cannot fill its room's queue with replays.
    if (message.type === 'history') {
      if (session.reading) {
        fail(session, 'unavailable');
        return;
      }
      session.reading = true;
    }
    const task = room.run(async () => {
      // Received before the shutdown, but its turn comes after: refused like the others.
      if (!session.open || refuseWhileStopping(session, message.type)) return;
      const { viewer } = session;
      if (viewer === null) {
        fail(session, 'not_joined');
        return;
      }
      await timers.update(room, await dispatch(room, session, viewer, message));
    });
    if (message.type === 'history') {
      readings.add(task);
      void task.then(() => {
        readings.delete(task);
        session.reading = false;
      });
    }
  }

  /**
   * Runs a message of a joined session, on its room's queue.
   *
   * @returns The seat whose action or undo was accepted, if any.
   */
  async function dispatch(
    room: LiveRoom,
    session: Session,
    viewer: Viewer,
    message: Exclude<ClientMessage, { type: 'hello' }>,
  ): Promise<Seat[]> {
    switch (message.type) {
      case 'options':
      case 'accept':
      case 'start':
        if (room.record.phase === 'lobby') await lobby.handle(room, session, viewer, message);
        else fail(session, 'not_lobby');
        return [];
      case 'leave':
        await lobby.leave(room, session, viewer);
        return [];
      case 'rematch':
        await lobby.rematch(room, session, viewer);
        return [];
      case 'action':
      case 'undo': {
        const before = room.match;
        await flow.handle(room, session, viewer, message);
        return room.match !== before && viewer !== 'spectator' ? [viewer] : [];
      }
      case 'history':
        await history(room, session, viewer, message.from);
        return [];
    }
  }

  function connect(connection: Connection): ConnectionHandler {
    if (shutdown.stopping()) {
      connection.close('server_stopping');
      return { message: () => undefined, closed: () => undefined };
    }
    const session: Session = {
      connection,
      send: (message) => {
        connection.send(message);
      },
      viewer: null,
      room: null,
      open: true,
      helloTimer: null,
      windowStart: clock.now(),
      windowCount: 0,
      reading: false,
    };
    armHelloTimer(session);
    sessions.add(session);
    return {
      message: (text) => {
        receive(session, text);
      },
      closed: () => {
        if (session.open) release(session);
      },
    };
  }

  /**
   * Runs an admin task on the queue of `roomId`; the promise settles as the task does. Refused
   * while stopping, also when the shutdown began while the task waited in the queue.
   */
  function administer(roomId: string, task: (room: LiveRoom) => Promise<void>): Promise<void> {
    if (shutdown.stopping()) return Promise.reject(new Error(STOPPING));
    const room = rooms.get(roomId);
    if (room === undefined) return Promise.reject(new Error(`Unknown room ${roomId}.`));
    return new Promise((resolve, reject) => {
      void room.run(() => {
        let refused: Error | null = null;
        if (shutdown.stopping()) refused = new Error(STOPPING);
        // Deleted while the task waited in the queue: unknown now.
        else if (room.closed) refused = new Error(`Unknown room ${roomId}.`);
        return (refused === null ? task(room) : Promise.reject(refused)).then(resolve, reject);
      });
    });
  }

  /**
   * Deletes `room` when it had expired at `now`, the time of the sweep: its match ends
   * `stopped / expired`, its connections are closed (`room_closed`), and its address may create
   * another room.
   */
  async function expire(room: LiveRoom, now: number): Promise<void> {
    const { id } = room.record;
    // While stopping, the room is left as it is: the next runtime's sweep deletes it.
    if (shutdown.stopping() || rooms.get(id) !== room || !isExpired(room.record, now, limits)) {
      return;
    }
    // Gone at once: a `hello` now gets `room_not_found`.
    rooms.delete(id);
    // Whatever becomes of the end line, the tasks still queued arm no timer and write nothing.
    room.closed = true;
    if (room.address !== null) quotas.count(room.address, -1);
    if (room.record.phase === 'playing') {
      try {
        await flow.stop(room, 'expired');
      } catch (error) {
        log({ level: 'error', event: 'end_match_failed', room: id, error });
      }
    }
    timers.clear(room);
    room.seated.clear();
    room.spectators.clear();
    // Every connection of the room, those whose `hello` waits in its queue included.
    for (const session of [...sessions]) {
      if (session.room === room) shut(session, 'room_closed');
    }
    try {
      await storage.deleteRoom(id);
    } catch (error) {
      log({ level: 'error', event: 'delete_room_failed', room: id, error });
    }
  }

  /** One pass of the sweep, then the next one in `sweepIntervalMs`. */
  function sweep(): void {
    const now = clock.now();
    quotas.prune(now);
    for (const room of rooms.values()) void room.run(() => expire(room, now));
    armSweep();
  }

  /** Arms the next pass of the sweep, unless stopping. */
  function armSweep(): void {
    if (shutdown.stopping()) return;
    sweepTimer = clock.setTimeout(sweep, limits.sweepIntervalMs);
  }

  function start(): Promise<RestoreReport> {
    starting = restoreAll();
    return starting;
  }

  async function restoreAll(): Promise<RestoreReport> {
    const report: RestoreReport = { restored: 0, stopped: [] };
    for (const record of await storage.listRooms()) {
      // Once stopping, the rooms left are the next runtime's to restore: nothing more is written.
      if (shutdown.stopping()) break;
      // Restored rooms count toward `maxRooms`, but toward no address: none is stored.
      const room = addRoom(record, null);
      await room.run(async () => {
        const restored = await restore(room);
        if (restored === 'restored') {
          report.restored++;
          await timers.update(room);
        } else if (typeof restored === 'object') {
          report.stopped.push({ room: record.id, reason: restored.stopped });
        }
      });
    }
    armSweep();
    return report;
  }

  return {
    limits,
    start,
    createRoom,
    connect,
    rollback: (roomId, to) =>
      administer(roomId, async (room) => {
        await flow.rollback(room, to);
        // Back to an earlier situation: every awaited seat gets its whole turn time again.
        await timers.update(
          room,
          room.record.seats.map((_, seat) => seat),
        );
      }),
    stop: (roomId) =>
      administer(roomId, async (room) => {
        await flow.stop(room, 'admin');
        await timers.update(room);
      }),
    close: () => shutdown.close(),
  };
}
