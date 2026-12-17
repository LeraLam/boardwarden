import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { lirePages, pageDeLaRoute, texteVisible } from './lire-dist.js';

const paquets = ['core', 'server', 'store-jsonl', 'replay', 'client', 'three'];
const pagesReference = lirePages().filter((page) => page.chemin.startsWith('reference/'));

function page(route: string): string {
  const trouvee = pageDeLaRoute(route);
  if (trouvee === undefined) throw new Error(`No built page for ${route}`);
  return trouvee.contenu;
}

describe('API reference generated from the TSDoc', () => {
  it('has a page for the functions play and viewOf', () => {
    expect(pageDeLaRoute('/reference/core/functions/play')).toBeDefined();
    expect(pageDeLaRoute('/reference/core/functions/viewOf')).toBeDefined();
  });

  it('shows the signature of play as the code declares it', () => {
    const texte = texteVisible(page('/reference/core/functions/play'));
    expect(texte).toContain('play<S, A, V, O>(');
    // `Seat` is an alias of `number`: typedoc shows the type TypeScript resolves.
    expect(texte).toContain('seat: number');
    expect(texte).toContain('action: A');
    expect(texte).toContain('game: GameDefinition<S, A, V, O>');
  });

  it('shows the spectator viewer in viewOf', () => {
    expect(texteVisible(page('/reference/core/functions/viewOf'))).toContain("'spectator'");
  });

  it('has a page for rebuild and defineGame', () => {
    expect(pageDeLaRoute('/reference/core/functions/rebuild')).toBeDefined();
    expect(pageDeLaRoute('/reference/core/functions/defineGame')).toBeDefined();
  });

  it('lists the six packages on the index and links each one', () => {
    const html = page('/reference');
    for (const nom of paquets) {
      expect(html).toContain(`@boardwarden/${nom}`);
      expect(html).toContain(`href="/reference/${nom}"`);
      expect(pageDeLaRoute(`/reference/${nom}`)).toBeDefined();
    }
  });

  it('has a page for the three sub-entry points', () => {
    for (const route of ['core/testing', 'server/ws', 'server/testing']) {
      expect(pageDeLaRoute(`/reference/${route}`)).toBeDefined();
    }
  });

  it('groups the sidebar by package, then by kind', () => {
    const html = page('/reference/core/functions/play');
    expect(html).toMatch(/<p class="groupe-titre[^>]*>\s*Functions\s*<\/p>/);
    expect(html).toMatch(/<p class="groupe-titre[^>]*>\s*Interfaces\s*<\/p>/);
    expect(html).toContain('href="/reference/core/functions/viewOf"');
    expect(html).toContain('aria-current="page"');
  });

  it('keeps every link between reference pages alive and without the Markdown extension', () => {
    expect(pagesReference.length).toBeGreaterThan(100);
    const mortes: string[] = [];
    for (const { chemin, contenu } of pagesReference) {
      for (const [, href] of contenu.matchAll(/href="(\/reference[^"#]*)(?:#[^"]*)?"/g)) {
        if (href !== undefined && pageDeLaRoute(href) === undefined)
          mortes.push(`${chemin} -> ${href}`);
      }
      expect(contenu, chemin).not.toMatch(/href="[^"]*\.md(#[^"]*)?"/);
    }
    expect(mortes).toEqual([]);
  });

  describe('integrity against packages/core/src/index.ts', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../../packages/core/src/index.ts', import.meta.url)),
      'utf8',
    );
    // Value re-exports only: `export type { … } from` is not matched. A name starting with a
    // lower-case letter is a function; RNG_VERSION and JOURNAL_FORMAT are variables and
    // BoardwardenError is a class.
    const noms = [...source.matchAll(/^export \{([^}]*)\} from/gm)]
      .flatMap(([, liste]) => (liste ?? '').split(','))
      .map((nom) => nom.trim())
      .filter((nom) => /^[a-z]/.test(nom))
      .sort();

    it('re-exports sixteen functions', () => {
      expect(noms).toHaveLength(16);
    });

    it('has exactly one page per re-exported function, and the variables and the class', () => {
      const pages = pagesReference
        .map((fichier) => /^reference\/core\/functions\/([^/]+)\.html$/.exec(fichier.chemin)?.[1])
        .filter((nom): nom is string => nom !== undefined)
        .sort();
      expect(pages).toEqual(noms);
      expect(pageDeLaRoute('/reference/core/variables/RNG_VERSION')).toBeDefined();
      expect(pageDeLaRoute('/reference/core/variables/JOURNAL_FORMAT')).toBeDefined();
      expect(pageDeLaRoute('/reference/core/classes/BoardwardenError')).toBeDefined();
    });
  });
});
