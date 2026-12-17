import { describe, expect, it } from 'vitest';
import { violationsDeBalises } from './analyse-html.js';
import { lirePages } from './lire-dist.js';

/**
 * The audience measurement tag: the Umami tracker, served on the site's own origin under
 * `/_mesure/` by the front proxy, which also relays its `/_mesure/api/send` requests. The website
 * id is public (it is sent by every visitor's browser), not a secret.
 */
const balise =
  '<script defer src="/_mesure/script.js" data-website-id="343ef8e9-e401-4afd-83c6-d6ab7d4f2232"></script>';

const pages = lirePages();

describe('audience measurement', () => {
  it('has pages to check', () => {
    expect(pages.length).toBeGreaterThan(0);
  });

  it.each(pages.map((page) => [page.chemin, page.contenu] as const))(
    '%s loads the tracker once, in its head, from the site itself',
    (_chemin, contenu) => {
      expect(contenu.split(balise).length - 1).toBe(1);
      const tete = contenu.slice(contenu.indexOf('<head>'), contenu.indexOf('</head>'));
      expect(tete).toContain(balise);
    },
  );

  it('is an external script of the site, accepted by the strict content security policy', () => {
    expect(violationsDeBalises(balise)).toEqual([]);
  });
});
