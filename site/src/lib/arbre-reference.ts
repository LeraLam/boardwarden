import type { Groupe } from '../components/BarreLaterale.astro';

/** The nine public entry points, in the order of `tsconfig.docs.json`. */
export const modules = [
  'core',
  'core/testing',
  'server',
  'server/ws',
  'server/testing',
  'store-jsonl',
  'replay',
  'client',
  'three',
] as const;

/** The six packages, each with the entry points that belong to it. */
export const paquets = ['core', 'server', 'store-jsonl', 'replay', 'client', 'three'] as const;

/** The kinds of symbol typedoc writes, in the order the sidebar lists them. */
export const sortes = [
  ['functions', 'Functions'],
  ['classes', 'Classes'],
  ['interfaces', 'Interfaces'],
  ['type-aliases', 'Type aliases'],
  ['variables', 'Variables'],
  ['enums', 'Enums'],
] as const;

/** `core/testing` -> `@boardwarden/core/testing`. */
export function nomNpm(module: string): string {
  return `@boardwarden/${module}`;
}

/** The entry point a page belongs to, and its kind (absent on the page of the module itself). */
export function situer(id: string): { module: string; sorte?: string; nom?: string } | undefined {
  const candidats = [...modules].sort((a, b) => b.length - a.length);
  for (const module of candidats) {
    if (id === module) return { module };
    if (id.startsWith(`${module}/`)) {
      const [sorte, nom, ...reste] = id.slice(module.length + 1).split('/');
      if (sorte !== undefined && nom !== undefined && reste.length === 0) {
        return { module, sorte, nom };
      }
    }
  }
  return undefined;
}

/**
 * The sidebar of a reference page: the nine entry points, then the symbols of the entry point
 * being read, grouped by kind.
 */
export function arbreReference(ids: readonly string[], module: string): Groupe[] {
  const groupes: Groupe[] = [
    {
      titre: 'Packages',
      liens: modules.map((nom) => ({ titre: nomNpm(nom), href: `/reference/${nom}` })),
    },
  ];
  for (const [sorte, titre] of sortes) {
    const noms = ids
      .map((id) => situer(id))
      .filter((lieu) => lieu?.module === module && lieu.sorte === sorte)
      .map((lieu) => lieu?.nom ?? '')
      .sort((a, b) => a.localeCompare(b, 'en'));
    if (noms.length > 0) {
      groupes.push({
        titre,
        liens: noms.map((nom) => ({ titre: nom, href: `/reference/${module}/${sorte}/${nom}` })),
      });
    }
  }
  return groupes;
}
