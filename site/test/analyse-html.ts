/**
 * Reads the markup of a built file the way a browser enforcing `script-src 'self'`,
 * `style-src 'self'` and `default-src 'self'` would: tags and attributes, never the text of the page
 * (a code sample that shows ` onAction = ` or ` style="` is not markup).
 */

const hoteCanonique = 'boardwarden.leralam.ch';

/** Attributes that carry an address. */
const attributsAdresse = ['href', 'src', 'xlink:href', 'action', 'formaction', 'srcset', 'poster'];

/** A tag, with quoted values that may contain `>`; or a script / style element with its body. */
const motifBalise =
  /<(script|style)\b((?:"[^"]*"|'[^']*'|[^>"'])*)>[\s\S]*?<\/\1\s*>|<([a-zA-Z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;

const motifAttribut = /([^\s/=]+)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/g;

const entites: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  colon: ':',
  tab: '\t',
  newline: '\n',
};

function decoder(valeur: string): string {
  return valeur.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (tout, code: string) => {
    if (code.toLowerCase().startsWith('#x'))
      return String.fromCodePoint(parseInt(code.slice(2), 16));
    if (code.startsWith('#')) return String.fromCodePoint(parseInt(code.slice(1), 10));
    return entites[code.toLowerCase()] ?? tout;
  });
}

interface Balise {
  readonly nom: string;
  readonly brut: string;
  readonly attributs: ReadonlyMap<string, string>;
}

