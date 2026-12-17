import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { lireDist, pageDeLaRoute, texteVisible } from './lire-dist.js';

const depot = 'https://github.com/LeraLam/boardwarden/tree/main/examples';

function page(route: string): string {
  const trouvee = pageDeLaRoute(route);
  if (trouvee === undefined) throw new Error(`No built page for ${route}`);
  return trouvee.contenu;
}

function normaliser(texte: string): string {
  return texte.replace(/\s+/g, ' ').trim();
}

/** The text of every `src/*.ts` file of an example, concatenated and normalised. */
function sources(jeu: string, fichiers: string[]): string {
  return normaliser(
    fichiers
      .map((fichier) =>
        readFileSync(
          fileURLToPath(new URL(`../../examples/${jeu}/src/${fichier}`, import.meta.url)),
          'utf8',
        ),
      )
      .join('\n'),
  );
}

/** The CSS files a page links to, concatenated. */
function feuillesDe(html: string): string {
  const hrefs = [...html.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)].map(
    ([, href]) => href ?? '',
  );
  return hrefs
    .map((href) => lireDist().find((fichier) => `/${fichier.chemin}` === href)?.contenu ?? '')
    .join('\n');
}

/** The preludes of the at-rules that enclose position `index` of a stylesheet. */
function contexte(css: string, index: number): string[] {
  const pile: string[] = [];
  let debut = 0;
  for (let i = 0; i < index; i++) {
    const c = css[i];
    if (c === '{') {
      pile.push(css.slice(debut, i).trim());
      debut = i + 1;
    } else if (c === '}') {
      pile.pop();
      debut = i + 1;
    } else if (c === ';') {
      debut = i + 1;
    }
  }
  return pile;
}

