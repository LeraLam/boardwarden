import { describe, expect, it } from 'vitest';
import { canonical } from '../src/canonical.js';
import { randomAction } from '../src/bot.js';
import { BoardwardenError } from '../src/errors.js';
import { play, startMatch } from '../src/match.js';
import type { Match } from '../src/match.js';
import { seedRng } from '../src/rng.js';
import { race } from './fixtures/race.js';
import type { RaceAction, RaceOptions, RaceState } from './fixtures/race.js';

const SEED = '0123456789abcdef0123456789abcdef';
type M = Match<RaceState, RaceAction, RaceOptions>;

function fresh(seats = 2): M {
  return startMatch(race, { seed: SEED, seats, options: { target: 12 } });
}

function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof BoardwardenError ? error.code : 'other';
  }
  return undefined;
}

function errorOf(run: () => unknown): BoardwardenError {
  try {
    run();
  } catch (error) {
    if (error instanceof BoardwardenError) return error;
    throw error;
  }
  return expect.unreachable('expected a BoardwardenError');
}

describe('randomAction', () => {
  it('returns the same action and generator for the same generator', () => {
    const rng = seedRng('f'.repeat(32));
    expect(randomAction(race, fresh(), 0, rng)).toEqual(randomAction(race, fresh(), 0, rng));
  });

  it('returns a legal action that play accepts', () => {
    const match = fresh();
    let rng = seedRng(SEED);
    for (let i = 0; i < 20; i++) {
      const picked = randomAction(race, match, 0, rng);
      rng = picked.rng;
      const legal = race.legalActions(match.state, 0).map((a) => canonical(a));
      expect(legal).toContain(canonical(picked.action));
      expect(() => play(race, match, 0, picked.action)).not.toThrow();
    }
  });

  it('can pick every legal action over many draws', () => {
    const match = fresh();
    const seen = new Set<string>();
    let rng = seedRng(SEED);
    for (let i = 0; i < 200; i++) {
      const picked = randomAction(race, match, 0, rng);
      rng = picked.rng;
      seen.add(canonical(picked.action));
    }
    expect(seen.size).toBe(race.legalActions(match.state, 0).length);
  });

  it('returns the next generator state and leaves the received one untouched', () => {
    const rng = seedRng(SEED);
    const before = canonical(rng);
    const picked = randomAction(race, fresh(), 0, rng);
    expect(canonical(rng)).toBe(before);
    expect(canonical(picked.rng)).not.toBe(before);
  });

  it('refuses a seat that is not awaited, or not a seat of the match', () => {
    const rng = seedRng(SEED);
    for (const seat of [1, 2, -1, 0.5, Number.NaN]) {
      expect(codeOf(() => randomAction(race, fresh(), seat, rng))).toBe('not_awaited');
    }
  });

  it('refuses a finished game with game_over, like play', () => {
    let match = fresh();
    let rng = seedRng(SEED);
    while (race.result(match.state).status !== 'over') {
      const seat = race.awaiting(match.state)[0]?.seat ?? 0;
      const picked = randomAction(race, match, seat, rng);
      rng = picked.rng;
      match = play(race, match, seat, picked.action);
    }
    expect(codeOf(() => randomAction(race, match, 0, rng))).toBe('game_over');
  });

  it('refuses an awaited seat with no legal action with not_awaited, blaming legalActions', () => {
    const silent = { ...race, legalActions: () => [] };
    const error = errorOf(() => randomAction(silent, fresh(), 0, seedRng(SEED)));
    expect(error.code).toBe('not_awaited');
    expect(error.message).toContain('is awaited');
    expect(error.message).toContain('legalActions');
    expect(error.hint).toContain('legalActions');
    expect(error.hint).toContain('awaiting');
  });

  it('tells a seat that is not awaited apart from an awaited seat with no legal action', () => {
    const error = errorOf(() => randomAction(race, fresh(), 1, seedRng(SEED)));
    expect(error.code).toBe('not_awaited');
    expect(error.message).toContain('is not awaited');
    expect(error.message).not.toContain('legalActions');
  });

  it('picks a legal action whose value is undefined', () => {
    const odd = { ...race, legalActions: (): RaceAction[] => [undefined as unknown as RaceAction] };
    expect(randomAction(odd, fresh(), 0, seedRng(SEED)).action).toBeUndefined();
  });

  it('finishes a race played only by randomAction', () => {
    for (const seats of [2, 3, 4]) {
      let match = fresh(seats);
      let rng = seedRng(SEED);
      let steps = 0;
      while (race.result(match.state).status !== 'over') {
        const seat = race.awaiting(match.state)[0]?.seat ?? 0;
        const picked = randomAction(race, match, seat, rng);
        rng = picked.rng;
        match = play(race, match, seat, picked.action);
        steps += 1;
        expect(steps).toBeLessThan(10_000);
      }
      expect(race.result(match.state).status).toBe('over');
    }
  });
});
