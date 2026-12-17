/** Helpers to read the built (minified) CSS of the site. */

/** Returns the text between the braces that follow `ouverture`, braces balanced. */
export function bloc(texte: string, ouverture: string): string {
  const debut = texte.indexOf(ouverture);
  if (debut === -1) return '';
  let profondeur = 0;
  for (let i = texte.indexOf('{', debut); i < texte.length; i++) {
    if (texte[i] === '{') profondeur++;
    if (texte[i] === '}') profondeur--;
    if (profondeur === 0) return texte.slice(texte.indexOf('{', debut) + 1, i);
  }
  return '';
}

/** Custom properties declared directly in a rule body. */
export function variables(corps: string): Map<string, string> {
  const resultat = new Map<string, string>();
  for (const [, nom, valeur] of corps.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;}]+)/g)) {
    resultat.set(nom!, valeur!.trim());
  }
  return resultat;
}

/** A style rule, with the at-rules (`@media ...`) that enclose it. */
export interface Regle {
  readonly contextes: readonly string[];
  readonly selecteur: string;
  readonly corps: string;
}

/** Every style rule of a stylesheet, nested at-rules flattened (`@font-face` and `@keyframes` skipped). */
export function regles(texte: string, contextes: readonly string[] = []): Regle[] {
  const resultat: Regle[] = [];
  let i = 0;
  while (i < texte.length) {
    const ouverture = texte.indexOf('{', i);
    if (ouverture === -1) break;
    let profondeur = 0;
    let fin = ouverture;
    for (; fin < texte.length; fin++) {
      if (texte[fin] === '{') profondeur++;
      if (texte[fin] === '}') profondeur--;
      if (profondeur === 0) break;
    }
    const prelude = texte.slice(i, ouverture).trim();
    const interieur = texte.slice(ouverture + 1, fin);
    if (/^@(media|supports|layer)/.test(prelude)) {
      resultat.push(...regles(interieur, [...contextes, prelude]));
    } else if (!prelude.startsWith('@')) {
      resultat.push({ contextes, selecteur: prelude, corps: interieur });
    }
    i = fin + 1;
  }
  return resultat;
}
