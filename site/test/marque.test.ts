import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { regles } from './css.js';
import { lireDist, lirePages } from './lire-dist.js';

const paquet = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../packages/core/package.json', import.meta.url)), 'utf8'),
) as { version: string };

const urlNpm = 'https://www.npmjs.com/package/@boardwarden/core';
const urlGithub = 'https://github.com/LeraLam/boardwarden';

function extraire(html: string, balise: 'header' | 'footer'): string {
  return new RegExp(`<${balise}[\\s>][\\s\\S]*?</${balise}>`).exec(html)?.[0] ?? '';
}

const pages = lirePages();

describe('brand components on every page', () => {
  it('has pages to check', () => {
    expect(pages.length).toBeGreaterThan(0);
  });

  describe.each(pages.map((page) => [page.chemin, page.contenu] as const))(
    '%s',
    (_chemin, html) => {
      const entete = extraire(html, 'header');
      const pied = extraire(html, 'footer');

      it('is an English page with a title, a description and a canonical address', () => {
        expect(html).toContain('<html lang="en"');
        expect(html).toMatch(/<title>[^<]*boardwarden/);
        expect(html).toMatch(/<meta name="description" content="[^"]+"/);
        expect(html).toMatch(/<link rel="canonical" href="https:\/\/boardwarden\.leralam\.ch\//);
      });

      it('has a header with the word mark: board, then warden in the block', () => {
        expect(entete).not.toBe('');
        expect(entete).toMatch(
          /<a class="mot-symbole"[^>]*href="\/"[^>]*>\s*<span class="mot"[^>]*>board<\/span>\s*<span class="bloc bloc-mot"[^>]*>\s*<span class="lettres"[^>]*>warden<\/span>/,
        );
        expect(entete).toContain('aria-label="boardwarden, home"');
      });

      it('draws the die in the header logo', () => {
        expect(entete).toContain('M48 12 L84 31 L48 50 L12 31 Z');
        expect(entete).toContain('M57.9 56.7 L80.5 44.8 L80.5 55.4 L57.9 67.3 Z');
      });

      it('links Docs, Examples and GitHub in the header', () => {
        expect(entete).toMatch(/<a [^>]*href="\/docs\/getting-started"[^>]*>[\s\S]*?Docs/);
        expect(entete).toMatch(/<a [^>]*href="\/examples"[^>]*>[\s\S]*?Examples/);
        expect(entete).toMatch(new RegExp(`<a [^>]*href="${urlGithub}"[^>]*>[\\s\\S]*?GitHub`));
      });

      it('shows the npm badge with the version of @boardwarden/core', () => {
        expect(entete).toMatch(
          new RegExp(
            `<a class="badge-npm"[^>]*href="${urlNpm}"[^>]*>\\s*<span[^>]*>npm</span>\\s*<span[^>]*>v${paquet.version.replaceAll('.', '\\.')}</span>`,
          ),
        );
      });

      it('offers the install command as a button to the npm page', () => {
        expect(entete).toMatch(
          new RegExp(
            `<a [^>]*class="bouton[^"]*"[^>]*href="${urlNpm}"[^>]*>\\s*npm i @boardwarden/core`,
          ),
        );
      });

      it('has the Day mode toggle in the header, with a fixed label', () => {
        expect(entete).toMatch(
          /<button[^>]*type="button"[^>]*aria-pressed="false"[^>]*data-bascule-mode[^>]*>\s*Day mode\s*<\/button>/,
        );
      });

      it('hides the decorative die of the logo and gives it no title', () => {
        const de = /<svg[^>]*class="symbole[^"]*"[^>]*>[\s\S]*?<\/svg>/.exec(entete)?.[0] ?? '';
        expect(de).toContain('aria-hidden="true"');
        expect(de).not.toContain('<title');
      });

      it('gives every informative graphic a title and every decorative one none', () => {
        const graphiques =
          html.match(/<svg[^>]*class="(?:symbole|veilleur)[^"]*"[^>]*>[\s\S]*?<\/svg>/g) ?? [];
        for (const graphique of graphiques) {
          if (graphique.includes('aria-hidden="true"')) {
            expect(graphique).not.toContain('<title');
          } else {
            expect(graphique).toMatch(/role="img"[\s\S]*<title>/);
          }
        }
      });

      it('has a footer with the GitHub and npm links', () => {
        expect(pied).not.toBe('');
        expect(pied).toContain(`href="${urlGithub}"`);
        expect(pied).toContain(`href="${urlNpm}"`);
        expect(pied).toContain('MIT');
      });

      it('wraps the page content in a main element', () => {
        expect(html).toMatch(/<main[\s>]/);
      });
    },
  );
});

describe('word mark styles', () => {
  const css = lireDist()
    .filter((fichier) => fichier.chemin.endsWith('.css'))
    .map((fichier) => fichier.contenu)
    .join('\n');
  const toutes = regles(css);
  const mouvementReduit = '@media (prefers-reduced-motion:reduce)';
  const surLeBlocDuMot = (selecteur: string): boolean =>
    selecteur.includes('.bloc-mot') && /::?before/.test(selecteur);

  it('reveals the letters in six steps, on the pseudo-element of the word mark block', () => {
    const revele = toutes.filter(
      (regle) =>
        regle.contextes.length === 0 &&
        surLeBlocDuMot(regle.selecteur) &&
        /transition:\s*transform\s+0?\.5s\s+steps\(6/.test(regle.corps),
    );
    expect(revele.length).toBeGreaterThan(0);
  });

  it('keeps the block styles of the word mark to the word mark', () => {
    const regleBloc = toutes.filter((regle) => /(^|[,\s])\.bloc(?![-\w])/.test(regle.selecteur));
    for (const regle of regleBloc) {
      expect(regle.selecteur, regle.selecteur).not.toContain('.bloc-mot');
    }
  });

  it('turns the transition of the pseudo-element off under prefers-reduced-motion', () => {
    const coupe = toutes.filter(
      (regle) =>
        regle.contextes.includes(mouvementReduit) &&
        regle.selecteur.includes('.mot-symbole') &&
        /::?before/.test(regle.selecteur) &&
        regle.corps.includes('transition:none'),
    );
    expect(coupe.length).toBeGreaterThan(0);
  });
});
