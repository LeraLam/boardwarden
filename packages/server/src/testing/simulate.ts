import { deriveSeed, nextInt, randomAction, rebuild, seedRng } from '@boardwarden/core';
import type { GameDefinition, JournalHeader, Seat, Viewer } from '@boardwarden/core';
import { DEFAULT_ROOM_CONFIG, type Limits, type RoomConfig } from '../config.js';
import { entriesOf, readJournal } from '../journal-replay.js';
import { memoryStorage } from '../memory-storage.js';
import type { ClientMessage, EndOutcome, ProtocolErrorCode, ServerMessage } from '../protocol.js';
import { createRuntime, type ConnectionHandler } from '../runtime.js';
import type { Storage, StoredMatch } from '../storage.js';
import { fakeClock } from './fake-clock.js';

/** The settings of {@link simulateMatch}. */
export interface SimulationOptions {
  /** How many seats play. */
  seats: number;
  /**
   * The seed of the match, 32 hexadecimal characters. The room id, the tokens and the seat order
   * of the runtime are drawn from it too, so that the same options give the same report.
   */
  seed: string;
  /** The seed of the simulated players' choices; `deriveSeed(seed, 'bot')` by default. */
  botSeed?: string;
  /**
   * The options of the match, as a client sends them: given when the room is created, and with
   * `optionsBy: 'proposal'` proposed by the host too. None by default.
   */
  options?: unknown;
  /**
   * The room settings; missing fields take `DEFAULT_ROOM_CONFIG`. With `spectators` above 0, a
   * spectator watches the match.
   */
  room?: Partial<RoomConfig>;
  /**
   * Limits; missing fields take `DEFAULT_LIMITS`, except `maxMessagesPerSecond`, unlimited by
   * default: the simulated players send their messages without letting time pass.
   */
  limits?: Partial<Limits>;
  /**
   * Where the room and its match are kept; a new `memoryStorage()` by default. Give an empty one:
   * the runtime restores what it holds when it starts.
   */
  storage?: Storage;
  /**
   * Connections lost: at step `atStep`, the connection of `seat` is closed, and `forMs` later it
   * comes back with its token and the version of the last `state` it received (`since`). A seat
   * already disconnected at `atStep` stays as it is.
   */
  disconnect?: readonly {
    /** The seat whose connection is lost. */
    seat: Seat;
    /** The step at which it is lost. */
    atStep: number;
    /** How long it stays away, in milliseconds of the simulated clock. */
    forMs: number;
  }[];
  /** The most steps played; 10 000 by default. */
  maxSteps?: number;
}

/** What {@link simulateMatch} observed. */
export interface SimulationReport<V> {
  /** How the match ended (always `over`: a stop fails the simulation), or `null` when `maxSteps` were played first. */
  ending: EndOutcome | null;
  /** How many steps were played: in each, a seat sent an action, or the clock moved on. */
  steps: number;
  /** Every message the runtime sent, in order, as a client receives it (its JSON form). */
  messages: readonly {
    /** The viewer the recipient joined as. */
    to: Viewer;
    /** The message. */
    message: ServerMessage<V>;
  }[];
  /** The match as stored: header, seed and journal. */
  match: StoredMatch;
  /** The id of the room. */
  roomId: string;
}

/** A `state` message. */
type State<V> = Extract<ServerMessage<V>, { type: 'state' }>;

/** A simulated client: the connection of one seat, or of the spectator. */
export interface Client<V, W extends Viewer = Viewer> {
  /** The viewer it joined as; it names the client in the report, even once a rematch moved it. */
  readonly viewer: W;
  /** The handler of its last connection. */
  handler: ConnectionHandler;
  connected: boolean;
  /** The token of the seat, once known; `''` before. */
  token: string;
  /** The last `state` received. */
  state: State<V> | null;
  /** When it comes back, while disconnected. */
  back: number | null;
  /** The error codes it is to receive next, in order, provoked on purpose: they fail nothing. */
  expected: ProtocolErrorCode[];
}

/** What a {@link Probe} can do. */
export interface ProbeTools<V> {
  /**
   * Sends `message` from `client`. With `expected`, the client is to receive that error next:
   * it does not fail the simulation, but its absence does, at the next `settle`.
   */
  send(client: Client<V>, message: ClientMessage, expected?: ProtocolErrorCode): void;
  /** Closes the connection of `player` and opens a new one at once, with its token and `since`. */
  reconnect(player: Client<V, Seat>): void;
  /** Waits until the runtime is idle; throws when the simulation failed. */
  settle(): Promise<void>;
}

/**
 * Extra steps of a simulated match, for `checkMessageLeaks` (internal: the package does not
 * export it). A probe plays as a client: it sends only what a client can send.
 */
