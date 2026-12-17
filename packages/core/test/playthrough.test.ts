import { describe, expect, it } from 'vitest';
import { defineGame } from '../src/contract.js';
import { BoardwardenError } from '../src/errors.js';
import { startMatch } from '../src/match.js';
import { RNG_VERSION, nextInt } from '../src/rng.js';
import {
  PLAYTHROUGH_FORMAT,
  assertPlaythrough,
  checkPlaythrough,
  recordPlaythrough,
} from '../src/testing/index.js';
import type { Playthrough } from '../src/testing/index.js';
import { counter } from './fixtures/counter.js';
import { race } from './fixtures/race.js';
import type { RaceAction, RaceOptions, RaceView } from './fixtures/race.js';

const SEED = '0123456789abcdef0123456789abcdef';
type RacePlaythrough = Playthrough<RaceAction, RaceView, RaceOptions>;

/** Race, where every view, every awaiting entry and every result holds a key set to `undefined`. */
const vague = defineGame({
  ...race,
  viewFor: (state, viewer) => ({ ...race.viewFor(state, viewer), note: undefined }),
  awaiting: (state) => race.awaiting(state).map((entry) => ({ ...entry, note: undefined })),
  result: (state) => ({ ...race.result(state), note: undefined }),
});

function recorded(seats = 3): RacePlaythrough {
  return recordPlaythrough(race, { seed: SEED, seats });
}

function failure(run: () => unknown): BoardwardenError {
  try {
    run();
  } catch (error) {
    if (error instanceof BoardwardenError) return error;
    throw error;
  }
  return expect.unreachable('expected a BoardwardenError');
}

describe('recordPlaythrough', () => {
  it('records every step of a bot game of race, from the start to the end', () => {
    const p = recorded();
    expect(PLAYTHROUGH_FORMAT).toBe(1);
    expect(p).toMatchObject({
      format: PLAYTHROUGH_FORMAT,
      game: 'race',
      gameVersion: '1.0.0',
      rngVersion: RNG_VERSION,
      seed: SEED,
      seats: 3,
      options: { target: 12 },
    });
    const [first, ...rest] = p.steps;
    expect(first).not.toHaveProperty('entry');
    expect(Object.keys(first?.views ?? {}).sort()).toEqual(['0', '1', '2', 'spectator']);
    expect(first?.views.spectator?.hand).toBeNull();
    expect(first?.awaiting).toEqual([{ seat: 0, kind: 'play' }]);
    expect(first?.result).toEqual({ status: 'playing' });
    expect(rest.length).toBeGreaterThan(0);
    expect(rest.every((step) => step.entry !== undefined && !('undo' in step.entry))).toBe(true);
    expect(p.steps.at(-1)?.result.status).toBe('over');
  });

  it('records the same playthrough for the same seeds, and another one for another bot seed', () => {
    expect(recorded()).toEqual(recorded());
    const other = recordPlaythrough(race, { seed: SEED, seats: 3, botSeed: 'f'.repeat(32) });
    expect(other.steps).not.toEqual(recorded().steps);
  });

  it('stops the bot after maxSteps steps', () => {
    const p = recordPlaythrough(race, { seed: SEED, seats: 2, maxSteps: 5 });
    expect(p.steps).toHaveLength(6);
    expect(p.steps.at(-1)?.result.status).toBe('playing');
    expect(checkPlaythrough(race, p)).toEqual({ ok: true });
  });

  it.each([-1, 2.5])('refuses maxSteps %s with invalid_options', (maxSteps) => {
    const error = failure(() => recordPlaythrough(race, { seed: SEED, seats: 2, maxSteps }));
    expect(error.code).toBe('invalid_options');
    expect(error.message).toContain('maxSteps');
  });

  it('stops when a running game awaits nobody', () => {
    const stuck = defineGame({ ...counter, awaiting: () => [] });
    const p = recordPlaythrough(stuck, { seed: SEED, seats: 2 });
    expect(p.steps).toHaveLength(1);
    expect(p.steps[0]?.result.status).toBe('playing');
  });

  it('records the given options, and no options for a game without parseOptions', () => {
    const p = recordPlaythrough(race, { seed: SEED, seats: 2, options: { target: 5 } });
    expect(p.options).toEqual({ target: 5 });
    expect(checkPlaythrough(race, p)).toEqual({ ok: true });
    const c = recordPlaythrough(counter, { seed: SEED, seats: 2 });
    expect(c).not.toHaveProperty('options');
    const read = JSON.parse(JSON.stringify(c)) as typeof c;
    expect(read).toStrictEqual(c);
    expect(checkPlaythrough(counter, read)).toEqual({ ok: true });
  });

  it('records views, awaiting and result in their JSON form, without the keys holding undefined', () => {
    const p = recordPlaythrough(vague, { seed: SEED, seats: 2 });
    const [first] = p.steps;
    expect(first?.views['0']).not.toHaveProperty('note');
    expect(first?.awaiting[0]).not.toHaveProperty('note');
    expect(first?.result).not.toHaveProperty('note');
  });
});

