import { INVALID_MOVE } from 'boardgame.io/core';

// The same game in boardgame.io 0.50: two players add 1 or 2; whoever reaches 10 wins.
export const game = {
  name: 'race-to-ten',
  minPlayers: 2,
  maxPlayers: 2,
  setup: () => ({ total: 0, winner: null }),
  turn: { minMoves: 1, maxMoves: 1 },
  moves: {
    add: ({ G, playerID }, n) => {
      if (n !== 1 && n !== 2) return INVALID_MOVE;
      G.total += n;
      if (G.total >= 10) G.winner = playerID;
    },
  },
  endIf: ({ G }) => (G.winner === null ? undefined : { winner: G.winner }),
  ai: {
    enumerate: () => [
      { move: 'add', args: [1] },
      { move: 'add', args: [2] },
    ],
  },
};
