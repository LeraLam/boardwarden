import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, it } from 'vitest';
import BarreLaterale, { type Groupe } from '../src/components/BarreLaterale.astro';
import BasculeMode from '../src/components/BasculeMode.astro';
import MotSymbole from '../src/components/MotSymbole.astro';
import Symbole from '../src/components/Symbole.astro';
import Veilleur from '../src/components/Veilleur.astro';

let conteneur: AstroContainer;

beforeAll(async () => {
  conteneur = await AstroContainer.create();
});

describe.each([
  ['Symbole', Symbole, 'boardwarden'],
  ['Veilleur', Veilleur, 'Le Veilleur'],
] as const)('%s', (_nom, composant, titre) => {
  it('is an image with a title by default', async () => {
    const html = await conteneur.renderToString(composant);
    expect(html).toContain('role="img"');
    expect(html).toMatch(new RegExp(`<title[^>]*>${titre}`));
    expect(html).not.toContain('aria-hidden');
  });

  it('is hidden from assistive technology, with no title, when decorative', async () => {
    const html = await conteneur.renderToString(composant, { props: { decoratif: true } });
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('<title');
    expect(html).not.toContain('role="img"');
  });
});

describe('BasculeMode', () => {
  it('has a fixed label and starts unpressed', async () => {
    const html = await conteneur.renderToString(BasculeMode);
    expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*>\s*Day mode\s*<\/button>/);
    expect(html).not.toMatch(/>\s*Night\s*</);
  });

  it('is described by a visually hidden sentence for screen readers', async () => {
    const html = await conteneur.renderToString(BasculeMode);
    const id = html.match(/<button[^>]*aria-describedby="([^"]+)"/)?.[1];
    expect(id).toBeDefined();
    expect(html).toMatch(
      new RegExp(
        `<span[^>]*class="visually-hidden"[^>]*id="${id}"[^>]*>\\s*Switches between the night and day colour schemes\\.\\s*</span>`,
      ),
    );
  });
});

describe('MotSymbole', () => {
  it('has the block `bloc bloc-mot` around the letters of warden', async () => {
    const html = await conteneur.renderToString(MotSymbole);
    expect(html).toMatch(
      /<span class="bloc bloc-mot"[^>]*>\s*<span class="lettres"[^>]*>warden<\/span>/,
    );
  });
});

describe('BarreLaterale', () => {
  const arbre: Groupe[] = [
    {
      titre: 'Getting started',
      liens: [{ titre: 'Getting started', href: '/docs/getting-started' }],
    },
    {
      titre: 'Reference',
      liens: [{ titre: 'API reference', href: '/reference' }],
    },
  ];

  async function rendre(chemin: string): Promise<string> {
    return conteneur.renderToString(BarreLaterale, {
      props: { arbre },
      request: new Request(`https://boardwarden.leralam.ch${chemin}`),
    });
  }

  it('titles its groups with paragraphs, not headings', async () => {
    const html = await rendre('/docs/getting-started');
    expect(html).toMatch(/<p class="groupe-titre[^"]*"[^>]*>Getting started<\/p>/);
    expect(html).not.toMatch(/<h[1-6]/);
  });

  it.each(['/docs/getting-started', '/docs/getting-started.html', '/docs/getting-started/'])(
    'marks the current link once for %s',
    async (chemin) => {
      const html = await rendre(chemin);
      expect(html.match(/aria-current="page"/g)).toHaveLength(1);
      expect(html).toMatch(/<a [^>]*href="\/docs\/getting-started"[^>]*aria-current="page"/);
    },
  );

  it('marks nothing on a page that is not in the tree', async () => {
    expect(await rendre('/examples')).not.toContain('aria-current');
  });
});
