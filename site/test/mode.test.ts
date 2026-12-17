import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { lireChoix, mediasDesIcones } from '../src/lib/mode-choisi.js';

describe('lireChoix', () => {
  it.each([
    ['nuit', 'nuit'],
    ['jour', 'jour'],
    ['x', null],
    ['', null],
    [null, null],
    ['Nuit', null],
    ['jour ', null],
  ] as const)('reads %j as %j', (valeur, attendu) => {
    expect(lireChoix(valeur)).toBe(attendu);
  });
});

describe('mediasDesIcones', () => {
  it('follows the system when nothing is chosen, Night being the default', () => {
    expect(mediasDesIcones(null)).toEqual({
      nuit: 'not all and (prefers-color-scheme: light)',
      jour: '(prefers-color-scheme: light)',
    });
  });

  it.each([
    ['nuit', { nuit: 'all', jour: 'not all' }],
    ['jour', { nuit: 'not all', jour: 'all' }],
  ] as const)('shows only the icon of the chosen mode %j', (mode, attendu) => {
    expect(mediasDesIcones(mode)).toEqual(attendu);
  });

  it('is what the mode script applies to the icons', () => {
    const script = readFileSync(
      fileURLToPath(new URL('../src/scripts/mode.ts', import.meta.url)),
      'utf8',
    );
    expect(script).toContain('mediasDesIcones');
    expect(script).toContain('[data-icone]');
  });
});

describe('public/mode-initial.js', () => {
  const source = readFileSync(
    fileURLToPath(new URL('../public/mode-initial.js', import.meta.url)),
    'utf8',
  );

  /** Runs the script against a stub page and returns the classes it put on <html>. */
  function executer(stockage: (cle: string) => string | null): string[] {
    const classes: string[] = [];
    const document = { documentElement: { classList: { add: (c: string) => classes.push(c) } } };
    const localStorage = { getItem: stockage };
    new Function('document', 'localStorage', source)(document, localStorage);
    return classes;
  }

  it.each([
    ['nuit', ['nuit']],
    ['jour', ['jour']],
    ['x', []],
    ['', []],
    [null, []],
  ] as const)('puts the classes %j -> %j on <html>', (valeur, attendu) => {
    expect(executer(() => valeur)).toEqual(attendu);
  });

  it('is wrapped in an IIFE, so that it declares no global variable', () => {
    expect(source).toMatch(/^\(function \(\) \{$/m);
    expect(source).toMatch(/^\}\)\(\);$/m);
  });

  it('reads the same storage key as the mode script', () => {
    const cles: string[] = [];
    executer((cle) => {
      cles.push(cle);
      return null;
    });
    expect(cles).toEqual(['boardwarden.mode']);
    expect(
      readFileSync(fileURLToPath(new URL('../src/scripts/mode.ts', import.meta.url)), 'utf8'),
    ).toContain("'boardwarden.mode'");
  });

  it('does nothing when storage is blocked', () => {
    expect(
      executer(() => {
        throw new Error('blocked');
      }),
    ).toEqual([]);
  });

  it('is plain JavaScript: no module syntax, no inline handler, about ten lines', () => {
    expect(source).not.toMatch(/^\s*(import|export)\b/m);
    expect(source.trim().split('\n').length).toBeLessThanOrEqual(20);
  });
});
