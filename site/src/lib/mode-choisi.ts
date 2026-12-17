/** The two modes of the site. Without a choice, the stylesheet follows the system. */
export type Mode = 'nuit' | 'jour';

/** The choice stored in `localStorage`: `nuit` or `jour`, `null` for anything else. */
export function lireChoix(valeur: string | null): Mode | null {
  return valeur === 'nuit' || valeur === 'jour' ? valeur : null;
}

/** The `media` of the Night and Day favicons (`<link data-icone>`). */
export interface MediasDesIcones {
  readonly nuit: string;
  readonly jour: string;
}

/**
 * Which favicon the tab shows. Without a choice it follows the system like the stylesheet does,
 * Night being the default; with a choice only the icon of that mode matches.
 */
export function mediasDesIcones(choix: Mode | null): MediasDesIcones {
  if (choix === 'nuit') return { nuit: 'all', jour: 'not all' };
  if (choix === 'jour') return { nuit: 'not all', jour: 'all' };
  return {
    nuit: 'not all and (prefers-color-scheme: light)',
    jour: '(prefers-color-scheme: light)',
  };
}
