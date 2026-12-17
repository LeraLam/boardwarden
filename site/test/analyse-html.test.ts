import { describe, expect, it } from 'vitest';
import { violationsDeBalises, violationsDeCss, violationsDeTexte } from './analyse-html.js';

describe('violationsDeBalises', () => {
  it('accepts a page with an external script, relative links and the allowed external links', () => {
    const html = `<!doctype html><html lang="en"><head>
      <link rel="canonical" href="https://boardwarden.leralam.ch/docs/x" />
      <link rel="stylesheet" href="/_astro/base.css" />
      <script src="/mode-initial.js"></script>
      <script type="module" src="/_astro/page.js"></script>
    </head><body>
      <a href="/docs/getting-started">Docs</a>
      <a href="https://github.com/LeraLam/boardwarden">Repository</a>
      <a href="https://github.com/LeraLam/boardwarden/tree/main/examples/threejs">Example</a>
      <a href="https://www.npmjs.com/package/@boardwarden/core">npm</a>
      <img src="/_astro/logo.svg" srcset="/a.png 1x, /b.png 2x" alt="" />
    </body></html>`;
    expect(violationsDeBalises(html)).toEqual([]);
  });

  it('does not read the text of the page: shown code is not markup', () => {
    const html = `<p>Set <code>onAction = handler</code> and <code>style="color: red"</code>,
      or write style=&quot;x&quot; or onclick=&quot;y&quot;, even style="z" in a sentence.</p>
      <pre><code>const jeu = { onAction = 1 }; // &lt;script&gt; alert(1) &lt;/script&gt;</code></pre>`;
    expect(violationsDeBalises(html)).toEqual([]);
  });

  it('does not parse the body of an external script as markup', () => {
    const html = '<script src="/a.js"></script><p>after</p>';
    expect(violationsDeBalises(html)).toEqual([]);
  });

  it('refuses a script without src, however it is written', () => {
    expect(violationsDeBalises('<script>alert(1)</script>')).toHaveLength(1);
    expect(violationsDeBalises('<script type="module">import "/a.js"</script>')).toHaveLength(1);
    expect(violationsDeBalises('<SCRIPT is:inline>x</SCRIPT>')).toHaveLength(1);
    expect(violationsDeBalises('<script type="application/ld+json">{}</script>')).toHaveLength(1);
  });

  it('refuses a script loaded from another origin', () => {
    expect(
      violationsDeBalises('<script src="https://cdn.example.org/a.js"></script>'),
    ).toHaveLength(1);
    expect(violationsDeBalises('<script src="//cdn.example.org/a.js"></script>')).toHaveLength(1);
  });

  it('refuses every on* attribute, quoted or not, in any case', () => {
    expect(violationsDeBalises('<button onclick="go()">x</button>')).toHaveLength(1);
    expect(violationsDeBalises("<button onClick='go()'>x</button>")).toHaveLength(1);
    expect(violationsDeBalises('<button onclick=go()>x</button>')).toHaveLength(1);
    expect(violationsDeBalises('<svg onload="x()"></svg>')).toHaveLength(1);
  });

  it('refuses every style attribute, quoted or not, and every style element', () => {
    expect(violationsDeBalises('<p style="color:red">x</p>')).toHaveLength(1);
    expect(violationsDeBalises("<p style='color:red'>x</p>")).toHaveLength(1);
    expect(violationsDeBalises('<p style=color:red>x</p>')).toHaveLength(1);
    expect(violationsDeBalises('<p STYLE = "color:red">x</p>')).toHaveLength(1);
    expect(violationsDeBalises('<style>p{color:red}</style>')).toHaveLength(1);
    expect(violationsDeBalises('<svg><style>.a{fill:red}</style></svg>')).toHaveLength(1);
  });

  it('finds a quoted attribute value that contains a ">"', () => {
    expect(violationsDeBalises('<p title="a > b" onclick="x()">t</p>')).toHaveLength(1);
  });

  it.each([
    ['href', '<a href="javascript:void(0)">x</a>'],
    ['href, spaces and case', '<a href=" JaVa\tScRiPt:void(0)">x</a>'],
    ['href, entities', '<a href="&#106;avascript&colon;void(0)">x</a>'],
    ['xlink:href', '<svg><use xlink:href="javascript:x()"></use></svg>'],
    ['action', '<form action="javascript:x()"></form>'],
    ['formaction', '<button formaction="javascript:x()">x</button>'],
    ['src', '<iframe src="javascript:x()"></iframe>'],
  ])('refuses javascript: in %s', (_nom, html) => {
    expect(violationsDeBalises(html)).toHaveLength(1);
  });

  it.each([
    '<a href="data:text/html,<p>x">x</a>',
    '<img src="data:image/png;base64,AAAA" alt="" />',
    '<img srcset="data:image/png;base64,AAAA 1x" alt="" />',
    '<form action="data:text/html,x"></form>',
  ])('refuses data: everywhere (%s)', (html) => {
    expect(violationsDeBalises(html)).not.toEqual([]);
  });

  it.each([
    '<img src="https://example.org/a.png" alt="" />',
    '<img src="//example.org/a.png" alt="" />',
    '<img srcset="/a.png 1x, https://example.org/b.png 2x" alt="" />',
    '<video poster="https://example.org/p.png"></video>',
    '<form action="https://example.org/post"></form>',
    '<link rel="stylesheet" href="https://example.org/a.css" />',
    '<link rel="stylesheet" href="//example.org/a.css" />',
    '<iframe src="https://example.org/"></iframe>',
    '<a href="//example.org/x">x</a>',
    '<a href="https://example.org/x">x</a>',
    '<a href="http://github.com/LeraLam/boardwarden">x</a>',
    // The former address of the repository, and the organization that only reserves the name.
    '<a href="https://github.com/boardwarden/boardwarden">x</a>',
    '<a href="https://github.com/boardwarden">x</a>',
    '<a href="https://github.com/boardwardenX/y">x</a>',
    // Another repository of the same owner: the address resolves to /LeraLam/x.
    '<a href="https://github.com/LeraLam/boardwarden/../x">x</a>',
    '<a href="https://github.com/other/y">x</a>',
    '<a href="https://github.com/example-owner/boardwarden">x</a>',
    '<a href="https://github.com.example.org/boardwarden">x</a>',
    '<a href="https://www.npmjs.com/package/left-pad">x</a>',
    '<a href="https://www.npmjs.com/package/@other/core">x</a>',
    '<a href="https://boardwarden.leralam.ch/docs">x</a>',
    '<a href="mailto:a@example.org">x</a>',
    '<link rel="canonical" href="https://example.org/" />',
    '<link rel="icon" href="https://boardwarden.leralam.ch/icon.svg" />',
    '<img src="https://github.com/LeraLam/boardwarden/a.png" alt="" />',
  ])('refuses a foreign or unlisted address (%s)', (html) => {
    expect(violationsDeBalises(html)).not.toEqual([]);
  });

  it('names the page element in each violation', () => {
    expect(violationsDeBalises('<a href="javascript:x()">x</a>')[0]).toContain('<a');
  });
});

