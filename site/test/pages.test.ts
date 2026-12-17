import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { lirePages, pageDeLaRoute, texteVisible } from './lire-dist.js';

const dossierExtraits = fileURLToPath(new URL('../snippets/', import.meta.url));
const extraits = readdirSync(dossierExtraits)
  .filter((nom) => nom.endsWith('.ts'))
  .sort();

function page(route: string): string {
  const trouvee = pageDeLaRoute(route);
  if (trouvee === undefined) throw new Error(`No built page for ${route}`);
  return trouvee.contenu;
}

/** The accessible titles of the diagrams of a page: `<svg role="img"><title>…</title>`. */
function titresDeSchemas(html: string): string[] {
  return [...html.matchAll(/<svg\b[^>]*\brole="img"[^>]*>\s*<title[^>]*>([^<]*)<\/title>/g)].map(
    ([, titre]) => titre ?? '',
  );
}

describe('Getting started', () => {
  const html = page('/docs/getting-started');
  const texte = texteVisible(html);

  it('has the four moves, in order', () => {
    const positions = ['Install', 'Define the rules', 'Start a match', 'Play and look'].map(
      (titre) => html.indexOf(`>${titre}</h2>`),
    );
    expect(positions.every((position) => position > 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it('shows the real signatures', () => {
    expect(texte).toContain('npm i @boardwarden/core');
    expect(texte).toContain('defineGame<State, Action, State>({');
    expect(texte).toContain('startMatch(game, { seed, seats: 2, options: undefined })');
    expect(texte).toContain('play(game, match, 0,');
    expect(texte).toContain('viewOf(game, ');
  });

  it('points to what to read next', () => {
    expect(html).toContain('href="/docs/concepts/hidden-information"');
    expect(html).toContain('href="/reference/core/functions/seedRng"');
    expect(html).toContain('href="/reference/three"');
  });
});

describe('How it works', () => {
  const html = page('/docs/concepts/how-it-works');

  it('has three diagrams with an accessible title', () => {
    expect(titresDeSchemas(html)).toEqual([
      'One state, one view per seat',
      'The turn cycle',
      'A seeded, replayable journal',
    ]);
  });

  it('draws the hidden fields as blocks and names the real calls', () => {
    const texte = texteVisible(html);
    for (const nom of ['hands[0]', 'hands[1]', 'seed', 'viewFor(state, seat)']) {
      expect(texte).toContain(nom);
    }
    for (const nom of [
      'awaiting(state)',
      'legalActions(state, seat)',
      'apply(state, seat, action)',
    ]) {
      expect(texte).toContain(nom);
    }
    expect(texte).toContain('not_awaited');
    expect(texte).toContain('illegal_action');
    expect(texte).toContain('rebuild()');
    expect(texte).toContain('provisional []');
  });

  it('writes a rollback without a seat, as the journal does, and names undo and rollback', () => {
    const texte = texteVisible(html);
    expect(texte).toContain('v3 rollback → version 1');
    expect(texte).not.toMatch(/rollback\s+seat/);
    expect(texte).toMatch(/every accepted action[^.]*every undo[^.]*every rollback/);
  });

  it('ends with a call to action', () => {
    expect(texteVisible(html)).toContain('Write your first game in four moves.');
    expect(html).toMatch(/<a [^>]*href="\/docs\/getting-started"[^>]*>\s*Get started/);
  });
});

describe('Hidden information', () => {
  const html = page('/docs/concepts/hidden-information');
  const texte = texteVisible(html);

  it('explains the view, with the code of the snippets', () => {
    expect(texte).toContain('A seat never receives the whole state');
    expect(texte).toContain('Define a view');
    expect(texte).toContain('assertGame(game)');
  });

  it('tells what each seat gets, with blocks for the hidden values', () => {
    expect(texte).toMatch(/Field\s+Seat 0\s+Seat 1/);
    expect(texte).toContain('[7, K, 2, A]');
    expect(texte).toMatch(/hand of seat 0\s+\[7, K, 2, A\]/);
    expect(texte).toMatch(/hand of seat 1\s+\[3, 3, 9, Q\]/);
    expect(texte).toContain('non_interference');
    expect(texte).not.toContain('Leak tests replay');
    expect(html).toMatch(/<td[^>]*>\s*<svg class="bloc"/);
  });
});

describe('Coming from boardgame.io', () => {
  const html = page('/docs/coming-from-boardgame-io');
  const texte = texteVisible(html);
  const versionDeBoardgameIo = readFileSync(
    fileURLToPath(new URL('../snippets/boardgame-io/race-to-ten.js', import.meta.url)),
    'utf8',
  );
  const plat = (code: string) => code.trim().replace(/\s+/g, ' ');

  /** The row of the mapping table whose first cell is `<code>notion</code>`. */
  function ligne(notion: string): string | undefined {
    const echappee = notion.replace(/[.()]/g, '\\$&');
    return new RegExp(
      `<tr\\b[^>]*>\\s*<td\\b[^>]*>\\s*<code\\b[^>]*>${echappee}</code>[\\s\\S]*?</tr>`,
    ).exec(html)?.[0];
  }

  it('says what changes when porting, and from which version of boardgame.io', () => {
    expect(texte).toContain('Coming from boardgame.io');
    expect(texte).toContain('boardgame.io 0.50');
    expect(texte).toContain('legalActions');
    expect(texte).toContain('viewFor');
  });

  it('shows the same game written both ways, each as written in its file', () => {
    expect(texte).toContain(plat(versionDeBoardgameIo));
    expect(texte).toContain(plat(readFileSync(`${dossierExtraits}define-game.ts`, 'utf8')));
  });

  it.each([
    'setup',
    'moves',
    'INVALID_MOVE',
    'minPlayers',
    'turn',
    'phases',
    'stages',
    'activePlayers',
    'events',
    'endIf',
    'playerView',
    'random',
    'seed',
    'undoable',
    'redo',
    'ai.enumerate',
    'plugins',
    'chat',
    'Local()',
    'Server',
    'db',
  ])('maps %s to its boardwarden equivalent, or says there is none', (notion) => {
    const trouvee = ligne(notion);
    expect(trouvee, notion).toBeDefined();
    expect((trouvee ?? '').match(/<td\b/g)).toHaveLength(3);
  });

  it('names what boardwarden does not have, instead of hiding it', () => {
    for (const absent of ['redo', 'plugins', 'chat']) {
      expect(texteVisible(ligne(absent) ?? ''), absent).toContain('No equivalent');
    }
    expect(texte).toContain('No React binding');
  });
});

describe('the code of the pages is the code that is compiled', () => {
  const pages = ['/docs/getting-started', '/docs/concepts/hidden-information'].map((route) =>
    texteVisible(page(route)),
  );

  it.each(extraits)('%s appears on a page, as written', (nom) => {
    const source = readFileSync(`${dossierExtraits}${nom}`, 'utf8');
    const lignes = source.trim().replace(/\s+/g, ' ');
    expect(pages.some((texte) => texte.includes(lignes))).toBe(true);
  });

  it('has the five snippets', () => {
    expect(extraits).toEqual([
      'define-game.ts',
      'leak-test.ts',
      'play-and-view.ts',
      'start-match.ts',
      'view-for.ts',
    ]);
  });
});

describe('sidebar of the documentation pages', () => {
  const avecBarre = lirePages().filter((page) => page.contenu.includes('class="barre-laterale'));

  function barre(html: string): string {
    return /<nav[^>]*class="barre-laterale[^>]*>[\s\S]*?<\/nav>/.exec(html)?.[0] ?? '';
  }

  it('is on the documentation pages', () => {
    expect(avecBarre.length).toBeGreaterThan(0);
    expect(avecBarre.map((page) => page.chemin)).toContain('docs/getting-started.html');
  });

  it.each([
    '/docs/getting-started',
    '/docs/concepts/how-it-works',
    '/docs/concepts/hidden-information',
    '/docs/coming-from-boardgame-io',
  ])('marks exactly one current link on %s, and it is the page itself', (route) => {
    const html = page(route);
    expect(barre(html).match(/aria-current="page"/g)).toHaveLength(1);
    expect(barre(html)).toMatch(new RegExp(`<a [^>]*href="${route}"[^>]*aria-current="page"`));
  });

  it('never marks more than one link, on any page', () => {
    for (const { chemin, contenu } of avecBarre) {
      expect(barre(contenu).match(/aria-current="page"/g)?.length ?? 0, chemin).toBeLessThanOrEqual(
        1,
      );
    }
  });

  it('titles the groups with paragraphs, so the headings of the article stay the page outline', () => {
    for (const { chemin, contenu } of avecBarre) {
      expect(barre(contenu), chemin).not.toMatch(/<h[1-6]/);
      expect(barre(contenu), chemin).toMatch(/<p class="groupe-titre/);
    }
  });
});