export interface Probe<V> {
  /**
   * Called at a step where `player`, connected and awaited in `state`, is about to play.
   *
   * @returns `true` when the probe sent something instead: the step is used, and `player` may
   * play at a later step.
   */
  beforePlay(player: Client<V, Seat>, state: State<V>, tools: ProbeTools<V>): boolean;
  /**
   * Called after the last step, once the report is built, before the runtime closes; the
   * messages it leads to are added to the report's `messages`.
   *
   * @param seats - The seats, in seat order.
   * @param spectator - The spectator, if any.
   */
  atEnd(
    seats: readonly Client<V, Seat>[],
    spectator: Client<V, 'spectator'> | null,
    tools: ProbeTools<V>,
  ): Promise<void>;
}

const ADDRESS = '127.0.0.1';
const DEFAULT_MAX_STEPS = 10_000;

/** A draw from 0 to `max - 1`, from a generator seeded with `seed`: same seed, same draws. */
function drawsFrom(seed: string): (max: number) => number {
  let rng = seedRng(seed);
  return (max) => {
    const [value, next] = nextInt(rng, max);
    rng = next;
    return value;
  };
}

/**
 * `storage`, with its calls in progress counted, and a way to wait until the runtime has nothing
 * left to do: the runtime waits on nothing but its storage, so it is idle once the callbacks
 * pending have run and no call is in progress.
 */
function watched(storage: Storage): { storage: Storage; idle: () => Promise<void> } {
  const running = new Set<Promise<unknown>>();
  function track<T>(promise: Promise<T>): Promise<T> {
    running.add(promise);
    const done = (): void => {
      running.delete(promise);
    };
    void promise.then(done, done);
    return promise;
  }
  return {
    storage: {
      saveRoom: (room) => track(storage.saveRoom(room)),
      deleteRoom: (id) => track(storage.deleteRoom(id)),
      listRooms: () => track(storage.listRooms()),
      createMatch: (id, header, seed) => track(storage.createMatch(id, header, seed)),
      appendLine: (id, line, expected) => track(storage.appendLine(id, line, expected)),
      readMatch: (id) => track(storage.readMatch(id)),
    },
    idle: async () => {
      for (;;) {
        await new Promise((resolve) => setImmediate(resolve));
        if (running.size === 0) return;
        await Promise.allSettled(running);
      }
    },
  };
}

const named = (viewer: Viewer): string =>
  viewer === 'spectator' ? 'the spectator' : `seat ${String(viewer)}`;

/**
 * Plays a whole match of `game` without network or real time, to test a game on the
 * runtime: a runtime on a fake clock, and simulated clients that play as any client would, from
 * what they receive.
 *
 * The room is created, each seat joins in order (and a spectator with `room.spectators` above 0),
 * then the match starts: the host starts it, or with `optionsBy: 'proposal'` it proposes the
 * options and every other seat accepts them. Then, step by step: the seats whose connection was
 * lost at this step go away, those whose time has come back reconnect; the first seat, in seat
 * order, that is connected and awaited in the last `state` it received plays an action drawn
 * from that state's `legal`, at that state's version; when no connected seat is awaited and a
 * seat is away, the clock moves on to the next timer or return. It stops at the end of the match,
 * or after `maxSteps` steps.
 *
 * The simulation fails (the promise rejects), naming the step, when a client receives an `error`
 * (with its code), when the server closes a connection before the end, when the runtime logs an
 * error, when the match does not start, when every seat is connected and none is awaited while
 * the match is not over (a deadlock), when the match is stopped (`stopped`, with its reason:
 * `default_loop` for `defaultAction`s that never end it, for example), and when an awaited seat
 * has no legal action: the error is then the one `randomAction` gives on the match rebuilt from
 * its journal, which names `legalActions`.
 *
 * Known limit, that of the runtime's `state` (its `legal` comes from the current state, the rest
 * from the committed one): in a game where a provisional action removes other seats from
 * `awaiting`, the driver may play for such a seat an action the server refuses.
 *
 * @param game - The game.
 * @param options - The seats, the seed and the optional settings.
 * @returns What happened: the ending, the steps, every message received, the stored match.
 * @throws RangeError when `seats` is not a whole number from 1, or when `disconnect` names a seat
 * that does not exist.
 */
export async function simulateMatch<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  options: SimulationOptions,
): Promise<SimulationReport<V>> {
  return simulate(game, options, null);
}

/**
 * {@link simulateMatch}, with the extra steps of `probe` (internal: for `checkMessageLeaks`).
 * An `error` that a probe provoked on purpose fails nothing.
 *
 * @param game - The game.
 * @param options - As for {@link simulateMatch}.
 * @param probe - The extra steps, or `null` for none.
 * @returns As {@link simulateMatch}.
 * @throws As {@link simulateMatch}.
 */
