/**
 * @packageDocumentation
 * `@boardwarden/server/ws`: serves a runtime over WebSocket with `ws`, and creates its rooms over
 * HTTP. The only part of the package that loads `ws`, so that a runtime served over another
 * transport never loads it.
 */

export { attachWebSocket } from './attach.js';
export type { AttachWebSocketOptions } from './attach.js';
export { createRoomHandler } from './create-room-handler.js';
export type { CreateRoomHandlerOptions } from './create-room-handler.js';
export { clientAddress, foreignOrigin } from './origin.js';
