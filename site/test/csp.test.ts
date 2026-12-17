import { describe, expect, it } from 'vitest';
import { violationsDeBalises, violationsDeCss, violationsDeTexte } from './analyse-html.js';
import { lireDist } from './lire-dist.js';

const fichiers = lireDist();

/** Files read as markup: pages, and the XML formats (SVG, sitemap). */
const balisage = fichiers.filter((fichier) => /\.(html|svg|xml)$/.test(fichier.chemin));
/** Data files, where an address is only text. */
const donnees = (chemin: string): boolean => /\.(json|webmanifest|txt)$/.test(chemin);

describe('built site against a strict content security policy', () => {
  it('has pages to check', () => {
    expect(balisage.filter((fichier) => fichier.chemin.endsWith('.html')).length).toBeGreaterThan(
      0,
    );
  });

  it.each(balisage.map((fichier) => [fichier.chemin, fichier.contenu] as const))(
    '%s has no inline script, inline style, inline handler, javascript: or foreign address in its tags',
    (_chemin, contenu) => {
      expect(violationsDeBalises(contenu)).toEqual([]);
    },
  );

  it.each(
    fichiers
      .filter((fichier) => fichier.chemin.endsWith('.css'))
      .map((fichier) => [fichier.chemin, fichier.contenu] as const),
  )('%s loads nothing but local files', (_chemin, contenu) => {
    expect(violationsDeCss(contenu)).toEqual([]);
  });

  it.each(fichiers.map((fichier) => [fichier.chemin, fichier.contenu] as const))(
    '%s points to no foreign origin',
    (chemin, contenu) => {
      expect(violationsDeTexte(contenu, donnees(chemin))).toEqual([]);
    },
  );
});
