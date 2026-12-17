import {
  JOURNAL_FORMAT,
  journalHeader,
  play,
  randomAction,
  rebuild,
  seedRng,
  startMatch,
  type JournalEntry,
  type Match,
  type RngState,
} from '@boardwarden/core';
import { assertGame } from '@boardwarden/core/testing';
import { describe, expect, it } from 'vitest';
import { game, type Action, type State } from '../src/game.js';

const SEED = '00112233445566778899aabbccddeeff';
const BOT_SEED = 'ffeeddccbbaa99887766554433221100';

type GooseMatch = Match<State, Action, undefined>;

/** Plays a whole match with the random bot; returns the final match and its journal. */
function playOut(
  seed: string,
  seats: number,
): { match: GooseMatch; entries: JournalEntry<Action>[] } {
  let match: GooseMatch = startMatch(game, { seed, seats, options: undefined });
  let rng: RngState = seedRng(BOT_SEED);
  const entries: JournalEntry<Action>[] = [];
  while (game.result(match.state).status === 'playing') {
    const seat = game.awaiting(match.state)[0]?.seat ?? 0;
    const pick = randomAction(game, match, seat, rng);
    rng = pick.rng;
    match = play(game, match, seat, pick.action);
    entries.push({ t: 'action', seat, action: pick.action, version: match.version });
  }
  return { match, entries };
}

describe('whole matches', () => {
  it('keeps the game contract', () => {
    assertGame(game, { runs: 50 });
  });

  it.each([2, 3, 4])(
    'ends a match of %i seats played by the random bot in under 500 moves',
    (n) => {
      for (let k = 0; k < 20; k++) {
        const seed = (k + 1).toString(16).padStart(32, 'a');
        const { match } = playOut(seed, n);
        expect(match.version).toBeLessThan(500);
        expect(game.result(match.state).status).toBe('over');
      }
    },
  );

  it('plays the same match from the same seed, another match from another seed', () => {
    const a = playOut(SEED, 3);
    const b = playOut(SEED, 3);
    const c = playOut('1'.repeat(32), 3);
    expect(b.entries).toEqual(a.entries);
    expect(b.match.state).toEqual(a.match.state);
    expect(c.match.state).not.toEqual(a.match.state);
  });

  it('rebuilds the same state from its journal', () => {
    const { match, entries } = playOut(SEED, 4);
    const header = journalHeader(game, match.init, '2026-01-01T00:00:00.000Z');
    expect(header.format).toBe(JOURNAL_FORMAT);
    const rebuilt = rebuild(game, header, SEED, entries);
    expect(rebuilt.state).toEqual(match.state);
    expect(rebuilt.version).toBe(match.version);
  });
});
