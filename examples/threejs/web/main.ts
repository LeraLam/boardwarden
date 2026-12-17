import {
  connect,
  createRoom,
  localStorageTokenStore,
  type Client,
  type ClientState,
} from '@boardwarden/client';
import { createGridBoard, pointerToNdc } from '@boardwarden/three';
import * as THREE from 'three';
import type { Action, State } from '../src/game.js';

const tokenStore = localStorageTokenStore();

function element(id: string): HTMLElement {
  const found = document.getElementById(id);
  if (found === null) throw new Error(`Missing #${id}`);
  return found;
}
const createButton = element('create') as HTMLButtonElement;
const share = element('share');
const link = element('link') as HTMLInputElement;
const statusLine = element('status');
const canvas = element('board') as HTMLCanvasElement;

const COLORS = [0x4c9be8, 0xe8a24c] as const;

// --- three.js: a flat board seen from above; the board and the picking come from @boardwarden/three. ---
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x262a35);
const camera = new THREE.OrthographicCamera(-1.5, 1.5, 1.5, -1.5, 0.1, 10);
camera.position.set(0, 0, 5);
const board = createGridBoard({ columns: 3, rows: 3 });
scene.add(board.group);

function pieceFor(seat: number): THREE.Object3D {
  const material = new THREE.MeshBasicMaterial({ color: COLORS[seat] ?? 0xffffff });
  if (seat === 1) return new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.07, 12, 40), material);
  const cross = new THREE.Group();
  for (const angle of [Math.PI / 4, -Math.PI / 4]) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.14, 0.14), material);
    bar.rotation.z = angle;
    cross.add(bar);
  }
  return cross;
}

function draw(state: ClientState<State, Action>): void {
  board.setPieces(
    state.view.board.flatMap((owner, cell) =>
      owner === null ? [] : [{ cell, object: pieceFor(owner) }],
    ),
  );
  // Only the cells of `state.legal` are shown as playable, and only they react to a click.
  board.setPlayable(state.legal.map((action) => action.cell));
  renderer.render(scene, camera);
}

// --- The room and the match. ---
let client: Client<State, Action> | null = null;
let started = false;

function say(text: string): void {
  statusLine.textContent = text;
}

function describe(state: ClientState<State, Action>, seat: number | 'spectator'): string {
  if (state.result.status === 'over') {
    const [first] = state.result.ranking;
    if (first?.length === 1) {
      return first[0] === seat ? 'You win.' : 'You lose.';
    }
    return 'Draw.';
  }
  return state.legal.length > 0 ? 'Your turn.' : "Opponent's turn.";
}

async function join(room: string): Promise<void> {
  createButton.hidden = true;
  say('Connecting…');
  try {
    const wsUrl = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
    const joined = await connect<State, Action>({ url: wsUrl, room, tokenStore });
    client = joined;
    canvas.hidden = false;
    link.value = `${location.origin}${location.pathname}?room=${encodeURIComponent(room)}`;
    joined.on('room', ({ room: view }) => {
      share.hidden = view.phase !== 'lobby' || joined.seat !== view.host;
      if (view.phase === 'lobby') {
        say(
          joined.seat === view.host
            ? 'Waiting for the second player…'
            : 'Waiting for the host to start…',
        );
        // The host starts the match as soon as both seats are taken.
        const ready = view.seats.length >= view.minSeats && view.seats.every((s) => s.connected);
        if (ready && joined.seat === view.host && !started) {
          started = true;
          joined.start().catch((error: unknown) => {
            started = false;
            say(`Could not start: ${String(error)}`);
          });
        }
      }
    });
    joined.on('state', (message) => {
      share.hidden = true;
      draw(message);
      say(describe(message, joined.seat));
    });
    joined.on('reconnecting', () => {
      say('Connection lost, reconnecting…');
    });
    joined.on('close', ({ reason }) => {
      say(`Disconnected (${reason}).`);
    });
  } catch (error) {
    createButton.hidden = false;
    say(error instanceof Error ? error.message : 'Could not join the room.');
  }
}

canvas.addEventListener('pointerdown', (event) => {
  const state = client?.state;
  if (client === null || state === null || state === undefined) return;
  const cell = board.pick(pointerToNdc(event, canvas.getBoundingClientRect()), camera);
  if (cell === null) return;
  const action = state.legal.find((candidate) => candidate.cell === cell);
  if (action === undefined) return;
  client.play(action).catch((error: unknown) => {
    say(error instanceof Error ? error.message : 'Move refused.');
  });
});

createButton.addEventListener('click', () => {
  createButton.disabled = true;
  createRoom(location.origin)
    .then(async ({ roomId, token }) => {
      tokenStore.set(roomId, token);
      history.replaceState(null, '', `?room=${encodeURIComponent(roomId)}`);
      await join(roomId);
    })
    .catch((error: unknown) => {
      createButton.disabled = false;
      say(error instanceof Error ? error.message : 'Could not create the room.');
    });
});

renderer.setSize(480, 480, false);
renderer.render(scene, camera);
const existing = new URLSearchParams(location.search).get('room');
if (existing !== null) void join(existing);
