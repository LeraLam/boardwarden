import { createServer } from 'node:http';
import { createRuntime } from '@boardwarden/server';
import { attachWebSocket, createRoomHandler } from '@boardwarden/server/ws';
import { jsonlStorage } from '@boardwarden/store-jsonl';
import { game } from './game.js';

// Rooms and match journals are kept as files under DATA_DIR.
const storage = jsonlStorage({ dir: process.env.DATA_DIR ?? 'data' });
const runtime = createRuntime({ game, storage });
// Takes back the rooms and the unfinished matches of the previous run.
await runtime.start();

const createRoom = createRoomHandler(runtime);
export const server = createServer((req, res) => {
  if (req.url === '/rooms') void createRoom(req, res);
  else res.writeHead(404).end();
});
const transport = attachWebSocket(server, runtime);
// Loopback by default: set HOST to the interface the reverse proxy reaches (0.0.0.0 in a container).
server.listen(Number(process.env.PORT ?? 8080), process.env.HOST ?? '127.0.0.1');

// A redeploy sends SIGTERM: the moves being written are written, then every connection is
// closed with 1001, and the clients reconnect to the next version of the server.
process.once('SIGTERM', () => {
  void runtime
    .close()
    .then(() => transport.close())
    .then(() => {
      server.close();
    });
});
