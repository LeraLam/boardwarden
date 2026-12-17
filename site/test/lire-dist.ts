import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Absolute path of the built site folder. */
export const racineDist = fileURLToPath(new URL('../dist/', import.meta.url));

/** A built file: its path relative to `dist/` (with `/` separators) and its text. */
export interface FichierConstruit {
  readonly chemin: string;
  readonly contenu: string;
}

const extensions = ['.html', '.css', '.js', '.svg', '.xml', '.json', '.webmanifest', '.txt'];

function parcourir(dossier: string, prefixe: string): FichierConstruit[] {
  const resultat: FichierConstruit[] = [];
  for (const nom of readdirSync(dossier).sort()) {
    const complet = join(dossier, nom);
    const chemin = prefixe === '' ? nom : `${prefixe}/${nom}`;
    if (statSync(complet).isDirectory()) {
      resultat.push(...parcourir(complet, chemin));
    } else if (extensions.some((extension) => nom.endsWith(extension))) {
      resultat.push({ chemin, contenu: readFileSync(complet, 'utf8') });
    }
  }
  return resultat;
}

let cache: FichierConstruit[] | undefined;

/**
 * Every text file of `site/dist/` (`.html`, `.css`, `.js`, `.svg`, `.xml`, `.json`, `.webmanifest`,
 * `.txt`), recursively (read once per run).
 */
export function lireDist(): FichierConstruit[] {
  cache ??= parcourir(racineDist, '');
  return cache;
}

/** Only the `.html` files of `site/dist/`. */
export function lirePages(): FichierConstruit[] {
  return lireDist().filter((fichier) => fichier.chemin.endsWith('.html'));
}

/**
 * The page built for a route such as `/reference/core/functions/play`, or `undefined`.
 * With `build.format: 'file'` a route is a file (`route.html`); an index route may also be a folder.
 */
export function pageDeLaRoute(route: string): FichierConstruit | undefined {
  const sansBarre = route.replace(/^\//, '').replace(/\/$/, '');
  const candidats =
    sansBarre === '' ? ['index.html'] : [`${sansBarre}.html`, `${sansBarre}/index.html`];
  return lirePages().find((page) => candidats.includes(page.chemin));
}

const entites: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/**
 * The text a reader sees in a built page: no script, no style, no tag, entities decoded and
 * whitespace collapsed. Syntax highlighting splits code into spans; this puts it back together.
 */
export function texteVisible(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(
      /<\/?(?:td|th|tr|p|h[1-6]|li|ul|ol|div|section|article|aside|nav|table|thead|tbody|title|svg|text|a|button|header|footer|main|br)\b[^>]*>/gi,
      ' ',
    )
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (tout, code: string) => {
      if (code.startsWith('#x')) return String.fromCodePoint(parseInt(code.slice(2), 16));
      if (code.startsWith('#')) return String.fromCodePoint(parseInt(code.slice(1), 10));
      return entites[code.toLowerCase()] ?? tout;
    })
    .replace(/\s+/g, ' ');
}
