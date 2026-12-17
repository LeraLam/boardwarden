import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lirePages, racineDist } from './lire-dist.js';

const lire = (nom: string): Buffer => readFileSync(join(racineDist, nom));

describe('favicon', () => {
  it('ships an SVG favicon drawn from the redacted die, with no style or script', () => {
    expect(existsSync(join(racineDist, 'favicon.svg'))).toBe(true);
    const svg = lire('favicon.svg').toString('utf8');
    expect(svg).toMatch(/^<svg[^>]+xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(svg).toContain('viewBox="0 0 96 96"');
    // The redaction bar of the hidden face, in the Night brand green.
    expect(svg).toContain('M57.9 56.7 L80.5 44.8 L80.5 55.4 L57.9 67.3 Z');
    expect(svg.toLowerCase()).toContain('#7cff9a');
    expect(svg).not.toMatch(/<style|<script|var\(|href=/);
  });

  it('ships a Day SVG favicon: the Day die on a light tile, with no style or script', () => {
    expect(existsSync(join(racineDist, 'favicon-jour.svg'))).toBe(true);
    const svg = lire('favicon-jour.svg').toString('utf8').toLowerCase();
    expect(svg).toMatch(/^<svg[^>]+xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(svg).toContain('viewbox="0 0 96 96"');
    expect(svg).toContain('m57.9 56.7 l80.5 44.8 l80.5 55.4 l57.9 67.3 z');
    // Day background, Day top face, Day brand green; none of the Night greens.
    for (const couleur of ['#f3f4f2', '#15171a', '#1b7f3f']) expect(svg).toContain(couleur);
    expect(svg).not.toContain('#7cff9a');
    expect(svg).not.toMatch(/<style|<script|var\(|href=/);
  });

  it('ships a 32 px ICO for browsers that ask for /favicon.ico', () => {
    const ico = lire('favicon.ico');
    // ICONDIR: reserved 0, type 1 (icon), at least one image; first entry is 32 x 32.
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBeGreaterThanOrEqual(1);
    expect(ico[6]).toBe(32);
    expect(ico[7]).toBe(32);
  });

  it('ships a 180 px Apple touch icon', () => {
    const png = lire('apple-touch-icon.png');
    expect(png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true);
    expect(png.readUInt32BE(16)).toBe(180);
    expect(png.readUInt32BE(20)).toBe(180);
  });

  it.each(lirePages().map((page) => [page.chemin, page.contenu] as const))(
    '%s links the three icons',
    (_chemin, contenu) => {
      const ico = '<link rel="icon" href="/favicon.ico" sizes="32x32">';
      const nuit =
        '<link rel="icon" href="/favicon.svg" type="image/svg+xml" media="not all and (prefers-color-scheme: light)" data-icone="nuit">';
      const jour =
        '<link rel="icon" href="/favicon-jour.svg" type="image/svg+xml" media="(prefers-color-scheme: light)" data-icone="jour">';
      expect(contenu).toContain(ico);
      expect(contenu).toContain(nuit);
      expect(contenu).toContain(jour);
      // Browsers that take the last matching icon must reach an SVG, not the ICO fallback.
      expect(contenu.indexOf(ico)).toBeLessThan(contenu.indexOf(nuit));
      expect(contenu.indexOf(nuit)).toBeLessThan(contenu.indexOf(jour));
      expect(contenu).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png">');
    },
  );
});
