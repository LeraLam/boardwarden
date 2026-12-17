import type { GameDefinition } from '@boardwarden/core';
import {
  createRuntime,
  ERROR_TEXT,
  memoryStorage,
  type ClientMessage,
  type ConnectionHandler,
  type JournalLine,
  type Limits,
  type LogEntry,
  type ProtocolErrorCode,
  type RoomConfig,
  type Runtime,
  type ServerMessage,
  type Storage,
} from '../src/index.js';
import { connectFake, fakeClock } from '../src/testing/index.js';
import type { FakeConnection } from '../src/testing/index.js';

/**
 * Waits until every pending promise has settled. With `memoryStorage`, the room queues only
 * chain promises that are already resolved, so they all run before the next macrotask.
 */
export const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Sends a client message as JSON text. */
export function say(handler: ConnectionHandler, message: ClientMessage): void {
  handler.message(JSON.stringify(message));
}

/** A fake client: its connection, its handler, and the messages it received. */
export interface Client {
  readonly connection: FakeConnection;
  readonly handler: ConnectionHandler;
}

/** Connects a fake client, sends `hello`, and waits for the answer. */
export async function join(
  runtime: Runtime,
  hello: Omit<Extract<ClientMessage, { type: 'hello' }>, 'type'>,
  address?: string,
): Promise<Client> {
  const client = connectFake(runtime, address);
  say(client.handler, { type: 'hello', ...hello });
  await settle();
  return client;
}

/** The messages of one type that a connection received, in order. */
export function received<T extends ServerMessage['type']>(
  connection: FakeConnection,
  type: T,
): Extract<ServerMessage, { type: T }>[] {
  return connection.sent.filter(
    (message): message is Extract<ServerMessage, { type: T }> => message.type === type,
  );
}

/** The time the fake clock of {@link setup} starts at. */
export const START = Date.UTC(2026, 11, 3, 12);

/** Optional settings of {@link setup}. */
export interface Settings<S, A, V, O> {
  room?: Partial<RoomConfig>;
  limits?: Partial<Limits>;
  storage?: Storage;
  newSeed?: () => string;
  randomBytes?: (n: number) => Uint8Array;
  randomInt?: (max: number) => number;
  previousVersions?: readonly GameDefinition<S, A, V, O>[];
  /** The time the fake clock starts at; {@link START} by default. */
  at?: number;
  /** Receives the log entries instead of `logs`. */
  log?: (entry: LogEntry) => void;
}

/** A runtime of `game` on a fake clock at {@link START}, whose log entries are kept in `logs`. */
export function setup<S, A, V, O>(
  game: GameDefinition<S, A, V, O>,
  settings: Settings<S, A, V, O> = {},
) {
  const clock = fakeClock(settings.at ?? START);
  const storage = settings.storage ?? memoryStorage();
  const logs: LogEntry[] = [];
  const runtime = createRuntime({
    game,
    storage,
    clock,
    room: settings.room ?? {},
    limits: settings.limits ?? {},
    log: settings.log ?? ((entry) => logs.push(entry)),
    ...(settings.newSeed === undefined ? {} : { newSeed: settings.newSeed }),
    ...(settings.randomBytes === undefined ? {} : { randomBytes: settings.randomBytes }),
    ...(settings.randomInt === undefined ? {} : { randomInt: settings.randomInt }),
    ...(settings.previousVersions === undefined
      ? {}
      : { previousVersions: settings.previousVersions }),
  });
  return { clock, storage, runtime, logs };
}

/** Forgets what the clients received so far. */
export function clear(clients: readonly Client[]): void {
  for (const client of clients) client.connection.sent.length = 0;
}

/** The item `i` of a list, which must exist. */
export function nth<T>(list: readonly T[], i: number): T {
  const item = list[i];
  if (item === undefined) throw new Error(`no item ${String(i)}`);
  return item;
}

/** Creates a room, seats the host with its token and `seats - 1` guests, and clears their messages. */
export async function openRoom(runtime: Runtime, seats: number, options?: unknown) {
  const result = await runtime.createRoom({ address: '10.0.0.1', options });
  if ('refused' in result) throw new Error(result.refused);
  const { roomId } = result;
  const clients = [await join(runtime, { room: roomId, token: result.token })];
  const tokens = [result.token];
  for (let i = 1; i < seats; i++) {
    const guest = await join(runtime, { room: roomId });
    clients.push(guest);
    tokens.push(received(guest.connection, 'welcome')[0]?.token ?? '');
  }
  clear(clients);
  return { roomId, clients, tokens, at: (seat: number): Client => nth(clients, seat) };
}

/** The error message of `code`, with its fixed text. */
export const error = (code: ProtocolErrorCode): ServerMessage => ({
  type: 'error',
  code,
  message: ERROR_TEXT[code],
});

/** The last `room` view a client received. */
export const lastRoom = (client: Client) => received(client.connection, 'room').at(-1)?.room;

/** The lines of the journal of match `matchNo` of `roomId`, or `[]` when there is none. */
export async function journal(
  storage: Storage,
  roomId: string,
  matchNo = 1,
): Promise<JournalLine[]> {
  return (await storage.readMatch(`${roomId}-${String(matchNo)}`))?.lines ?? [];
}
