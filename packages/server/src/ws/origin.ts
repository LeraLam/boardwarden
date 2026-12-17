import type { IncomingMessage } from 'node:http';

/** The last entry of a list header: the one the trusted proxy added. */
function lastEntry(header: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(header) ? header.join(',') : header;
  return raw
    ?.split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .at(-1);
}

/**
 * Tells whether a request carries an `Origin` that is not the server's own, `<scheme>://<Host>`.
 * A request that changes something (a room created, a WebSocket opened) is refused then: a
 * browser always sends `Origin` with them, so a page of another site cannot act for its visitor.
 * A request without `Origin` does not come from a browser page and is accepted.
 *
 * The server speaks HTTP; behind a trusted proxy, the scheme the browser sees is the last entry
 * of `X-Forwarded-Proto`.
 *
 * @param req - The request.
 * @param trustProxy - Whether a proxy that sets `X-Forwarded-Proto` stands in front.
 * @returns `true` when the origin is foreign.
 */
export function foreignOrigin(req: IncomingMessage, trustProxy: boolean): boolean {
  const { origin, host } = req.headers;
  if (origin === undefined) return false;
  if (host === undefined) return true;
  const forwarded = trustProxy ? lastEntry(req.headers['x-forwarded-proto'])?.toLowerCase() : '';
  const scheme = forwarded === 'https' ? 'https' : 'http';
  return origin.toLowerCase() !== `${scheme}://${host.toLowerCase()}`;
}

/**
 * The address of the client: behind a trusted proxy, the last entry of `X-Forwarded-For` (the
 * one the proxy added); else, or without that header, the address of the socket.
 *
 * @param req - The request.
 * @param trustProxy - Whether a proxy that sets `X-Forwarded-For` stands in front.
 * @returns The address, or `'unknown'` when the socket has none.
 */
export function clientAddress(req: IncomingMessage, trustProxy: boolean): string {
  const forwarded = trustProxy ? lastEntry(req.headers['x-forwarded-for']) : undefined;
  return forwarded ?? req.socket.remoteAddress ?? 'unknown';
}
