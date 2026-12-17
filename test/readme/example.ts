import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { connect, createRoom } from '@boardwarden/client';
import { defineGame } from '@boardwarden/core';
import { createRuntime, memoryStorage } from '@boardwarden/server';
import { attachWebSocket, createRoomHandler } from '@boardwarden/server/ws';

// 1. The rules, as pure functions: each seat in turn adds 1 or 2 to a total; whoever reaches 10 wins.
interface State {
  readonly total: number;
  readonly active: number;
  readonly winner: number | null;
}
interface Action {
  readonly type: 'add';
  readonly n: 1 | 2;
}

const game = defineGame<State, Action, State>({
  name: 'race-to-ten',
  version: '1.0.0',
  seats: { min: 2, max: 2 },
  setup: () => ({ total: 0, active: 0, winner: null }),
  awaiting: (state) => (state.winner === null ? [{ seat: state.active, kind: 'play' }] : []),
  legalActions: (state, seat) =>
    state.winner === null && seat === state.active
      ? [
          { type: 'add', n: 1 },
          { type: 'add', n: 2 },
        ]
      : [],
  apply: (state, seat, action) => {
    const total = state.total + action.n;
    return { total, active: (seat + 1) % 2, winner: total >= 10 ? seat : null };
  },
  defaultAction: () => ({ type: 'add', n: 1 }),
  viewFor: (state) => state,
  result: (state) =>
    state.winner === null
      ? { status: 'playing' }
      : { status: 'over', ranking: [[state.winner], [1 - state.winner]], reason: 'target' },
});

// 2. A server on a free local port: POST /rooms creates a room, /ws plays it.
const runtime = createRuntime({ game, storage: memoryStorage() });
await runtime.start();
const roomHandler = createRoomHandler(runtime);
const server = createServer((req, res) => {
  if (req.url === '/rooms') void roomHandler(req, res);
  else res.writeHead(404).end();
});
const transport = attachWebSocket(server, runtime);
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const { port } = server.address() as AddressInfo;

// 3. Two players: the host creates the room, a guest joins, each plays its first legal action.
//    The example waits until both have seen the end of the match.
const { roomId, token } = await createRoom(`http://127.0.0.1:${String(port)}`);
const url = `ws://127.0.0.1:${String(port)}/ws`;
const host = await connect<State, Action>({ url, room: roomId, token });
const guest = await connect<State, Action>({ url, room: roomId });
const finished = (player: typeof host) =>
  new Promise((resolve, reject) => {
    player.on('state', ({ legal, result }) => {
      const [action] = legal;
      if (result.status === 'over') resolve(result);
      else if (action !== undefined) player.play(action).catch(reject);
    });
  });
const ended = Promise.all([finished(host), finished(guest)]);
await host.start();
const [result] = await ended;
console.log(result); // { status: 'over', ranking: [ [ 1 ], [ 0 ] ], reason: 'target' }

// 4. Stop everything, in this order.
host.close();
guest.close();
await runtime.close();
await transport.close();
server.close();