describe('checkPlaythrough', () => {
  it('finds a recorded race playthrough identical on replay', () => {
    expect(checkPlaythrough(race, recorded())).toEqual({ ok: true });
  });

  it('checks a playthrough read back from JSON', () => {
    const p = recorded();
    const read = JSON.parse(JSON.stringify(p)) as RacePlaythrough;
    expect(read).toStrictEqual(p);
    expect(checkPlaythrough(race, read)).toEqual({ ok: true });
  });

  it('checks a playthrough read back from JSON when a view, awaiting or result holds undefined', () => {
    const p = recordPlaythrough(vague, { seed: SEED, seats: 2 });
    expect(checkPlaythrough(vague, p)).toEqual({ ok: true });
    const read = JSON.parse(JSON.stringify(p)) as typeof p;
    expect(checkPlaythrough(vague, read)).toEqual({ ok: true });
    expect(read).toStrictEqual(p);
  });

  it('fails at the first step where seat 1 sees an extra detail, naming seat 1 and the path', () => {
    const p = recorded();
    const leaky = defineGame({
      ...race,
      viewFor: (state, viewer) => {
        const view = race.viewFor(state, viewer);
        return viewer === 1 && (state.scores[1] ?? 0) > 0 ? { ...view, bonus: true } : view;
      },
    });
    const first = p.steps.findIndex((step) => (step.views['1']?.scores[1] ?? 0) > 0);
    expect(first).toBeGreaterThan(0);
    const report = checkPlaythrough(leaky, p);
    expect(report).toMatchObject({ ok: false, step: first, what: 'view', viewer: 1 });
    if (report.ok) return;
    expect(report.message).toContain('Seat 1');
    expect(report.message).toContain('view.bonus');
    expect(report.hint).toContain('viewFor');
  });

  it('fails on a change of awaiting, at the start', () => {
    const renamed = defineGame({
      ...race,
      awaiting: (state) => race.awaiting(state).map((e) => ({ ...e, kind: 'turn' })),
    });
    const report = checkPlaythrough(renamed, recorded());
    expect(report).toMatchObject({ ok: false, step: 0, what: 'awaiting' });
    if (report.ok) return;
    expect(report).not.toHaveProperty('viewer');
    expect(report.message).toContain('awaiting[0].kind');
    expect(report.hint).toContain('awaiting');
  });

  it('fails on a change of result, at the last step', () => {
    const p = recorded();
    const renamed = defineGame({
      ...race,
      result: (state) => {
        const outcome = race.result(state);
        return outcome.status === 'over' ? { ...outcome, reason: 'renamed' } : outcome;
      },
    });
    const report = checkPlaythrough(renamed, p);
    expect(report).toMatchObject({ ok: false, step: p.steps.length - 1, what: 'result' });
    if (report.ok) return;
    expect(report.message).toContain('result.reason');
    expect(report.hint).toContain('result');
  });

  it('replays a trail with an undo', () => {
    const start = startMatch(race, { seed: SEED, seats: 2, options: { target: 12 } });
    const card = race
      .legalActions(start.state, 0)
      .find((a) => a.type === 'play' && a.card !== 10 && a.card < 12);
    if (card === undefined) return expect.unreachable('seat 0 has no undoable card');
    const p = recordPlaythrough(race, {
      seed: SEED,
      seats: 2,
      trail: [
        { seat: 0, action: card },
        { seat: 0, undo: true },
        { seat: 0, action: { type: 'end' } },
      ],
    });
    expect(p.steps).toHaveLength(4);
    expect(p.steps[2]?.entry).toEqual({ seat: 0, undo: true });
    expect(p.steps[2]?.views).toEqual(p.steps[0]?.views);
    expect(checkPlaythrough(race, p)).toEqual({ ok: true });
  });

  it('replays a playthrough recorded with another game version when the behaviour is the same', () => {
    const p = recorded();
    const bumped = defineGame({ ...race, version: '2.0.0' });
    expect(checkPlaythrough(bumped, p)).toEqual({ ok: true });
  });

  it('refuses a playthrough of another game with journal_mismatch, naming playthrough.game', () => {
    const error = failure(() => checkPlaythrough(race, { ...recorded(), game: 'other' }));
    expect(error.code).toBe('journal_mismatch');
    expect(error.hint).toContain('playthrough.game');
  });

  it('refuses another RNG version with journal_mismatch, naming playthrough.rngVersion', () => {
    const p = { ...recorded(), rngVersion: RNG_VERSION + 1 };
    const error = failure(() => checkPlaythrough(race, p));
    expect(error.code).toBe('journal_mismatch');
    expect(error.hint).toContain('playthrough.rngVersion');
  });

  it('refuses an unknown format with journal_mismatch, naming playthrough.format', () => {
    const p = { ...recorded(), format: 2 } as unknown as RacePlaythrough;
    const error = failure(() => checkPlaythrough(race, p));
    expect(error.code).toBe('journal_mismatch');
    expect(error.hint).toContain('playthrough.format');
  });

  it.each([
    ['checkPlaythrough', checkPlaythrough],
    ['assertPlaythrough', assertPlaythrough],
  ] as const)(
    'refuses a malformed playthrough in %s with journal_mismatch: no steps, or a step without entry',
    (_name, check) => {
      const p = recorded();
      const empty = failure(() => check(race, { ...p, steps: [] }));
      expect(empty.code).toBe('journal_mismatch');
      expect(empty.hint).toContain('playthrough.steps');
      const [first, second] = p.steps;
      if (first === undefined || second === undefined) return expect.unreachable('too short');
      const missing = failure(() => check(race, { ...p, steps: [first, first] }));
      expect(missing.code).toBe('journal_mismatch');
      expect(missing.hint).toContain('step 1');
      expect(missing.message).toContain('no entry');
    },
  );

  it('reports an action that the current game refuses as an entry difference', () => {
    const p = recorded();
    const noDraw = defineGame({
      ...race,
      legalActions: (state, seat) =>
        race.legalActions(state, seat).filter((a) => a.type !== 'draw'),
    });
    const firstDraw = p.steps.findIndex(
      (step) =>
        step.entry !== undefined && 'action' in step.entry && step.entry.action.type === 'draw',
    );
    expect(firstDraw).toBeGreaterThan(0);
    const report = checkPlaythrough(noDraw, p);
    expect(report).toMatchObject({ ok: false, step: firstDraw, what: 'entry' });
    if (report.ok) return;
    expect(report).not.toHaveProperty('viewer');
    expect(report.message).toContain(`step ${String(firstDraw)}`);
    expect(report.message).toContain('{"type":"draw"}');
    expect(report.message).toContain('illegal_action');
    expect(report.hint).toContain('legalActions');
  });

  it('reports a recorded undo that the referee refuses as an entry difference', () => {
    const p = recordPlaythrough(race, {
      seed: SEED,
      seats: 2,
      trail: [{ seat: 0, action: { type: 'end' } }],
    });
    const [, ended] = p.steps;
    if (ended === undefined) return expect.unreachable('too short');
    const forged = {
      ...p,
      steps: [...p.steps, { ...ended, entry: { seat: 0, undo: true } as const }],
    };
    const report = checkPlaythrough(race, forged);
    expect(report).toMatchObject({ ok: false, step: 2, what: 'entry' });
    if (report.ok) return;
    expect(report.message).toContain('nothing_to_undo');
    expect(report.message).toContain('undid');
  });

  it('lets an exception thrown by game code through', () => {
    const broken = defineGame({
      ...race,
      apply: () => {
        throw new Error('apply is broken');
      },
    });
    expect(() => checkPlaythrough(broken, recorded())).toThrow('apply is broken');
  });

  it('lets a BoardwardenError thrown by game code through when it is not a refusal of the referee', () => {
    const badBound = defineGame({
      ...race,
      apply: (state) => {
        nextInt(state.rng, 0);
        return state;
      },
    });
    const error = failure(() => checkPlaythrough(badBound, recorded()));
    expect(error.code).toBe('invalid_bound');
  });
});

describe('assertPlaythrough', () => {
  it('does nothing for a playthrough that replays identically', () => {
    expect(() => {
      assertPlaythrough(race, recorded());
    }).not.toThrow();
  });

  it('throws check_failed with the message of checkPlaythrough', () => {
    const renamed = defineGame({
      ...race,
      awaiting: (state) => race.awaiting(state).map((e) => ({ ...e, kind: 'turn' })),
    });
    const report = checkPlaythrough(renamed, recorded());
    if (report.ok) return expect.unreachable('the check should fail');
    const error = failure(() => {
      assertPlaythrough(renamed, recorded());
    });
    expect(error.code).toBe('check_failed');
    expect(error.message).toContain(report.message);
    expect(error.hint).toBe(report.hint);
  });

  it('throws check_failed when the current game refuses a recorded action', () => {
    const noDraw = defineGame({
      ...race,
      legalActions: (state, seat) =>
        race.legalActions(state, seat).filter((a) => a.type !== 'draw'),
    });
    const error = failure(() => {
      assertPlaythrough(noDraw, recorded());
    });
    expect(error.code).toBe('check_failed');
    expect(error.message).toContain('illegal_action');
  });
});