function attributsDe(brut: string): Map<string, string> {
  const resultat = new Map<string, string>();
  for (const [, nom, valeur] of brut.matchAll(motifAttribut)) {
    const sansGuillemets = /^(["'])([\s\S]*)\1$/.exec(valeur!)?.[2] ?? valeur!;
    resultat.set(nom!.toLowerCase(), sansGuillemets);
  }
  return resultat;
}

/** Every tag of a document, comments left out; a script or style element is one entry. */
function balisesDe(html: string): Balise[] {
  const sansCommentaires = html.replace(/<!--[\s\S]*?-->/g, '');
  const resultat: Balise[] = [];
  for (const [
    brut,
    nomElement,
    attributsElement,
    nomBalise,
    attributsBalise,
  ] of sansCommentaires.matchAll(motifBalise)) {
    const nom = (nomElement ?? nomBalise ?? '').toLowerCase();
    resultat.push({
      nom,
      brut: brut.slice(0, brut.indexOf('>') + 1),
      attributs: attributsDe(attributsElement ?? attributsBalise ?? ''),
    });
  }
  return resultat;
}

type Genre = 'relative' | 'schema-relative' | 'http' | 'javascript' | 'data' | 'autre';

/** Classifies an address as a browser would read it (entities, whitespace and case undone). */
function genreDe(adresse: string): Genre {
  const nette = decoder(adresse)
    .replace(/[\u0000- ]/g, '')
    .toLowerCase();
  if (/^[/\\]{2}/.test(nette)) return 'schema-relative';
  const schema = /^([a-z][a-z0-9+.-]*):/.exec(nette)?.[1];
  if (schema === undefined) return 'relative';
  if (schema === 'javascript' || schema === 'data') return schema;
  return schema === 'http' || schema === 'https' ? 'http' : 'autre';
}

function url(adresse: string): URL | undefined {
  try {
    return new URL(decoder(adresse).trim());
  } catch {
    return undefined;
  }
}

/** The public repository on GitHub, as the path of its address. */
const depotGithub = '/LeraLam/boardwarden';

/** A GitHub address of the public repository, or an npm address under `@boardwarden/`. */
function adresseDeLien(adresse: URL): boolean {
  if (adresse.protocol !== 'https:') return false;
  if (adresse.hostname === 'github.com') {
    const chemin = adresse.pathname;
    return (
      chemin === depotGithub ||
      chemin === `${depotGithub}.git` ||
      chemin.startsWith(`${depotGithub}/`)
    );
  }
  return (
    adresse.hostname === 'www.npmjs.com' && adresse.pathname.startsWith('/package/@boardwarden/')
  );
}

function adresseDuSite(adresse: URL): boolean {
  return adresse.protocol === 'https:' && adresse.hostname === hoteCanonique;
}

/** The addresses held by one attribute (`srcset` holds several). */
function adressesDe(attribut: string, valeur: string): string[] {
  if (attribut !== 'srcset') return [valeur];
  return valeur
    .split(',')
    .map((candidat) => candidat.trim().split(/\s+/)[0] ?? '')
    .filter((candidat) => candidat !== '');
}

function adressePermise(balise: Balise, attribut: string, adresse: string): boolean {
  const lue = url(adresse);
  if (lue === undefined) return false;
  if (balise.nom === 'a' && attribut === 'href') return adresseDeLien(lue);
  const rel = (balise.attributs.get('rel') ?? '').toLowerCase().split(/\s+/);
  if (balise.nom === 'link' && attribut === 'href' && rel.includes('canonical')) {
    return adresseDuSite(lue) && lue.pathname.startsWith('/');
  }
  return false;
}

/**
 * What a strict content security policy would refuse in the tags of a document: script without
 * `src`, `on*` handlers, `style` attributes and elements, `javascript:` and `data:` addresses, and
 * any address outside the site, apart from the links to GitHub and npm and the canonical link.
 */
export function violationsDeBalises(html: string): string[] {
  const violations: string[] = [];
  for (const balise of balisesDe(html)) {
    const ajouter = (raison: string): void => {
      violations.push(`${raison}: ${balise.brut.slice(0, 120)}`);
    };
    if (balise.nom === 'script' && !balise.attributs.has('src')) ajouter('inline script');
    if (balise.nom === 'style') ajouter('style element');
    for (const [attribut, valeur] of balise.attributs) {
      if (/^on/.test(attribut)) ajouter(`inline handler ${attribut}`);
      if (attribut === 'style') ajouter('style attribute');
      if (!attributsAdresse.includes(attribut)) continue;
      for (const adresse of adressesDe(attribut, valeur)) {
        const genre = genreDe(adresse);
        if (genre === 'relative') continue;
        if (genre === 'http' && adressePermise(balise, attribut, adresse)) continue;
        ajouter(`${genre} address in ${attribut}`);
      }
    }
  }
  return violations;
}

/** Addresses loaded by a stylesheet (`url(...)`, `@import`): only local files are allowed. */
export function violationsDeCss(css: string): string[] {
  const adresses = [
    ...[...css.matchAll(/url\(\s*(["']?)([^"')]*)\1\s*\)/gi)].map((m) => m[2] ?? ''),
    ...[...css.matchAll(/@import\s+(?:url\(\s*)?(["']?)([^"')\s;]+)\1/gi)].map((m) => m[2] ?? ''),
  ];
  return adresses
    .filter((adresse) => genreDe(adresse) !== 'relative')
    .map((adresse) => `${genreDe(adresse)} address in CSS: ${adresse.slice(0, 120)}`);
}

/**
 * Addresses written as text (scripts, data files, the text of a page): an `http(s)://` address must
 * belong to an allowed host; in data files (`.json`, `.webmanifest`, `.txt`), a scheme-relative
 * address (`//host`) is refused too. Namespace declarations (`xmlns`) are not loaded and are skipped.
 */
export function violationsDeTexte(contenu: string, fichierDeDonnees: boolean): string[] {
  const texte = contenu.replace(/\bxmlns(?::[\w-]+)?\s*=\s*("[^"]*"|'[^']*')/g, '');
  const violations: string[] = [];
  for (const [adresse] of texte.matchAll(/https?:\/\/[^\s"'<>)\\]+/g)) {
    const lue = url(adresse);
    if (lue === undefined || !(adresseDeLien(lue) || adresseDuSite(lue))) {
      violations.push(`foreign address: ${adresse}`);
    }
  }
  if (fichierDeDonnees) {
    for (const [, adresse] of texte.matchAll(/(?:^|[\s"'(=,:])(\/\/[\w.-]+[^\s"')]*)/g)) {
      violations.push(`scheme-relative address: ${adresse}`);
    }
  }
  return violations;
}