export async function simulate<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  options: SimulationOptions,
  probe: Probe<V> | null,
): Promise<SimulationReport<V>> {
  const { seats, seed } = options;
  if (!Number.isInteger(seats) || seats < 1) {
    throw new RangeError(
      `simulateMatch: seats must be a whole number from 1, got ${String(seats)}`,
    );
  }
  const disconnect = options.disconnect ?? [];
  for (const { seat } of disconnect) {
    if (!Number.isInteger(seat) || seat < 0 || seat >= seats) {
      throw new RangeError(
        `simulateMatch: cannot disconnect seat ${String(seat)}, the match has ${String(seats)} seats`,
      );
    }
  }
  const botSeed = options.botSeed ?? deriveSeed(seed, 'bot');
  const choose = drawsFrom(botSeed);
  const clock = fakeClock();
  const storage = options.storage ?? memoryStorage();
  const store = watched(storage);
  const room = { ...DEFAULT_ROOM_CONFIG, ...options.room };

  const byte = drawsFrom(deriveSeed(seed, 'random-bytes'));
  const messages: { to: Viewer; message: ServerMessage<V> }[] = [];
  /** Every client, seats then the spectator. */
  const clients: Client<V>[] = [];
  let step = 0;
  let failure: Error | null = null;
  let ending: EndOutcome | null = null;
  let matchNo = 0;
  let proposal = 0;
  let finished = false;
  const fail = (what: string, cause?: unknown): void => {
    failure ??= new Error(`simulateMatch: ${what} at step ${String(step)}`, { cause });
  };

  const runtime = createRuntime({
    game,
    storage: store.storage,
    clock,
    room,
    limits: { maxMessagesPerSecond: Number.MAX_SAFE_INTEGER, ...options.limits },
    newSeed: () => seed,
    randomBytes: (n) => Uint8Array.from({ length: n }, () => byte(256)),
    randomInt: drawsFrom(deriveSeed(seed, 'random-int')),
    log: (entry) => {
      if (entry.level === 'error') fail(`the runtime logged ${entry.event}`, entry.error);
    },
  });

  /** Records what `client` receives, as JSON, and learns from it. */
  function receive(client: Client<V>, sent: ServerMessage): void {
    // The shutdown at the end is not part of the match, and its messages arrive after the report.
    if (finished) return;
    const message = JSON.parse(JSON.stringify(sent)) as ServerMessage<V>;
    messages.push({ to: client.viewer, message });
    switch (message.type) {
      case 'welcome':
        if (message.token !== undefined) client.token = message.token;
        break;
      case 'room':
        ({ matchNo, ending } = message.room);
        proposal = message.room.proposal?.n ?? 0;
        // The simulation never stops a match: a stop comes from the game or its settings.
        if (ending?.status === 'stopped') fail(`the match stopped (${ending.reason})`);
        break;
      case 'state':
        client.state = message;
        break;
      case 'error':
        if (client.expected[0] === message.code) client.expected.shift();
        else fail(`${named(client.viewer)} received the error ${message.code}`);
        break;
      default:
        break;
    }
  }

  function say(client: Client<V>, message: ClientMessage): void {
    client.handler.message(JSON.stringify(message));
  }

  /** Opens a connection for `client` and sends `hello`. */
  function connect(
    client: Client<V>,
    hello: Omit<Extract<ClientMessage, { type: 'hello' }>, 'type'>,
  ) {
    client.connected = true;
    client.handler = runtime.connect({
      address: ADDRESS,
      send: (message) => {
        receive(client, message);
      },
      close: (reason) => {
        if (!finished && ending === null) {
          fail(`the server closed the connection of ${named(client.viewer)} (${reason})`);
        }
      },
    });
    say(client, { type: 'hello', ...hello });
  }

  function newClient<W extends Viewer>(viewer: W): Client<V, W> {
    const none: ConnectionHandler = { message: () => undefined, closed: () => undefined };
    const client: Client<V, W> = {
      viewer,
      handler: none,
      connected: false,
      token: '',
      state: null,
      back: null,
      expected: [],
    };
    clients.push(client);
    return client;
  }

  /** Waits until the runtime is idle, then fails if anything went wrong. */
  async function settle(): Promise<void> {
    await store.idle();
    for (const { viewer, expected } of clients) {
      const [code] = expected;
      if (code !== undefined) fail(`${named(viewer)} did not receive the error ${code}`);
    }
    if (failure !== null) throw failure;
  }

  /** Connects `player` again, with its token and the version of the last `state` it received. */
  function comeBack(player: Client<V, Seat>, roomId: string): void {
    const hello = { room: roomId, token: player.token };
    connect(player, player.state === null ? hello : { ...hello, since: player.state.version });
  }

  const ended = (): boolean => ending !== null;
  const journalId = (roomId: string): string => `${roomId}-${String(matchNo)}`;

  /** The first seat, in seat order, connected and awaited in the last `state` it received. */
  function turn(
    players: readonly Client<V, Seat>[],
  ): { player: Client<V, Seat>; state: State<V> } | null {
    for (const player of players) {
      const { state } = player;
      if (player.connected && state?.awaiting.some((e) => e.seat === player.viewer) === true) {
        return { player, state };
      }
    }
    return null;
  }

  /** Plays an action of `client`, an awaited seat, drawn from its last `state`. */
  async function play(client: Client<V, Seat>, state: State<V>, roomId: string): Promise<void> {
    if (state.legal.length === 0) {
      // The core explains why on the match itself: rebuilt from the journal, as a replay would.
      const { stored, definition } = await readJournal(storage, game, [], journalId(roomId));
      const header = stored.header as JournalHeader<O>;
      const match = rebuild(definition, header, stored.seed, entriesOf<A>(stored));
      randomAction(definition, match, client.viewer, seedRng(botSeed));
      throw new Error(
        `simulateMatch: ${named(client.viewer)} has no legal action at step ${String(step)}`,
      );
    }
    say(client, {
      type: 'action',
      version: state.version,
      action: state.legal[choose(state.legal.length)],
    });
  }

  /** Moves the clock on to the next timer, or to the next return of a seat; some seat is away. */
  function wait(players: readonly Client<V, Seat>[]): void {
    const now = clock.now();
    const delays = [
      clock.nextDelay(),
      ...players.map((p) => (p.back === null ? null : p.back - now)),
    ];
    const due = delays.filter((delay): delay is number => delay !== null);
    // Never empty: a seat is disconnected, so its return is due.
    if (due.length === 0) {
      throw new Error(`simulateMatch: no seat can play and nothing is due at step ${String(step)}`);
    }
    clock.advance(Math.min(...due));
  }

  try {
    await runtime.start();
    const created = await runtime.createRoom({ address: ADDRESS, options: options.options });
    if ('refused' in created) {
      throw new Error(`simulateMatch: the room was not created (${created.refused})`);
    }
    const { roomId } = created;
    const host = newClient(0);
    host.token = created.token;
    const players = [host, ...Array.from({ length: seats - 1 }, (_, i) => newClient(i + 1))];
    const spectator = room.spectators > 0 ? newClient('spectator') : null;
    const tools: ProbeTools<V> = {
      send: (client, message, expected) => {
        if (expected !== undefined) client.expected.push(expected);
        say(client, message);
      },
      reconnect: (player) => {
        player.handler.closed();
        comeBack(player, roomId);
      },
      settle,
    };
    for (const player of players) {
      connect(
        player,
        player.token === '' ? { room: roomId } : { room: roomId, token: player.token },
      );
      await settle();
    }
    if (spectator !== null) {
      connect(spectator, { room: roomId, spectator: true });
      await settle();
    }
    if (room.optionsBy === 'host') {
      say(host, { type: 'start' });
    } else if (options.options !== undefined) {
      say(host, { type: 'options', options: options.options });
      await settle();
      for (const guest of players.slice(1)) {
        say(guest, { type: 'accept', n: proposal });
        await settle();
      }
    }
    await settle();
    if (players.every((player) => player.state === null)) {
      throw new Error('simulateMatch: the match did not start');
    }

    const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
    // `ending` changes as messages arrive: read it through a call, not a narrowed variable.
    for (; step < maxSteps && !ended(); step++) {
      for (const lost of disconnect) {
        const player = players[lost.seat];
        if (lost.atStep !== step || player?.connected !== true) continue;
        player.connected = false;
        player.handler.closed();
        player.back = clock.now() + lost.forMs;
      }
      for (const player of players) {
        if (player.back === null || player.back > clock.now()) continue;
        player.back = null;
        comeBack(player, roomId);
      }
      await settle();
      const next = turn(players);
      if (next !== null) {
        if (probe?.beforePlay(next.player, next.state, tools) !== true) {
          await play(next.player, next.state, roomId);
        }
      } else if (players.some((player) => !player.connected)) wait(players);
      else {
        // Every seat sees the match as it is, and none is awaited: no timer can change that.
        throw new Error(
          `simulateMatch: the match is not over but no seat is awaited at step ${String(step)}`,
        );
      }
      await settle();
    }
    const { stored } = await readJournal(storage, game, [], journalId(roomId));
    const report = { ending, steps: step, messages, match: stored, roomId };
    if (probe !== null) await probe.atEnd(players, spectator, tools);
    return report;
  } finally {
    finished = true;
    await runtime.close();
  }
}
