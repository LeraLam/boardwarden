// The `game` that README blocks import from './game.js' ("your game definition"): the `counter`
// test game of the core, for 2 or 3 seats, whose actions are `{ type: 'add', n: 1 | 2 }` and
// `{ type: 'pass' }`. A block that reads the game's state or builds its actions is typed against it.
export { counter as game } from '../../packages/core/test/fixtures/counter.js';