describe('violationsDeCss', () => {
  it('accepts local fonts, relative or from /_astro/', () => {
    const css =
      '@font-face{src:url(/_astro/a.woff2) format("woff2"),url("./b.woff") format("woff")}';
    expect(violationsDeCss(css)).toEqual([]);
  });

  it.each([
    'p{background:url(https://example.org/a.png)}',
    'p{background:url("//example.org/a.png")}',
    "p{background:url('data:image/png;base64,AAAA')}",
    '@import "https://example.org/a.css";',
    "@import url('//example.org/a.css');",
    '@import url(https://example.org/a.css);',
  ])('refuses %s', (css) => {
    expect(violationsDeCss(css)).not.toEqual([]);
  });
});

describe('violationsDeTexte', () => {
  it('accepts the allowed hosts, in any file', () => {
    const texte = `Sitemap: https://boardwarden.leralam.ch/sitemap.xml
      https://github.com/LeraLam/boardwarden https://github.com/LeraLam/boardwarden.git
      https://github.com/LeraLam/boardwarden/tree/main/examples
      https://www.npmjs.com/package/@boardwarden/core`;
    expect(violationsDeTexte(texte, false)).toEqual([]);
  });

  it('ignores namespace declarations', () => {
    expect(
      violationsDeTexte(
        '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink=\'http://www.w3.org/1999/xlink\'>',
        false,
      ),
    ).toEqual([]);
  });

  it.each([
    'see https://example.org/x',
    'see http://github.com/LeraLam/boardwarden',
    'see https://github.com/boardwarden/boardwarden',
    'see https://github.com/boardwarden',
    'see https://github.com/boardwardenX',
    'see https://github.com/LeraLam/boardwarden/../x',
    'see https://github.com/other/x',
    'see https://github.com/example-owner/boardwarden',
    'see https://www.npmjs.com/package/left-pad',
    'see https://boardwarden.leralam.example/x',
  ])('refuses %s', (texte) => {
    expect(violationsDeTexte(texte, false)).not.toEqual([]);
  });

  it('refuses a scheme-relative address only in data files', () => {
    expect(violationsDeTexte('{"icon": "//example.org/a.png"}', true)).not.toEqual([]);
    expect(violationsDeTexte('Sitemap: //example.org/s.xml', true)).not.toEqual([]);
    expect(violationsDeTexte('{"icon": "/a.png"}', true)).toEqual([]);
    expect(violationsDeTexte('const a = 1; // comment', false)).toEqual([]);
  });
});
