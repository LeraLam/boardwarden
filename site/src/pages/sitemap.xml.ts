import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { jeuxAvecPage } from '../lib/jeux';

const routesFixes = [
  '/',
  '/docs/getting-started',
  '/docs/concepts/how-it-works',
  '/docs/concepts/hidden-information',
  '/docs/coming-from-boardgame-io',
  '/examples',
  '/reference',
];

const echapper = (texte: string): string =>
  texte.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** The plan of the site: every route that is built, one `<url>` each. */
export const GET: APIRoute = async ({ site }) => {
  const base = site ?? new URL('https://boardwarden.leralam.ch');
  const reference = await getCollection('reference');
  const routes = [
    ...routesFixes,
    ...jeuxAvecPage.map((jeu) => `/examples/${jeu.slug}`),
    ...reference.map((entree) => `/reference/${entree.id}`),
  ];
  const urls = routes
    .map((route) => `  <url><loc>${echapper(new URL(route, base).href)}</loc></url>`)
    .join('\n');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
  return new Response(xml, { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
};
