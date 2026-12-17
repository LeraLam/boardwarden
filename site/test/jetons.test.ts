import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bloc, variables } from './css.js';
import { lireDist, lirePages, racineDist } from './lire-dist.js';

const variablesDeCouleur = [
  '--couleur-fond',
  '--couleur-surface',
  '--couleur-surface-2',
  '--couleur-bord',
  '--couleur-texte',
  '--couleur-texte-doux',
  '--couleur-marque',
  '--couleur-action',
  '--couleur-action-texte',
  '--couleur-attention',
  '--couleur-secret',
  '--couleur-code-fond',
  '--couleur-code-texte',
  '--de-face-haute',
  '--de-face-cote',
  '--de-points',
  '--de-face-cachee',
  '--veilleur-corps',
  '--veilleur-ombre',
  '--veilleur-visiere',
];

const autresVariables = [
  '--rayon-case',
  '--rayon-carte',
  '--rayon-bouton',
  '--police-mono',
  '--police-texte',
];

const css = lireDist().filter((fichier) => fichier.chemin.endsWith('.css'));
const toutLeCss = css.map((fichier) => fichier.contenu).join('\n');

const nuit = variables(bloc(toutLeCss, ':root{'));
const jour = variables(bloc(toutLeCss, 'html.jour{'));
const systeme = variables(
  bloc(bloc(toutLeCss, '@media (prefers-color-scheme:light){'), ':root:not(.nuit){'),
);

/** A colour as `#rrggbb` in lower case: the minifier writes `#fff` for `#ffffff`. */
function complete(couleur: string | undefined): string | undefined {
  const hex = couleur?.toLowerCase();
  return hex !== undefined && /^#[0-9a-f]{3}$/.test(hex)
    ? `#${[...hex.slice(1)].map((c) => c + c).join('')}`
    : hex;
}

