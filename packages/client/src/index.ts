import type {
  ClientMessage,
  ProtocolErrorCode,
  RoomView,
  ServerMessage,
} from '@boardwarden/server';

export type {
  EndOutcome,
  ProtocolErrorCode,
  RoomView,
  ServerMessage,
  StopReason,
} from '@boardwarden/server';

/**
 * The codes the client raises itself, without asking the server: `busy` (a move is already in
 * flight), `disconnected` (the connection is lost, being restored, or closed) and `no_state` (no
 * `state` was received yet, so there is no version to send).
 */
export type LocalErrorCode = 'busy' | 'disconnected' | 'no_state';

/** An error of the client: an HTTP refusal, a refusal of the server, or a connection that failed. */
export class ClientError extends Error {
  /** The HTTP status, when the server answered a request with an error. */
  readonly status: number | undefined;
  /** The protocol error code, when the server refused a message, or a {@link LocalErrorCode}. */
  readonly code: ProtocolErrorCode | LocalErrorCode | undefined;

  /**
   * @param message - What went wrong; for a refusal, the sentence sent by the server.
   * @param details - The HTTP status or the protocol error code, when there is one.
   */
  constructor(
    message: string,
    details: { status?: number; code?: ProtocolErrorCode | LocalErrorCode } = {},
  ) {
    super(message);
    this.name = 'ClientError';
    this.status = details.status;
    this.code = details.code;
  }
}

/** What {@link createRoom} returns. */
export interface CreatedRoom {
  /** The room id (22 base64url characters). */
  readonly roomId: string;
  /** The token of the first seat: the host. Keep it to take the seat back. */
  readonly token: string;
}

/** The settings of {@link createRoom}. */
export interface CreateRoomOptions {
  /** The options of the first match, checked by the game. */
  options?: unknown;
  /** The `fetch` to use. The global `fetch` by default. */
  fetch?: typeof fetch;
}

/**
 * Creates a room: `POST {baseUrl}/rooms`.
 *
 * @param baseUrl - The address of the HTTP server, without `/rooms`.
 * @param settings - Optional settings.
 * @throws {ClientError} With the HTTP `status` and the `error` text of the response when the
 * server refuses, or without a status when the answer is not a room.
 * @returns The room id and the token of its host.
 */
