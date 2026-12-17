import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { lireDist } from './lire-dist.js';

/** The public repository: every link of the site to the code leads there. */
const depotPublic = 'https://github.com/LeraLam/boardwarden';

const racineSite = fileURLToPath(new URL('..', import.meta.url));
const racineSources = fileURLToPath(new URL('../src/', import.meta.url));
/** Written by typedoc at build time: not the code of the site. */
const referenceGeneree = join(racineSources, 'content', 'reference');
const extensionsTexte = ['.astro', '.ts', '.js', '.css', '.json', '.svg', '.md', '.mdx'];

/** Every text file under `dossier`, recursively, the generated reference left out. */
function sources(dossier: string): string[] {
  const resultat: string[] = [];
  for (const nom of readdirSync(dossier).sort()) {
    const complet = join(dossier, nom);
    if (complet === referenceGeneree) continue;
    if (statSync(complet).isDirectory()) {
      resultat.push(...sources(complet));
    } else if (extensionsTexte.some((extension) => nom.endsWith(extension))) {
      resultat.push(complet);
    }
  }
  return resultat;
}

describe('the repository of the site', () => {
  it('is written once in the code of the site, in the constant the components import', () => {
    const mentions = sources(racineSources).flatMap((fichier) =>
      readFileSync(fichier, 'utf8')
        .split('\n')
        .filter((ligne) => /github\.com/i.test(ligne))
        .map((ligne) => ({
          fichier: relative(racineSite, fichier).replaceAll('\\', '/'),
          ligne: ligne.trim(),
        })),
    );

    expect(mentions).toEqual([
      { fichier: 'src/lib/depot.ts', ligne: `export const depotGithub = '${depotPublic}';` },
    ]);
  });

  it('is the only repository the built site names on GitHub', () => {
    const depots = lireDist().flatMap(({ chemin, contenu }) =>
      [...contenu.matchAll(/github\.com[/:]([\w.-]+)(?:\/([\w.-]+))?/gi)].map(
        ([, proprietaire, depot]) =>
          `${chemin}: ${proprietaire ?? ''}/${(depot ?? '').replace(/\.git$/, '')}`,
      ),
    );

    expect(depots.length).toBeGreaterThan(0);
    expect(depots.filter((mention) => !mention.endsWith(': LeraLam/boardwarden'))).toEqual([]);
  });
});