/** WCAG relative luminance of a `#rgb` or `#rrggbb` colour. */
function luminance(couleur: string): number {
  let hex = couleur.replace('#', '').toLowerCase();
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join('');
  const canaux = [0, 2, 4].map((i) => {
    const valeur = parseInt(hex.slice(i, i + 2), 16) / 255;
    return valeur <= 0.03928 ? valeur / 12.92 : ((valeur + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * canaux[0]! + 0.7152 * canaux[1]! + 0.0722 * canaux[2]!;
}

function contraste(a: string, b: string): number {
  const [clair, sombre] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (clair! + 0.05) / (sombre! + 0.05);
}

/** The values of the Figma file, as the plan lists them (Day brand, action and secret: see below). */
const valeursNuit: Record<string, string> = {
  '--couleur-fond': '#0b0c0e',
  '--couleur-surface': '#1c1f24',
  '--couleur-surface-2': '#2a2e35',
  '--couleur-bord': '#3a3f47',
  '--couleur-texte': '#f3f4f2',
  '--couleur-texte-doux': '#9aa0a6',
  '--couleur-marque': '#7cff9a',
  '--couleur-action': '#7cff9a',
  '--couleur-action-texte': '#0b0c0e',
  '--couleur-attention': '#ffb454',
  '--couleur-secret': '#7cff9a',
  '--couleur-code-fond': '#1c1f24',
  '--couleur-code-texte': '#c9cdd3',
  '--de-face-haute': '#c9cdd3',
  '--de-face-cote': '#9aa0a6',
  '--de-points': '#0b0c0e',
  '--de-face-cachee': '#0b0c0e',
  '--veilleur-corps': '#c9cdd3',
  '--veilleur-ombre': '#9aa0a6',
  '--veilleur-visiere': '#0b0c0e',
};

/**
 * Day brand, action and secret are #1B7F3F, not the #1E8A45 of the Figma file: #1E8A45 gives a
 * contrast of 3.98 on the background and 4.40 with white text, #1B7F3F gives 4.58 and 5.06.
 */
const valeursJour: Record<string, string> = {
  '--couleur-fond': '#f3f4f2',
  '--couleur-surface': '#ffffff',
  '--couleur-surface-2': '#e6e8eb',
  '--couleur-bord': '#d9dce0',
  '--couleur-texte': '#15171a',
  '--couleur-texte-doux': '#5c6168',
  '--couleur-marque': '#1b7f3f',
  '--couleur-action': '#1b7f3f',
  '--couleur-action-texte': '#ffffff',
  '--couleur-attention': '#ffb454',
  '--couleur-secret': '#1b7f3f',
  '--couleur-code-fond': '#1c1f24',
  '--couleur-code-texte': '#c9cdd3',
  '--de-face-haute': '#15171a',
  '--de-face-cote': '#2a2e35',
  '--de-points': '#f3f4f2',
  '--de-face-cachee': '#f3f4f2',
  '--veilleur-corps': '#15171a',
  '--veilleur-ombre': '#2a2e35',
  '--veilleur-visiere': '#f3f4f2',
};

describe('design tokens', () => {
  it.each(variablesDeCouleur)('%s has a value in Night and in Day', (nom) => {
    expect(nuit.get(nom), `Night ${nom}`).toMatch(/^#[0-9a-f]{3,6}$/i);
    expect(jour.get(nom), `Day ${nom}`).toMatch(/^#[0-9a-f]{3,6}$/i);
  });

  it('has exactly the expected Night values', () => {
    expect(
      Object.fromEntries(variablesDeCouleur.map((nom) => [nom, complete(nuit.get(nom))])),
    ).toEqual(valeursNuit);
  });

  it('has exactly the expected Day values', () => {
    expect(
      Object.fromEntries(variablesDeCouleur.map((nom) => [nom, complete(jour.get(nom))])),
    ).toEqual(valeursJour);
  });

  it.each(autresVariables)('%s is defined once for both modes', (nom) => {
    expect(nuit.get(nom), nom).toBeTruthy();
  });

  it('follows the system preference with the same Day values when nothing is chosen', () => {
    for (const nom of variablesDeCouleur) {
      expect(systeme.get(nom), nom).toBe(jour.get(nom));
    }
  });

  it.each([
    ['Night', nuit],
    ['Day', jour],
  ] as const)('%s keeps text and action readable (WCAG AA, 4.5:1)', (_mode, valeurs) => {
    const lire = (nom: string): string => valeurs.get(nom) ?? '';
    expect(contraste(lire('--couleur-texte'), lire('--couleur-fond'))).toBeGreaterThanOrEqual(4.5);
    expect(
      contraste(lire('--couleur-action-texte'), lire('--couleur-action')),
    ).toBeGreaterThanOrEqual(4.5);
    expect(contraste(lire('--couleur-marque'), lire('--couleur-fond'))).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ['Night', nuit],
    ['Day', jour],
  ] as const)(
    '%s keeps the soft text readable on both surfaces (WCAG AA, 4.5:1)',
    (_mode, valeurs) => {
      const lire = (nom: string): string => valeurs.get(nom) ?? '';
      for (const surface of ['--couleur-surface', '--couleur-surface-2']) {
        expect(
          contraste(lire('--couleur-texte-doux'), lire(surface)),
          surface,
        ).toBeGreaterThanOrEqual(4.5);
      }
    },
  );
});

describe('fonts', () => {
  const faces = [...toutLeCss.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => m[1]!);

  it('declares JetBrains Mono and IBM Plex Sans at weights 400 and 500', () => {
    for (const famille of ['JetBrains Mono', 'IBM Plex Sans']) {
      for (const poids of ['400', '500']) {
        expect(
          faces.some(
            (face) =>
              /font-family:\s*["']?([^;"']+)["']?/.exec(face)?.[1] === famille &&
              new RegExp(`font-weight:\\s*${poids}\\b`).test(face),
          ),
          `${famille} ${poids}`,
        ).toBe(true);
      }
    }
  });

  it('loads every font file from the site itself, and the files are in dist', () => {
    const fichiersCss = css.filter((fichier) => fichier.contenu.includes('@font-face'));
    expect(fichiersCss.length).toBeGreaterThan(0);
    for (const fichier of fichiersCss) {
      const urls = [...fichier.contenu.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)].map(
        (m) => m[1]!,
      );
      expect(urls.length).toBeGreaterThan(0);
      for (const url of urls) {
        expect(url, url).not.toMatch(/^([a-z]+:)?\/\//i);
        const chemin = url.startsWith('/')
          ? join(racineDist, url)
          : join(racineDist, dirname(fichier.chemin), url);
        expect(existsSync(chemin), chemin).toBe(true);
      }
    }
  });
});

describe('mode switch', () => {
  const accueil = lirePages().find((page) => page.chemin === 'index.html');

  it('ships mode.ts as an external module script, never inline', () => {
    expect(accueil?.contenu).toMatch(/<script[^>]*type="module"[^>]*\ssrc="[^"]+\.js"/);
    const scripts = lireDist().filter((fichier) => fichier.chemin.endsWith('.js'));
    expect(scripts.some((fichier) => fichier.contenu.includes('boardwarden.mode'))).toBe(true);
  });

  it('applies the stored mode before the first paint, with a blocking script of the site', () => {
    const tete = /<head[\s>][\s\S]*?<\/head>/.exec(accueil?.contenu ?? '')?.[0] ?? '';
    expect(tete).toContain('<script src="/mode-initial.js"></script>');
    const balise = /<script[^>]*src="\/mode-initial\.js"[^>]*>/.exec(tete)?.[0] ?? '';
    expect(balise).not.toMatch(/\b(defer|async|type=|is:inline)/);
    const script = lireDist().find((fichier) => fichier.chemin === 'mode-initial.js');
    expect(script?.contenu).toContain('boardwarden.mode');
  });

  it('renders a toggle button that is unpressed and labelled "Day mode" in the page', () => {
    expect(accueil?.contenu).toMatch(
      /<button[^>]*type="button"[^>]*aria-pressed="false"[^>]*>\s*Day mode\s*<\/button>/,
    );
  });
});
