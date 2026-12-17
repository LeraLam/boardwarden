import { assertGame } from '@boardwarden/core/testing';
import { assertNoMessageLeaks } from '@boardwarden/server/testing';
import { describe, expect, it } from 'vitest';
import { game, type State } from '../src/game.js';

const SEED = '00112233445566778899aabbccddeeff';

describe('tic-tac-toe', () => {
  it('keeps the game contract', () => {
    assertGame(game);
  });

  it('leaks nothing in any message of a match', async () => {
    await assertNoMessageLeaks(game, { seats: 2, seed: SEED });
  });

  it('only offers the empty cells, to the seat whose turn it is', () => {
    const state: State = {
      board: [0, 1, null, null, null, null, null, null, null],
      active: 0,
      winner: null,
    };
    expect(game.legalActions(state, 0).map((a) => a.cell)).toEqual([2, 3, 4, 5, 6, 7, 8]);
    expect(game.legalActions(state, 1)).toEqual([]);
  });

  it('ranks the seat that completes a line first', () => {
    const state: State = {
      board: [0, 0, 0, 1, 1, null, null, null, null],
      active: 1,
      winner: 0,
    };
    expect(game.result(state)).toEqual({ status: 'over', ranking: [[0], [1]], reason: 'line' });
  });

  it('ends a full board without a line as a draw', () => {
    const state: State = {
      board: [0, 1, 0, 0, 1, 1, 1, 0, 0],
      active: 1,
      winner: null,
    };
    expect(game.result(state)).toEqual({ status: 'over', ranking: [[0, 1]], reason: 'draw' });
    expect(game.awaiting(state)).toEqual([]);
  });
});
