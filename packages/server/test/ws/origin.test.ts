import { IncomingMessage, type IncomingHttpHeaders } from 'node:http';
import { Socket } from 'node:net';
import { describe, expect, it } from 'vitest';
import { clientAddress, foreignOrigin } from '../../src/ws/index.js';

/** A request with `headers`, received from `remoteAddress`. */
function request(headers: IncomingHttpHeaders, remoteAddress?: string): IncomingMessage {
  const socket = new Socket();
  Object.defineProperty(socket, 'remoteAddress', { value: remoteAddress });
  const req = new IncomingMessage(socket);
  req.headers = headers;
  return req;
}

const HOST = 'game.example:8080';

describe('foreignOrigin', () => {
  it('accepts a request without Origin (not a browser)', () => {
    expect(foreignOrigin(request({ host: HOST }), false)).toBe(false);
  });

  it('accepts the origin of the server itself, whatever the case', () => {
    expect(foreignOrigin(request({ host: HOST, origin: `http://${HOST}` }), false)).toBe(false);
    expect(foreignOrigin(request({ host: HOST, origin: 'HTTP://Game.Example:8080' }), false)).toBe(
      false,
    );
  });

  it('refuses the origin of another host, another port, or the opaque origin', () => {
    expect(foreignOrigin(request({ host: HOST, origin: 'http://elsewhere.example' }), false)).toBe(
      true,
    );
    expect(foreignOrigin(request({ host: HOST, origin: 'http://game.example:9090' }), false)).toBe(
      true,
    );
    expect(foreignOrigin(request({ host: HOST, origin: 'null' }), false)).toBe(true);
  });

  it('refuses an Origin when the request has no Host', () => {
    expect(foreignOrigin(request({ origin: `http://${HOST}` }), false)).toBe(true);
  });

  it('expects http without a trusted proxy, and ignores X-Forwarded-Proto', () => {
    const headers = { host: HOST, 'x-forwarded-proto': 'https' };
    expect(foreignOrigin(request({ ...headers, origin: `https://${HOST}` }), false)).toBe(true);
    expect(foreignOrigin(request({ ...headers, origin: `http://${HOST}` }), false)).toBe(false);
  });

  it('behind a trusted proxy, takes the scheme from the last X-Forwarded-Proto entry', () => {
    const headers = { host: HOST, 'x-forwarded-proto': 'http, https' };
    expect(foreignOrigin(request({ ...headers, origin: `https://${HOST}` }), true)).toBe(false);
    expect(foreignOrigin(request({ ...headers, origin: `http://${HOST}` }), true)).toBe(true);
    const upper = { host: HOST, 'x-forwarded-proto': 'HTTPS' };
    expect(foreignOrigin(request({ ...upper, origin: `https://${HOST}` }), true)).toBe(false);
  });

  it('behind a trusted proxy, falls back to http without a usable X-Forwarded-Proto', () => {
    expect(foreignOrigin(request({ host: HOST, origin: `http://${HOST}` }), true)).toBe(false);
    const odd = { host: HOST, 'x-forwarded-proto': 'ftp', origin: `http://${HOST}` };
    expect(foreignOrigin(request(odd), true)).toBe(false);
    const empty = { host: HOST, 'x-forwarded-proto': ' , ', origin: `http://${HOST}` };
    expect(foreignOrigin(request(empty), true)).toBe(false);
  });
});

describe('clientAddress', () => {
  it('is the address of the socket without a trusted proxy, X-Forwarded-For ignored', () => {
    const req = request({ 'x-forwarded-for': '198.51.100.1' }, '203.0.113.7');
    expect(clientAddress(req, false)).toBe('203.0.113.7');
  });

  it('behind a trusted proxy, is the last X-Forwarded-For entry (the one the proxy added)', () => {
    const req = request({ 'x-forwarded-for': '198.51.100.1, 192.0.2.4 ' }, '203.0.113.7');
    expect(clientAddress(req, true)).toBe('192.0.2.4');
    const repeated = request({ 'x-forwarded-for': ['198.51.100.1', '192.0.2.5'] }, '203.0.113.7');
    expect(clientAddress(repeated, true)).toBe('192.0.2.5');
  });

  it('behind a trusted proxy, falls back to the socket without X-Forwarded-For', () => {
    expect(clientAddress(request({}, '203.0.113.7'), true)).toBe('203.0.113.7');
    expect(clientAddress(request({ 'x-forwarded-for': ' , ' }, '203.0.113.7'), true)).toBe(
      '203.0.113.7',
    );
  });

  it('is "unknown" when the socket has no address', () => {
    expect(clientAddress(request({}), false)).toBe('unknown');
  });
});
