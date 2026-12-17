import type { ShikiConfig } from 'astro';

type Transformateur = NonNullable<ShikiConfig['transformers']>[number];

/**
 * Shiki writes colours as `style` attributes, which a strict content security policy forbids.
 * With the `css-variables` theme every style is `color:var(--astro-code-token-<kind>)`: this
 * transformer turns each one into a class `jeton-<kind>` (coloured in `styles/base.css`) and
 * removes the attribute, on the `<pre>` and on every token.
 */
export const classesSansStyle: Transformateur = {
  name: 'classes-sans-style',
  pre(noeud) {
    delete noeud.properties['style'];
  },
  span(noeud) {
    const style = noeud.properties['style'];
    delete noeud.properties['style'];
    if (typeof style !== 'string') return;
    const genre = /--astro-code-token-([a-z-]+)/.exec(style)?.[1];
    if (genre === undefined) return;
    const existantes = noeud.properties['class'];
    noeud.properties['class'] = [
      ...(Array.isArray(existantes)
        ? existantes
        : typeof existantes === 'string'
          ? [existantes]
          : []),
      `jeton-${genre}`,
    ];
  },
};

/** Options shared by the Markdown of the reference and the `<Code>` of the pages. */
export const themeCode = 'css-variables';
