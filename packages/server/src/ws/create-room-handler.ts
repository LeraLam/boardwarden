import type { IncomingMessage, ServerResponse } from 'node:http';
import { checkInteger } from '../config.js';
import { safeLog } from '../log.js';
import { ERROR_TEXT } from '../protocol.js';
import type { CreateRoomRefusal, CreateRoomResult, LogEntry, Runtime } from '../runtime.js';
import { clientAddress, foreignOrigin } from './origin.js';

/** The settings of {@link createRoomHandler}. */
export interface CreateRoomHandlerOptions {
  /**
   * Whether a trusted proxy stands in front: the expected origin then takes its scheme from
   * `X-Forwarded-Proto`, and the client address comes from `X-Forwarded-For`. `false` by default.
   */
  trustProxy?: boolean;
  /**
   * The largest request body accepted, in bytes, an integer from 1; a larger one gets 413. `1024`
   * by default.
   */
  maxBodyBytes?: number;
  /**
   * Receives the log entries: a room that could not be created (`create_room_failed`, with the
   * error). By default, they are written with `console.error`. A `log` that throws is ignored.
   */
  log?: (entry: LogEntry) => void;
}

/** A status and its fixed text: no detail of the request, the state or an exception. */
type Answer = readonly [status: number, text: string];

const METHOD_NOT_ALLOWED: Answer = [405, 'Only POST is allowed here.'];
const FOREIGN_ORIGIN: Answer = [403, 'This origin is not allowed.'];
const TOO_LARGE: Answer = [413, 'The request body is too large.'];
const BAD_REQUEST: Answer = [
  400,
  'The request is not valid. Send a JSON object with only an options field.',
];
const FAILED: Answer = [503, 'The room could not be created. Try again later.'];

const REFUSALS: Readonly<Record<CreateRoomRefusal, Answer>> = {
  rate: [429, 'Too many rooms were created from this address. Try again in a minute.'],
  full: [503, 'The server holds too many rooms. Try again later.'],
  per_address: [429, 'Too many rooms are open from this address. Try again later.'],
  invalid_options: [400, ERROR_TEXT.invalid_options],
  stopping: [503, 'The server is restarting. Try again in a moment.'],
};

const DEFAULT_MAX_BODY_BYTES = 1024;

function defaultLog(entry: LogEntry): void {
  console.error(entry);
}

/** Sends `value` as JSON, never cached. */
function sendJson(
  res: ServerResponse,
  status: number,
  value: unknown,
  headers: Record<string, string> = {},
): void {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(body)),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(body);
}

function sendError(
  res: ServerResponse,
  [status, text]: Answer,
  headers?: Record<string, string>,
): void {
  sendJson(res, status, { error: text }, headers);
}

/**
 * Reads the request body, keeping `max` bytes at most.
 *
 * @returns The body, or `null` when it is larger than `max`.
 * @throws When the client goes away before the end of the body.
 */
function readBody(req: IncomingMessage, max: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      // Read to the end anyway, so that the answer reaches the client; nothing more is kept.
      if (size <= max) chunks.push(chunk);
    });
    req.on('end', () => {
      resolve(size > max ? null : Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
    // After `end`, this does nothing.
    req.on('close', () => {
      reject(new Error('The client went away.'));
    });
  });
}

/**
 * The body of a room creation: a JSON object whose only allowed key is `options`. The options
 * themselves are the game's to check.
 *
 * @returns The request, or `null` when the body is not such an object.
 */
function parseBody(body: string): { options?: unknown } | null {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  if (keys.some((key) => key !== 'options')) return null;
  return keys.length === 0 ? {} : { options: (value as { options: unknown }).options };
}

/**
 * Makes the HTTP handler that creates a room of `runtime`, to mount where the server chooses
 * (`POST /rooms`, say). Checks, in this order:
 * - a method other than `POST` gets 405;
 * - a foreign `Origin` gets 403, before the body is read or anything is counted;
 * - a body over `maxBodyBytes` gets 413;
 * - a body that is not a JSON object with at most the key `options` gets 400.
 *
 * Then `runtime.createRoom` answers: a room gets 201 `{ roomId, token }`; `rate` and
 * `per_address` get 429, `full` and `stopping` 503, `invalid_options` 400; a failure (the room
 * could not be saved) gets 503 and is logged. Every answer is JSON, `{ error }` for a refusal
 * with a fixed text, and is never cached (`Cache-Control: no-store`).
 *
 * @param runtime - The runtime that creates the rooms.
 * @param options - Optional settings.
 * @throws {RangeError} When `maxBodyBytes` is out of its range.
 * @returns The handler. Its promise settles once the answer is sent, and never rejects; a client
 * that goes away before the end of its body gets no answer.
 */
export function createRoomHandler(
  runtime: Runtime,
  options: CreateRoomHandlerOptions = {},
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const trustProxy = options.trustProxy ?? false;
  const maxBodyBytes = checkInteger(
    'maxBodyBytes',
    options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES,
    1,
  );
  const log = safeLog(options.log ?? defaultLog);

  return async (req, res) => {
    if (req.method !== 'POST') {
      sendError(res, METHOD_NOT_ALLOWED, { Allow: 'POST' });
      return;
    }
    if (foreignOrigin(req, trustProxy)) {
      sendError(res, FOREIGN_ORIGIN);
      return;
    }
    let body: string | null;
    try {
      body = await readBody(req, maxBodyBytes);
    } catch {
      return;
    }
    if (body === null) {
      sendError(res, TOO_LARGE);
      return;
    }
    const request = parseBody(body);
    if (request === null) {
      sendError(res, BAD_REQUEST);
      return;
    }
    let result: CreateRoomResult;
    try {
      result = await runtime.createRoom({ address: clientAddress(req, trustProxy), ...request });
    } catch (error) {
      // The answer first: a `log` that throws must not leave the client waiting.
      sendError(res, FAILED);
      log({ level: 'error', event: 'create_room_failed', error });
      return;
    }
    if ('refused' in result) sendError(res, REFUSALS[result.refused]);
    else sendJson(res, 201, { roomId: result.roomId, token: result.token });
  };
}