export async function createRoom(
  baseUrl: string,
  settings: CreateRoomOptions = {},
): Promise<CreatedRoom> {
  const doFetch = settings.fetch ?? fetch;
  const body = settings.options === undefined ? {} : { options: settings.options };
  const response = await doFetch(`${baseUrl.replace(/\/+$/, '')}/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const answer: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const text =
      typeof answer === 'object' && answer !== null && 'error' in answer
        ? String(answer.error)
        : `The server answered ${String(response.status)}.`;
    throw new ClientError(text, { status: response.status });
  }
  const { roomId, token } = (answer ?? {}) as { roomId?: unknown; token?: unknown };
  if (typeof roomId !== 'string' || typeof token !== 'string') {
    throw new ClientError('The server did not answer with a room.', { status: response.status });
  }
  return { roomId, token };
}

/** The part of a WebSocket the client uses: the browser, Node and `ws` all provide it. */
export interface WebSocketLike {
  /** Sends a text message. */
  send(data: string): void;
  /** Closes the connection. */
  close(code?: number, reason?: string): void;
  /** Called when the connection is open. */
  onopen: ((event: never) => void) | null;
  /** Called for each message received. */
  onmessage: ((event: never) => void) | null;
  /** Called when the connection could not be kept or opened. */
  onerror: ((event: never) => void) | null;
  /** Called when the connection is closed. */
  onclose: ((event: never) => void) | null;
}

/**
 * A WebSocket constructor, as the global one or the `ws` package's. It is called with the address
 * as a string; the parameter is typed loosely so that constructors with overloads fit.
 */
export type WebSocketConstructor = new (url: never) => WebSocketLike;

/** Where the client keeps the seat tokens, by room, to take a seat back. */
export interface TokenStore {
  /** The token kept for `roomId`, if any. */
  get(roomId: string): string | undefined;
  /** Keeps `token` for `roomId`. */
  set(roomId: string, token: string): void;
  /** Forgets the token of `roomId`. */
  delete(roomId: string): void;
}

/**
 * A {@link TokenStore} that lives as long as the page or the process. It is the default store.
 *
 * @returns A new, empty store.
 */
export function memoryTokenStore(): TokenStore {
  const tokens = new Map<string, string>();
  return {
    get: (roomId) => tokens.get(roomId),
    set: (roomId, token) => {
      tokens.set(roomId, token);
    },
    delete: (roomId) => {
      tokens.delete(roomId);
    },
  };
}

/** The part of `localStorage` the client uses. */
export interface StorageLike {
  /** The value kept under `key`, or `null`. */
  getItem(key: string): string | null;
  /** Keeps `value` under `key`. */
  setItem(key: string, value: string): void;
  /** Forgets `key`. */
  removeItem(key: string): void;
}

/** The start of every key {@link localStorageTokenStore} writes. */
export const TOKEN_KEY_PREFIX = 'boardwarden:token:';

/**
 * A {@link TokenStore} in `localStorage`, so that a player gets their seat back after a reload.
 * A storage that throws (blocked, full) is treated as empty: the client then plays without it.
 *
 * @param storage - The storage to use. The global `localStorage` by default.
 * @throws {ClientError} When there is no storage to use.
 * @returns The store; its keys all start with {@link TOKEN_KEY_PREFIX}.
 */
export function localStorageTokenStore(storage?: StorageLike): TokenStore {
  const target = storage ?? (globalThis as { localStorage?: StorageLike }).localStorage;
  if (target === undefined) {
    throw new ClientError('No localStorage is available: pass a storage.');
  }
  return {
    get(roomId) {
      try {
        return target.getItem(TOKEN_KEY_PREFIX + roomId) ?? undefined;
      } catch {
        return undefined;
      }
    },
    set(roomId, token) {
      try {
        target.setItem(TOKEN_KEY_PREFIX + roomId, token);
      } catch {
        // Not kept: the seat cannot be taken back after a reload.
      }
    },
    delete(roomId) {
      try {
        target.removeItem(TOKEN_KEY_PREFIX + roomId);
      } catch {
        // Nothing to forget.
      }
    },
  };
}

/** How the client waits between attempts to reconnect. */
export interface ReconnectOptions {
  /** The wait before the first attempt, in milliseconds. 500 by default. */
  initialDelayMs?: number;
  /** The longest wait; each wait is twice the one before, up to this. 10 000 by default. */
  maxDelayMs?: number;
  /** The most attempts in a row before giving up. No limit by default. */
  maxAttempts?: number;
}

/** The settings of {@link connect}. */
export interface ConnectOptions {
  /** The WebSocket address of the server, such as `ws://127.0.0.1:8080/ws`. */
  url: string;
  /** The room id. */
  room: string;
  /** The seat token, to take a seat back. Else the one of `tokenStore` for this room is used. */
  token?: string;
  /** Watches instead of playing. */
  spectator?: boolean;
  /** The WebSocket constructor to use. The global `WebSocket` by default. */
  WebSocket?: WebSocketConstructor;
  /** Where the seat token is kept and found again. A store in memory by default. */
  tokenStore?: TokenStore;
  /**
   * How to reconnect after a lost connection (1006) or a stopping server (1001), or `false` not
   * to reconnect.
   */
  reconnect?: ReconnectOptions | false;
  /** The `setTimeout` to use for the waits, to simulate time. The global one by default. */
  setTimeout?: (callback: () => void, delayMs: number) => unknown;
  /** The `clearTimeout` that goes with `setTimeout`. The global one by default. */
  clearTimeout?: (handle: never) => void;
}

/**
 * The messages of the server a {@link Client} hands over, by event name. A message that arrives
 * before any listener of its event is added is kept, and given to the first listener added.
 */
export interface ClientEvents<V = unknown, A = unknown> {
  /** The state of the room. */
  room: Extract<ServerMessage<V, A>, { type: 'room' }>;
  /** The state of the match, as this viewer sees it. */
  state: Extract<ServerMessage<V, A>, { type: 'state' }>;
  /** A page of the history, also each page read to catch up after a reconnection. */
  history: Extract<ServerMessage<V, A>, { type: 'history' }>;
  /** A refusal of the server. */
  error: Extract<ServerMessage<V, A>, { type: 'error' }>;
  /**
   * The connection is over for good: the server closed it for a reason that forbids coming back,
   * or the attempts to reconnect ran out. Never emitted after {@link Client.close}.
   */
  close: {
    /** The WebSocket close code. */
    readonly code: number;
    /** The close text: the reason the server gave, or `reconnect_failed`. */
    readonly reason: string;
  };
  /** The connection was lost; the client tries again after `delayMs`. */
  reconnecting: {
    /** The number of the attempt, from 1. */
    readonly attempt: number;
    /** The wait before this attempt, in milliseconds. */
    readonly delayMs: number;
  };
  /**
   * The seat of this client changed: the server renumbered the seats (a seat left the room before
   * the match began, a rematch with shuffled seats, a newcomer in a full list), or the client came
   * back under another number after a reconnection. Emitted before the `room` that follows; on a
   * reconnection, before `reconnected`. {@link Client.seat} holds the new value when the event is
   * emitted; an event kept for a first listener added later may be older than {@link Client.seat}.
   * Not emitted for the seat the client joined with.
   */
  seat: {
    /** The new seat, or `'spectator'`. */
    readonly seat: Extract<ServerMessage<V, A>, { type: 'welcome' }>['seat'];
  };
  /** The seat is taken back; the history missed follows, then the current `state`. */
  reconnected: {
    /** The number of the attempt that succeeded. */
    readonly attempt: number;
  };
}

/** The last `state` the server sent to this seat: what {@link Client.state} holds. */
export interface ClientState<V = unknown, A = unknown> {
  /** The version of this seat's last `state`; it may jump from one `state` to the next. */
  readonly version: number;
  /** The view of this seat. */
  readonly view: V;
  /** What the game waits for. */
  readonly awaiting: Extract<ServerMessage<V, A>, { type: 'state' }>['awaiting'];
  /** The legal actions of this seat, as the server computed them. */
  readonly legal: readonly A[];
  /** Whether this seat can undo its last action. */
  readonly canUndo: boolean;
  /** The outcome of the match so far. */
  readonly result: Extract<ServerMessage<V, A>, { type: 'state' }>['result'];
}

/** A joined connection. */
export interface Client<V = unknown, A = unknown> {
  /**
   * The current seat, or `'spectator'`. It follows the renumberings of the server: read it again
   * rather than keeping a copy, and listen to the `seat` event to know each change.
   */
  readonly seat: Extract<ServerMessage, { type: 'welcome' }>['seat'];
  /** The seat token, to keep: only present when a new seat was taken. */
  readonly token: string | undefined;
  /** The last `state` received, or `null` before the first one. */
  readonly state: ClientState<V, A> | null;
  /**
   * Plays an action, sent with the version of {@link Client.state}, and resolves with the next
   * `state` of this seat. One move at a time: while one is in flight, or while the connection is
   * lost or being restored, nothing is sent and the call rejects at once.
   *
   * @param action - One of `state.legal`.
   * @throws {ClientError} With the `code` of the server's refusal (`illegal_action`, `not_awaited`,
   * `game_over`, `stale_version`, ...), or a {@link LocalErrorCode}. After `stale_version`, the
   * rejection comes once the `state` the server sends again has been received: `state` is then
   * up to date, and the client has resent nothing.
   * @returns The `state` that follows the move.
   */
  play(action: A): Promise<ClientState<V, A>>;
  /**
   * Undoes the last action of this seat while `state.canUndo` is true; same rules as
   * {@link Client.play}.
   *
   * @throws {ClientError} As {@link Client.play}; the server answers `nothing_to_undo` when there
   * is nothing to undo.
   * @returns The `state` that follows.
   */
  undo(): Promise<ClientState<V, A>>;
  /** The last `room` received, or `null` before the first one. */
  readonly room: RoomView | null;
  /**
   * Sets the options of the next match (`optionsBy: 'host'`), or proposes them (`'proposal'`).
   * Sends `options`. Like every room command, it resolves with the next `room` received and
   * rejects with the `code` of the server's refusal (`not_host`, `not_lobby`, `invalid_options`,
   * ...), or with a {@link LocalErrorCode} (`busy` while a move or another room command is in
   * flight, `disconnected` while the connection is lost or after `close()`).
   *
   * @param options - The options, checked by the game.
   * @returns The `room` that follows.
   */
  setOptions(options: unknown): Promise<RoomView>;
  /**
   * Accepts proposal `n`; the match starts once every seat has accepted. Sends `accept`. Accepting
   * a proposal this seat already accepted changes nothing, so the server answers nothing and the
   * promise stays pending until the next `room`.
   *
   * @param n - The number of the proposal, from `room.proposal.n`.
   * @returns The `room` that follows (`unknown_proposal` rejects).
   */
  accept(n: number): Promise<RoomView>;
  /**
   * The host starts the match (`optionsBy: 'host'`). Sends `start`.
   *
   * @returns The `room` that follows (`not_host`, `not_enough_seats`, `not_lobby` reject).
   */
  start(): Promise<RoomView>;
  /**
   * After the end, asks for a new match with the same seats; it starts once every seat has asked.
   * Sends `rematch`.
   *
   * @returns The `room` that follows (`no_rematch`, `not_lobby`, `not_playing` reject).
   */
  rematch(): Promise<RoomView>;
  /**
   * Leaves the room for good. Sends `leave`. Once the server has answered, the token of the room
   * is erased from the `tokenStore`, the connection is closed with code 1000 and the client never
   * reconnects: like after {@link Client.close}, nothing is emitted afterwards.
   *
   * @returns The last `room` the server sent to this seat.
   */
  leave(): Promise<RoomView>;
  /**
   * Listens to an event.
   *
   * @param event - The event name.
   * @param listener - Called with each message of that kind.
   * @returns A function that removes the listener.
   */
  on<E extends keyof ClientEvents<V, A>>(
    event: E,
    listener: (value: ClientEvents<V, A>[E]) => void,
  ): () => void;
  /** Closes the connection with code 1000 and stops any reconnection. Nothing is emitted afterwards. */
  close(): void;
}

type Listener = (value: never) => void;
type StateMessage<V, A> = Extract<ServerMessage<V, A>, { type: 'state' }>;

/** The close codes after which the client comes back: a lost connection and a stopping server. */
const RECONNECT_CODES = new Set([1006, 1001]);
/** The refusals after which the token is worthless. */
const DEAD_TOKEN_CODES = new Set(['seat_left', 'bad_token']);
const defaultStore = memoryTokenStore();
const LOCAL_TEXT: Record<LocalErrorCode, string> = {
  busy: 'A move is already in flight: wait for its answer.',
  disconnected: 'The connection is lost: wait for it to come back.',
  no_state: 'No state was received yet: there is no version to play on.',
};

interface Plan {
  readonly initialDelayMs: number;
  readonly maxDelayMs: number;
  readonly maxAttempts: number;
}

function reconnectPlan(setting: ConnectOptions['reconnect']): Plan | null | undefined {
  if (setting === false) return null;
  const { initialDelayMs = 500, maxDelayMs = 10_000, maxAttempts = Infinity } = setting ?? {};
  const valid = (n: number): boolean => n >= 0; // false for NaN too
  if (
    !valid(initialDelayMs) ||
    !valid(maxDelayMs) ||
    !valid(maxAttempts) ||
    (!Number.isInteger(maxAttempts) && maxAttempts !== Infinity)
  ) {
    return undefined;
  }
  return { initialDelayMs, maxDelayMs, maxAttempts };
}

/** Opens a connection, joins the room, resolves once the server answers `welcome`, then keeps it. */
function openAndJoin<V, A>(options: ConnectOptions): Promise<Client<V, A>> {
  const Socket =
    options.WebSocket ?? (globalThis as { WebSocket?: WebSocketConstructor }).WebSocket;
  if (Socket === undefined) {
    return Promise.reject(new ClientError('No WebSocket is available: pass one as `WebSocket`.'));
  }
  const checked = reconnectPlan(options.reconnect);
  if (checked === undefined) {
    return Promise.reject(new ClientError('The reconnect settings are not valid.'));
  }
  const plan: Plan | null = checked;
  const wait = options.setTimeout ?? ((fn: () => void, ms: number): unknown => setTimeout(fn, ms));
  const unwait =
    options.clearTimeout ??
    ((handle: never): void => {
      clearTimeout(handle);
    });
  const store = options.tokenStore ?? defaultStore;
  const spectator = options.spectator === true;

  const listeners = new Map<string, Set<Listener>>();
  // Messages that arrive before the first listener of their event is added (the `room` and
  // `state` that follow `welcome` come at once) wait here, and reach that first listener.
  const pending = new Map<string, unknown[]>();
  // A listener may have called close() since the last check: read straight, `closedByUs` would
  // stay narrowed by that check, and TypeScript and eslint would take it for always false.
  const isClosed = (): boolean => closedByUs;
  const emit = (event: string, value: unknown): void => {
    // A listener may have called close(): nothing more is emitted, nor kept for a later listener.
    if (closedByUs) return;
    const set = listeners.get(event);
    if (set === undefined) {
      pending.set(event, [...(pending.get(event) ?? []), value]);
      return;
    }
    for (const listener of set) {
      if (isClosed()) return;
      (listener as (v: unknown) => void)(value);
    }
  };

  // The token never leaves this closure except in the `hello` and the store.
  let token = spectator ? undefined : (options.token ?? store.get(options.room));
  // The version of the last `state` handed over, or of the last history entry.
  let lastVersion: number | undefined;
  let ws: WebSocketLike | undefined;
  let socketOpen = false;
  let closedByUs = false;
  let attempt = 0;
  let lastCode = 1006;
  let timer: { handle: unknown } | undefined;
  // After a reconnection, the live `state` waits for the history missed to be read.
  let catchingUp = false;
  // Set at a welcome that asks for history: the server then sends the `state` and the history
  // together, or neither (a room back in the lobby).
  let expectHistory = false;
  let held: StateMessage<V, A>[] = [];
  // The last `state` handed over, and the one move in flight, if any.
  let current: ClientState<V, A> | null = null;
  let inFlight: {
    resolve: (state: ClientState<V, A>) => void;
    reject: (error: ClientError) => void;
    // Set on `stale_version`: the rejection waits for the `state` the server sends again.
    refusal?: ClientError;
  } | null = null;
  // The last `room` received, and the one room command in flight, if any.
  let currentRoom: RoomView | null = null;
  let command: {
    resolve: (room: RoomView) => void;
    reject: (error: ClientError) => void;
    leaving: boolean;
  } | null = null;
  // True from `welcome` to the loss of the connection.
  let joinedNow = false;
  // The current seat: set at the first `welcome`, then kept up to date by later ones.
  let seat: Extract<ServerMessage, { type: 'welcome' }>['seat'] = 'spectator';
  let first: { resolve: (client: Client<V, A>) => void; reject: (error: Error) => void } | null =
    null;

  const setSeat = (next: typeof seat): void => {
    if (next === seat) return;
    seat = next;
    emit('seat', { seat });
  };

  const finish = (code: number, reason: string): void => {
    emit('close', { code, reason });
  };

  const emitState = (message: StateMessage<V, A>): void => {
    lastVersion = message.version;
    const { version, view, awaiting, legal, canUndo, result } = message;
    current = { version, view, awaiting, legal, canUndo, result };
    const waiting = inFlight;
    inFlight = null;
    emit('state', message);
    if (waiting?.refusal !== undefined) waiting.reject(waiting.refusal);
    else waiting?.resolve(current);
  };

  const failInFlight = (code: LocalErrorCode): void => {
    const waiting = inFlight;
    inFlight = null;
    waiting?.reject(new ClientError(LOCAL_TEXT[code], { code }));
    const issued = command;
    command = null;
    issued?.reject(new ClientError(LOCAL_TEXT[code], { code }));
  };

  // Stops everything and emits nothing more: what `close()` and a finished `leave()` do.
  const shutDown = (): void => {
    if (closedByUs) return;
    closedByUs = true;
    failInFlight('disconnected');
    if (timer !== undefined) unwait(timer.handle as never);
    timer = undefined;
    listeners.clear();
    pending.clear();
    held = [];
    if (socketOpen) ws?.close(1000);
  };

  // Sends a room command; its answer is the next `room`, or an `error`.
  const sendCommand = (message: ClientMessage): Promise<RoomView> => {
    if (closedByUs || !joinedNow || !socketOpen) {
      return Promise.reject(new ClientError(LOCAL_TEXT.disconnected, { code: 'disconnected' }));
    }
    if (inFlight !== null || command !== null) {
      return Promise.reject(new ClientError(LOCAL_TEXT.busy, { code: 'busy' }));
    }
    return new Promise((resolve, reject) => {
      command = { resolve, reject, leaving: message.type === 'leave' };
      ws?.send(JSON.stringify(message));
    });
  };

  // A move can leave once the seat is joined and any history missed has been read.
  const send = (build: (version: number) => ClientMessage): Promise<ClientState<V, A>> => {
    if (closedByUs || !joinedNow || !socketOpen || expectHistory || catchingUp) {
      return Promise.reject(new ClientError(LOCAL_TEXT.disconnected, { code: 'disconnected' }));
    }
    if (inFlight !== null || command !== null) {
      return Promise.reject(new ClientError(LOCAL_TEXT.busy, { code: 'busy' }));
    }
    if (current === null) {
      return Promise.reject(new ClientError(LOCAL_TEXT.no_state, { code: 'no_state' }));
    }
    const message = build(current.version);
    return new Promise((resolve, reject) => {
      inFlight = { resolve, reject };
      ws?.send(JSON.stringify(message));
    });
  };

  const endCatchUp = (): void => {
    catchingUp = false;
    const waiting = held;
    held = [];
    for (const message of waiting) {
      if (closedByUs) return;
      emitState(message);
    }
  };

  const scheduleAttempt = (plan: Plan): void => {
    attempt += 1;
    if (attempt > plan.maxAttempts) {
      finish(lastCode, 'reconnect_failed');
      return;
    }
    const delayMs = Math.min(plan.initialDelayMs * 2 ** (attempt - 1), plan.maxDelayMs);
    emit('reconnecting', { attempt, delayMs });
    // A `reconnecting` listener may have called close(): no wait is armed.
    if (closedByUs) return;
    const entry: { handle: unknown } = { handle: undefined };
    timer = entry;
    entry.handle = wait(() => {
      timer = undefined;
      open();
    }, delayMs);
  };

  function open(): void {
    if (closedByUs) return;
    let socket: WebSocketLike;
    try {
      socket = new (Socket as new (url: string) => WebSocketLike)(options.url);
    } catch {
      if (first !== null) {
        first.reject(new ClientError('The WebSocket address is not valid.'));
        return;
      }
      if (plan !== null) scheduleAttempt(plan);
      return;
    }
    ws = socket;
    socketOpen = true;
    let joined = false;
    let ignored = false;
    const since = lastVersion;

    const abandon = (): void => {
      ignored = true;
      socketOpen = false;
      socket.close(1000);
    };

    socket.onopen = () => {
      if (closedByUs) return;
      const hello: ClientMessage = {
        type: 'hello',
        room: options.room,
        ...(token === undefined ? {} : { token }),
        ...(spectator ? { spectator: true as const } : {}),
        ...(since === undefined ? {} : { since }),
      };
      socket.send(JSON.stringify(hello));
    };
    socket.onerror = () => undefined;
    socket.onclose = (event: { code: number; reason: string }) => {
      socketOpen = false;
      if (ignored || closedByUs) return;
      joinedNow = false;
      failInFlight('disconnected');
      lastCode = event.code;
      if (event.reason === 'room_closed') store.delete(options.room);
      held = [];
      catchingUp = false;
      expectHistory = false;
      if (first !== null) {
        first.reject(new ClientError('The connection closed before the server answered.'));
        return;
      }
      if (RECONNECT_CODES.has(event.code) && plan !== null) scheduleAttempt(plan);
      else finish(event.code, event.reason);
    };
    socket.onmessage = (event: { data: unknown }) => {
      if (ignored || closedByUs || typeof event.data !== 'string') return;
      let message: ServerMessage<V, A>;
      try {
        message = JSON.parse(event.data) as ServerMessage<V, A>;
      } catch {
        return;
      }
      if (message.type === 'error' && DEAD_TOKEN_CODES.has(message.code)) {
        store.delete(options.room);
        token = undefined;
      }
      if (!joined) {
        if (message.type === 'welcome') {
          joined = true;
          joinedNow = true;
          if (message.token !== undefined && !spectator) {
            token = message.token;
            store.set(options.room, token);
          }
          if (first !== null) {
            seat = message.seat;
            const { resolve } = first;
            first = null;
            resolve({
              get seat() {
                return seat;
              },
              token: message.token,
              on(name, listener) {
                const set = listeners.get(name) ?? new Set<Listener>();
                set.add(listener);
                listeners.set(name, set);
                for (const value of pending.get(name) ?? []) {
                  if (closedByUs) break;
                  (listener as Listener)(value as never);
                }
                pending.delete(name);
                return () => {
                  set.delete(listener);
                };
              },
              get state() {
                return current;
              },
              get room() {
                return currentRoom;
              },
              setOptions: (options) => sendCommand({ type: 'options', options }),
              accept: (n) => sendCommand({ type: 'accept', n }),
              start: () => sendCommand({ type: 'start' }),
              rematch: () => sendCommand({ type: 'rematch' }),
              leave: () => sendCommand({ type: 'leave' }),
              play: (action) => send((version) => ({ type: 'action', version, action })),
              undo: () => send((version) => ({ type: 'undo', version })),
              close: shutDown,
            });
          } else {
            const reconnectedAfter = attempt;
            attempt = 0;
            expectHistory = since !== undefined;
            setSeat(message.seat);
            emit('reconnected', { attempt: reconnectedAfter });
          }
        } else if (message.type === 'error') {
          abandon();
          if (first !== null) {
            const { reject } = first;
            first = null;
            reject(new ClientError(message.message, { code: message.code }));
          } else {
            emit('error', message);
            const refused = message.code === 'bad_token' || message.code === 'room_not_found';
            finish(1008, refused ? 'refused' : message.code);
          }
        }
        return;
      }
      if (message.type === 'welcome') {
        // A renumbering: only the seat moves; the token, history and state are left alone.
        setSeat(message.seat);
      } else if (message.type === 'state') {
        if (expectHistory) {
          expectHistory = false;
          catchingUp = true;
        }
        if (catchingUp) held.push(message);
        else emitState(message);
      } else if (message.type === 'history') {
        emit('history', message);
        if (isClosed()) return;
        const newest = message.entries.at(-1);
        if (newest !== undefined && catchingUp) lastVersion = newest.version;
        if (catchingUp) {
          if (message.next === null) endCatchUp();
          else socket.send(JSON.stringify({ type: 'history', from: message.next }));
        }
      } else if (message.type === 'room') {
        if (message.room.phase === 'lobby') {
          expectHistory = false;
          if (catchingUp) endCatchUp();
          if (isClosed()) return;
        }
        currentRoom = message.room;
        emit('room', message);
        const issued = command;
        command = null;
        if (issued !== null) {
          if (issued.leaving) {
            store.delete(options.room);
            token = undefined;
            shutDown();
          }
          issued.resolve(message.room);
        }
      } else if (message.type === 'error') {
        if (catchingUp && message.code === 'unavailable') endCatchUp();
        emit('error', message);
        if (command !== null) {
          const { reject } = command;
          command = null;
          reject(new ClientError(message.message, { code: message.code }));
        } else if (inFlight !== null) {
          const refusal = new ClientError(message.message, { code: message.code });
          if (message.code === 'stale_version') inFlight.refusal = refusal;
          else {
            const { reject } = inFlight;
            inFlight = null;
            reject(refusal);
          }
        }
      }
    };
  }

  return new Promise((resolve, reject) => {
    first = { resolve, reject };
    open();
  });
}

/**
 * Opens the connection, sends `hello` and resolves on `welcome`. The token of a new seat is kept
 * in `tokenStore`; when the connection is then lost (1006) or the server stops (1001), the client
 * waits, then joins again with its token and the version of the last `state` it received, reads
 * the history it missed (one `history` page at a time, each emitted as a `history` event) and
 * carries on. It does not come back after `refused`, `replaced`, `room_closed`, `too_large`,
 * `rate_limited` or `hello_timeout`: a final `close` is emitted instead.
 *
 * The `seat` of the returned client follows the renumberings of the server; the `seat` event
 * signals each change.
 *
 * @param options - The server address, the room and how to join it.
 * @throws {ClientError} With the protocol error `code` when the server refuses the `hello`
 * (`room_not_found`, `bad_token`, `room_full`, ...), or without a code when the connection fails,
 * or when the `reconnect` settings are not valid.
 * @returns The joined connection.
 */
export function connect<V = unknown, A = unknown>(options: ConnectOptions): Promise<Client<V, A>> {
  return openAndJoin<V, A>(options);
}
