/**
 * Cuts a piece out of a source file, from the line that holds `debut` to the next line that is
 * exactly `fin` (or to the start line alone when `fin` is left out), then removes the common
 * indentation. The result is a substring of the source once whitespace is normalised, which the
 * tests of the example pages check.
 */
export function extraitDe(source: string, debut: string, fin?: string): string {
  const lignes = source.split(/\r?\n/);
  const premiere = lignes.findIndex((ligne) => ligne.includes(debut));
  if (premiere < 0) throw new Error(`Start of the excerpt not found: ${debut}`);

  let derniere = premiere;
  if (fin !== undefined) {
    derniere = lignes.findIndex((ligne, index) => index > premiere && ligne === fin);
    if (derniere < 0) throw new Error(`End of the excerpt not found after "${debut}": ${fin}`);
  }

  const bloc = lignes.slice(premiere, derniere + 1);
  const retrait = Math.min(
    ...bloc
      .filter((ligne) => ligne.trim() !== '')
      .map((ligne) => /^ */.exec(ligne)?.[0].length ?? 0),
  );
  return bloc.map((ligne) => ligne.slice(retrait)).join('\n');
}
