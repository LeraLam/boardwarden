import { describe, expect, it } from 'vitest';
import { regles } from './css.js';
import { lireDist, lirePages } from './lire-dist.js';

describe.each(lirePages().map((page) => [page.chemin, page.contenu] as const))(
  '%s',
  (_chemin, html) => {
    it('starts with a "Skip to content" link that points to the main element', () => {
      expect(html).toMatch(
        /<body[^>]*>\s*<a [^>]*class="lien-evitement"[^>]*href="#contenu"[^>]*>Skip to content<\/a>/,
      );
      expect(html).toMatch(/<main[^>]*\sid="contenu"/);
    });
  },
);

describe('reduced motion', () => {
  const css = lireDist()
    .filter((fichier) => fichier.chemin.endsWith('.css'))
    .map((fichier) => fichier.contenu)
    .join('\n');
  const toutes = regles(css);

  it('has a global rule that shortens every animation and transition', () => {
    const globale = toutes.find(
      (regle) =>
        regle.contextes.includes('@media (prefers-reduced-motion:reduce)') &&
        regle.selecteur.includes('*') &&
        !regle.selecteur.includes('.'),
    );
    expect(globale, 'global reduced-motion rule').toBeDefined();
    expect(globale?.corps).toMatch(/animation-duration:\s*0?\.01ms!important/);
    expect(globale?.corps).toMatch(/animation-iteration-count:\s*1!important/);
    expect(globale?.corps).toMatch(/transition-duration:\s*0?\.01ms!important/);
    expect(globale?.corps).toMatch(/scroll-behavior:\s*auto!important/);
  });

  it('uses !important nowhere else', () => {
    const autres = toutes.filter(
      (regle) =>
        regle.corps.includes('!important') &&
        !regle.contextes.includes('@media (prefers-reduced-motion:reduce)'),
    );
    expect(autres.map((regle) => regle.selecteur)).toEqual([]);
  });

  it('shows the skip link only while it has the focus', () => {
    const caches = toutes.filter(
      (regle) =>
        regle.selecteur === '.lien-evitement' && /transform:translateY\(-/.test(regle.corps),
    );
    const visibles = toutes.filter(
      (regle) =>
        regle.selecteur === '.lien-evitement:focus' && regle.corps.includes('translateY(0)'),
    );
    expect(caches).toHaveLength(1);
    expect(visibles).toHaveLength(1);
  });
});

describe('diagrams stay readable', () => {
  const css = lireDist()
    .filter((fichier) => fichier.chemin.endsWith('.css'))
    .map((fichier) => fichier.contenu)
    .join('\n');

  /** The sizes (in units of the viewBox) of every `font-size` found in the given text. */
  function tailles(texte: string): number[] {
    return [...texte.matchAll(/font-size\s*[:=]\s*"?(\d+(?:\.\d+)?)/g)].map(([, taille]) =>
      Number(taille),
    );
  }

  it('has no font-size under 24 in the svg of any built page', () => {
    const svgs = lirePages().flatMap((page) => page.contenu.match(/<svg\b[\s\S]*?<\/svg>/g) ?? []);
    expect(svgs.length).toBeGreaterThan(0);
    for (const svg of svgs) {
      for (const taille of tailles(svg)) expect(taille).toBeGreaterThanOrEqual(24);
    }
  });

  it('has no font-size under 24 in the rules that style the text of the diagrams', () => {
    const regleTexte = regles(css).filter((regle) => /^text(\[|$)/.test(regle.selecteur));
    expect(regleTexte.length).toBeGreaterThanOrEqual(3);
    for (const regle of regleTexte) {
      expect(tailles(regle.corps).length, regle.selecteur).toBeGreaterThan(0);
      for (const taille of tailles(regle.corps)) expect(taille).toBeGreaterThanOrEqual(24);
    }
    const titres = regles(css).filter((regle) => /^\.titre(\[|$)/.test(regle.selecteur));
    expect(titres.length).toBeGreaterThanOrEqual(3);
    for (const regle of titres) {
      for (const taille of tailles(regle.corps)) expect(taille).toBeGreaterThanOrEqual(28);
    }
  });

  it('lets a diagram scroll sideways instead of shrinking it under 640 units', () => {
    const defilement = regles(css).find((regle) => regle.selecteur === '.schema-conteneur');
    expect(defilement?.corps).toContain('overflow-x:auto');
    const largeur = regles(css).find((regle) => regle.selecteur === '.schema-conteneur>svg');
    expect(largeur?.corps).toContain('min-width:640px');
    for (const page of lirePages().filter((p) => p.contenu.includes('<svg class="schema'))) {
      expect(page.contenu, page.chemin).toMatch(/class="schema-conteneur"[^>]*tabindex="0"/);
    }
  });
});

describe('layout and typography of the built CSS', () => {
  const css = lireDist()
    .filter((fichier) => fichier.chemin.endsWith('.css'))
    .map((fichier) => fichier.contenu)
    .join('\n');
  const toutes = regles(css);

  it('keeps a code block inside the page: it scrolls on its own', () => {
    const pre = toutes.find((regle) => regle.selecteur === 'pre');
    expect(pre, 'pre rule').toBeDefined();
    expect(pre?.corps).toContain('overflow-x:auto');
    expect(pre?.corps).toContain('max-width:100%');
  });

  it('has a visually-hidden class that uses the clip method', () => {
    const cachee = toutes.find((regle) => regle.selecteur === '.visually-hidden');
    expect(cachee?.corps).toContain('position:absolute');
    expect(cachee?.corps).toMatch(/clip(-path)?:/);
    expect(cachee?.corps).toContain('width:1px');
  });

  it('balances the headings and keeps the last line of a paragraph from being alone', () => {
    const titres = toutes.find(
      (regle) => regle.selecteur === 'h1,h2,h3' && regle.corps.includes('text-wrap:balance'),
    );
    const texte = toutes.find(
      (regle) => regle.selecteur === 'p,li' && regle.corps.includes('text-wrap:pretty'),
    );
    expect(titres, 'headings rule').toBeDefined();
    expect(texte, 'text rule').toBeDefined();
  });

  it.each(['entete-lien', 'fil-lien', 'lien-source'])(
    'gives .%s a touch target of at least 32px',
    (nom) => {
      const cibles = toutes.filter(
        (regle) => regle.selecteur.includes(`.${nom}`) && regle.corps.includes('min-height:32px'),
      );
      expect(cibles.length).toBeGreaterThan(0);
    },
  );
});
