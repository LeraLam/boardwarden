import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { pageDeLaRoute, racineDist, texteVisible } from './lire-dist.js';

const paquets = ['core', 'server', 'store-jsonl', 'replay', 'client', 'three'] as const;

function page(route: string): string {
  const trouvee = pageDeLaRoute(route);
  if (trouvee === undefined) throw new Error(`No built page for ${route}`);
  return trouvee.contenu;
}

function manifeste(paquet: string): { version: string; description: string } {
  const chemin = fileURLToPath(new URL(`../../packages/${paquet}/package.json`, import.meta.url));
  return JSON.parse(readFileSync(chemin, 'utf8')) as { version: string; description: string };
}

describe('home page', () => {
  const html = page('/');
  const texte = texteVisible(html);

  it('opens with the poster title and the word "secret" on a redaction block', () => {
    expect(html).toMatch(/<h1[^>]*>[\s\S]*?The server keeps the[\s\S]*?<\/h1>/);
    expect(html).toMatch(/class="mot-caviarde[^"]*"[^>]*>\s*<span[^>]*>secret<\/span>/);
  });

  it('has the subtitle, the install line and both buttons', () => {
    expect(texte).toContain(
      'Server-authoritative turn-based board games in TypeScript. Pure rules, seeded randomness, per-seat views: a client never receives what it should not see.',
    );
    expect(texte).toContain('npm i @boardwarden/core');
    expect(html).toMatch(/<a [^>]*href="\/docs\/getting-started"[^>]*>\s*Get started/);
    expect(html).toMatch(/<a [^>]*href="\/reference"[^>]*>\s*Read the API/);
  });

  it('shows the mascot on the redaction pattern', () => {
    expect(html).toContain('class="veilleur"');
    expect(html).toContain('class="motif"');
  });

  it('states the three guarantees', () => {
    expect(texte).toContain('Three guarantees');
    for (const phrase of [
      'Pure rules',
      'apply(state, seat, action) returns the next state. No clock, no I/O, no surprise.',
      'Seeded randomness',
      'A 32-hex seed, kept apart from the journal, replays every shuffle.',
      'Per-seat views',
      'viewFor(state, seat) hides what a seat must not know. Leak tests prove it.',
    ]) {
      expect(texte).toContain(phrase);
    }
  });

  it('reuses the turn diagram', () => {
    expect(texte).toContain('How a turn travels');
    expect(html).toMatch(/<svg[^>]*role="img"[^>]*>\s*<title[^>]*>The turn cycle<\/title>/);
  });

  it.each(paquets)('has a card for %s with its version and its description', (paquet) => {
    const { version, description } = manifeste(paquet);
    expect(texte).toContain('Packages');
    expect(html).toContain(`href="/reference/${paquet}"`);
    expect(texte).toContain(`@boardwarden/${paquet}`);
    expect(texte).toContain(description);
    expect(texte).toContain(`v${version}`);
  });

  it('links the four examples', () => {
    for (const lien of [
      '/examples/goose',
      '/examples/poker',
      '/examples/connect-four',
      'https://github.com/LeraLam/boardwarden/tree/main/examples/threejs',
    ]) {
      expect(html).toContain(`href="${lien}"`);
    }
    expect(texte).toContain('tic-tac-toe (three.js)');
  });

  it('ends with the call to action', () => {
    expect(texte).toContain('Write your first game in four moves.');
  });
});

describe('404 page', () => {
  const html = page('/404');

  it('is redacted, with the mascot and a way home', () => {
    expect(texteVisible(html)).toContain('404');
    expect(texteVisible(html)).toContain('This page is');
    expect(html).toMatch(/class="mot-caviarde[^"]*"[^>]*>\s*<span[^>]*>redacted<\/span>/);
    expect(html).toContain('Le Veilleur, the boardwarden mascot');
    expect(html).toMatch(/<a [^>]*href="\/"[^>]*>\s*Back home/);
  });
});

describe('sitemap', () => {
  const chemin = `${racineDist}sitemap.xml`;

  it('exists and lists the known routes', () => {
    expect(existsSync(chemin)).toBe(true);
    const xml = readFileSync(chemin, 'utf8');
    for (const route of [
      '/',
      '/docs/getting-started',
      '/docs/concepts/how-it-works',
      '/docs/concepts/hidden-information',
      '/docs/coming-from-boardgame-io',
      '/examples',
      '/examples/goose',
      '/examples/poker',
      '/examples/connect-four',
      '/reference',
      '/reference/core',
      '/reference/core/functions/viewOf',
    ]) {
      expect(xml).toContain(`<loc>https://boardwarden.leralam.ch${route}</loc>`);
    }
  });

  it('lists only built pages, never a Markdown source', () => {
    const xml = readFileSync(chemin, 'utf8');
    const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => url ?? '');
    expect(urls.length).toBeGreaterThan(10);
    for (const url of urls) {
      expect(url).not.toMatch(/\.md$/);
      expect(pageDeLaRoute(new URL(url).pathname), url).toBeDefined();
    }
  });
});