const sousMouvement = (css: string, index: number): boolean =>
  contexte(css, index).some((prelude) =>
    /^@media[^{]*\(prefers-reduced-motion:\s*no-preference\)/.test(prelude),
  );

const jeux = [
  {
    slug: 'goose',
    nom: 'Game of the Goose',
    badges: ['2–4 seats', 'Dice', 'Complete information'],
    fichiers: ['game.ts'],
    titreSvg: /goose/i,
    animation: 'ex-oie',
  },
  {
    slug: 'poker',
    nom: 'Five-card showdown poker',
    badges: ['2–6 seats', 'Shuffled deck', 'Hidden hands'],
    fichiers: ['game.ts', 'hands.ts'],
    titreSvg: /poker|showdown/i,
    animation: 'ex-poker',
  },
  {
    slug: 'connect-four',
    nom: 'Connect Four',
    badges: ['2 seats', 'No randomness', 'Complete information'],
    fichiers: ['game.ts'],
    titreSvg: /connect four/i,
    animation: 'ex-c4',
  },
] as const;

describe('examples gallery', () => {
  const html = page('/examples');
  const cartes = [...html.matchAll(/<article\b[\s\S]*?<\/article>/g)].map(([carte]) => carte);

  it('has the title and seven cards', () => {
    expect(html).toMatch(/<h1[^>]*>Examples<\/h1>/);
    expect(cartes).toHaveLength(7);
  });

  it('has four available examples, three of them with a page and one on GitHub', () => {
    const disponibles = cartes.filter((carte) => texteVisible(carte).includes('Available'));
    expect(disponibles).toHaveLength(4);
    for (const lien of ['/examples/goose', '/examples/poker', '/examples/connect-four']) {
      expect(disponibles.some((carte) => carte.includes(`href="${lien}"`))).toBe(true);
    }
    expect(disponibles.some((carte) => carte.includes(`href="${depot}/threejs"`))).toBe(true);
    for (const nom of ['Game of the Goose', 'Five-card showdown poker', 'Connect Four']) {
      expect(disponibles.some((carte) => texteVisible(carte).includes(nom))).toBe(true);
    }
    expect(
      disponibles.some((carte) => texteVisible(carte).includes('Tic-tac-toe (three.js)')),
    ).toBe(true);
  });

  it('has three planned examples, with no link at all', () => {
    const prevus = cartes.filter((carte) => texteVisible(carte).includes('Planned'));
    expect(prevus).toHaveLength(3);
    for (const nom of ['Battleship', 'Yahtzee', 'Rock–paper–scissors']) {
      const carte = prevus.find((candidate) => texteVisible(candidate).includes(nom));
      expect(carte, nom).toBeDefined();
      expect(carte).not.toMatch(/<a[\s>]/);
    }
  });

  it('says what each available game shows', () => {
    const texte = texteVisible(html);
    for (const phrase of ['dice', 'hidden hands', 'no randomness', '2–4 seats', '2–6 seats']) {
      expect(texte.toLowerCase()).toContain(phrase);
    }
  });
});

describe.each(jeux)('example page $slug', (jeu) => {
  const html = page(`/examples/${jeu.slug}`);
  const texte = texteVisible(html);

  it('has the header: title, badges, source link and the test command', () => {
    expect(html).toMatch(new RegExp(`<h1[^>]*>${jeu.nom}</h1>`));
    for (const badge of jeu.badges) expect(texte).toContain(badge);
    expect(html).toMatch(
      new RegExp(`<a [^>]*href="${depot}/${jeu.slug}"[^>]*>\\s*Source on GitHub`),
    );
    expect(texte).toContain(`npm test -- examples/${jeu.slug}`);
  });

  it('draws an illustration with an accessible title', () => {
    const titres = [
      ...html.matchAll(/<svg\b[^>]*\brole="img"[^>]*>\s*<title[^>]*>([^<]*)<\/title>/g),
    ].map(([, titre]) => titre ?? '');
    expect(titres.some((titre) => jeu.titreSvg.test(titre))).toBe(true);
  });

  it('has the four numbered sections, in order', () => {
    const positions = [
      '1 · The rules in one screen',
      '2 · The state',
      '3 · A move',
      '4 · What a seat sees',
    ].map((titre) => html.search(new RegExp(`<h2[^>]*>${titre}</h2>`)));
    expect(positions.every((position) => position > 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it('shows code that is a substring of the real source files', () => {
    const source = sources(jeu.slug, [...jeu.fichiers]);
    const blocs = [...html.matchAll(/<pre\b[\s\S]*?<\/pre>/g)].map(([bloc]) =>
      normaliser(texteVisible(bloc)),
    );
    expect(blocs.length).toBeGreaterThanOrEqual(3);
    for (const bloc of blocs) {
      expect(bloc.length).toBeGreaterThan(20);
      expect(source).toContain(bloc);
    }
  });

  it('ends with the Try it box and the previous and next games', () => {
    expect(texte).toContain('Try it');
    expect(texte).toContain('git clone https://github.com/LeraLam/boardwarden.git');
    expect(texte).toContain('npm ci');
    expect(html).toContain('aria-label="Previous and next page"');
  });

  it('has an animation, inert unless motion is welcome', () => {
    const css = feuillesDe(html);
    expect(css).toContain(`@keyframes ${jeu.animation}`);
    expect(css).toContain('steps(');
    const images = [...html.matchAll(/<svg\b[^>]*class="[^"]*ex-anime[^"]*"/g)];
    expect(images.length).toBeGreaterThan(0);
  });
});

describe('animations of the examples', () => {
  const pagesDeJeux = ['/examples', ...jeux.map((jeu) => `/examples/${jeu.slug}`)];

  it.each(pagesDeJeux)('%s declares every keyframe and animation under no-preference', (route) => {
    const css = feuillesDe(page(route));
    const keyframes = [...css.matchAll(/@keyframes\s+ex-/g)];
    const animations = [...css.matchAll(/animation(?:-name)?:\s*(?!none)[^;}]+/g)].filter(
      ([declaration]) => declaration.includes('ex-'),
    );
    expect(keyframes.length).toBeGreaterThan(0);
    for (const trouvee of [...keyframes, ...animations]) {
      expect(sousMouvement(css, trouvee.index), trouvee[0]).toBe(true);
    }
  });
});
