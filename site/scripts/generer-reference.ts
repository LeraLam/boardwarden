// Reshapes what typedoc-plugin-markdown writes into `src/content/reference/` so that Astro can
// serve it, run by `prebuild` right after typedoc:
// - typedoc names a module after its source folder (`core/src`, `server/src/ws`): the `src`
//   segment is dropped, so the routes read `/reference/core/functions/play`;
// - a module page (`README.md`) becomes `index.md`, titled by its npm name;
// - links between pages (`../interfaces/Match.md`, `../../../server/src/…`) become absolute
//   routes without the Markdown extension;
// - the list of modules at the root is dropped: the reference index page is written by hand.
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const racine = fileURLToPath(new URL('../src/content/reference', import.meta.url));
const prefixeRoute = '/reference';

function fichiersMarkdown(dossier: string, prefixe = ''): string[] {
  const resultat: string[] = [];
  for (const nom of readdirSync(dossier).sort()) {
    const chemin = prefixe === '' ? nom : `${prefixe}/${nom}`;
    if (statSync(join(dossier, nom)).isDirectory()) {
      resultat.push(...fichiersMarkdown(join(dossier, nom), chemin));
    } else if (nom.endsWith('.md')) {
      resultat.push(chemin);
    }
  }
  return resultat;
}

/** `core/src/functions/play.md` -> `core/functions/play.md`; `core/src/README.md` -> `core/index.md`. */
function nouveauChemin(ancien: string): string {
  const segments = ancien.split('/');
  if (segments[1] === 'src') segments.splice(1, 1);
  if (segments.at(-1) === 'README.md') segments[segments.length - 1] = 'index.md';
  return segments.join('/');
}

/** The route of a page: `core/functions/play.md` -> `/reference/core/functions/play`. */
function route(chemin: string): string {
  return `${prefixeRoute}/${chemin.replace(/\.md$/, '').replace(/\/index$/, '')}`;
}

/** `core/testing/index.md` -> `@boardwarden/core/testing`. */
function nomNpm(chemin: string): string {
  return `@boardwarden/${chemin.replace(/\/index\.md$/, '')}`;
}

function reecrireLiens(texte: string, ancien: string): string {
  return texte.replace(
    /\]\((?!https?:|#|\/)([^)#\s]+\.md)(#[^)\s]*)?\)/g,
    (_tout, cible: string, ancre?: string) => {
      const resolu = posix.normalize(posix.join(posix.dirname(ancien), cible));
      return `](${route(nouveauChemin(resolu))}${ancre ?? ''})`;
    },
  );
}

const anciens = fichiersMarkdown(racine);
const pages = new Map<string, string>();
for (const ancien of anciens) {
  if (ancien === 'README.md') continue;
  const nouveau = nouveauChemin(ancien);
  let texte = reecrireLiens(readFileSync(join(racine, ancien), 'utf8'), ancien);
  if (nouveau.endsWith('/index.md')) {
    texte = texte.replace(/^# .*$/m, `# ${nomNpm(nouveau)}`);
  }
  pages.set(nouveau, texte);
}

for (const nom of readdirSync(racine)) rmSync(join(racine, nom), { recursive: true, force: true });
for (const [chemin, texte] of pages) {
  mkdirSync(dirname(join(racine, chemin)), { recursive: true });
  writeFileSync(join(racine, chemin), texte);
}
console.log(`reference: ${String(pages.size)} pages in src/content/reference`);
