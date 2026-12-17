import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));

/** The public address of a repository file: an `llms.txt` link to a file starts with it. */
const PREFIX = 'https://github.com/LeraLam/boardwarden/blob/main/';

/** The documentation site: an `llms.txt` links it, and the API reference of its package there. */
const SITE = 'https://boardwarden.leralam.ch';

/**
 * The `llms.txt` of each package that ships one, its package directory, and what its links point
 * to, in order: a file of the repository, or a page of the documentation site.
 */
const LLMS: Record<string, { title: string; dir: string; links: string[] }> = {
  'packages/core/llms.txt': {
    title: '# @boardwarden/core',
    dir: 'core',
    links: [
      'packages/core/README.md',
      'packages/core/AGENTS.md',
      SITE,
      `${SITE}/reference/core`,
      'CHANGELOG.md',
    ],
  },
  'packages/server/llms.txt': {
    title: '# @boardwarden/server',
    dir: 'server',
    links: [
      'packages/server/README.md',
      'packages/server/AGENTS.md',
      'packages/core/AGENTS.md',
      'packages/store-jsonl/README.md',
      SITE,
      `${SITE}/reference/server`,
      'CHANGELOG.md',
    ],
  },
};

/** Whether a link points to the documentation site. */
const onSite = (url: string): boolean => url === SITE || url.startsWith(`${SITE}/`);

/** A file of the repository, with `\n` line ends. */
const read = (file: string): string =>
  readFileSync(join(root, file), 'utf8').replaceAll('\r\n', '\n');

/** An entry of a section: `- [name](url)`, then `: note` when it has one. */
const ENTRY = /^- \[([^\]]+)\]\(([^)\s]+)\)(?:: .+)?$/;

/**
 * Reads a file in the llmstxt.org format, or throws on the first line that does not belong: one H1
 * on the first line, a quote of one or more `> ` lines, then H2 sections that hold only entries.
 */
function parse(text: string): { title: string; summary: string[]; urls: string[] } {
  const lines = text.split('\n');
  const [title = ''] = lines;
  if (!/^# \S/.test(title)) throw new Error('line 1 must be the one H1, `# <name>`');
  const summary: string[] = [];
  const urls: string[] = [];
  let section: 'summary' | 'sections' = 'summary';
  let sections = 0;
  let sectionHasEntry = true;
  for (const [index, line] of lines.slice(1).entries()) {
    const where = `line ${String(index + 2)}`;
    if (line.trim() === '') continue;
    if (line.startsWith('# ')) throw new Error(`${where}: a second H1`);
    if (/^## \S/.test(line)) {
      if (!sectionHasEntry) throw new Error(`${where}: the previous section has no entry`);
      section = 'sections';
      sections++;
      sectionHasEntry = false;
    } else if (section === 'summary') {
      if (!line.startsWith('> ')) throw new Error(`${where}: expected the summary quote or an H2`);
      summary.push(line.slice(2));
    } else {
      const entry = ENTRY.exec(line);
      if (entry === null)
        throw new Error(`${where}: expected "- [name](url)" or "- [name](url): note"`);
      urls.push(entry[2] ?? '');
      sectionHasEntry = true;
    }
  }
  if (summary.length === 0) throw new Error('the H1 must be followed by a summary quote');
  if (sections === 0 || !sectionHasEntry) throw new Error('every H2 section needs an entry');
  return { title, summary, urls };
}

// Texts of its own, to check the checker: the parser reads a good one and refuses each bad one.
describe('the llms.txt parser', () => {
  const good =
    '# Name\n\n> Summary.\n\n## Docs\n\n- [A](https://example.org/a): note\n- [B](https://example.org/b)\n';

  it('reads a title, a summary and entries, with or without a note', () => {
    expect(parse(good)).toEqual({
      title: '# Name',
      summary: ['Summary.'],
      urls: ['https://example.org/a', 'https://example.org/b'],
    });
  });

  it.each([
    [
      'a missing H1',
      '> Summary.\n\n## Docs\n\n- [A](https://example.org/a)\n',
      /line 1 must be the one H1/,
    ],
    ['a second H1', `${good}\n# Other\n`, /a second H1/],
    [
      'a summary that is not a quote',
      '# Name\n\nSummary.\n\n## Docs\n\n- [A](https://example.org/a)\n',
      /expected the summary quote/,
    ],
    [
      'no summary',
      '# Name\n\n## Docs\n\n- [A](https://example.org/a)\n',
      /must be followed by a summary quote/,
    ],
    [
      'a line before the first H2',
      '# Name\n\n> Summary.\n\nMore text.\n\n## Docs\n\n- [A](https://example.org/a)\n',
      /expected the summary quote/,
    ],
    ['a line under an H2 that is no entry', `${good}\nA sentence.\n`, /expected "- \[name\]/],
    ['an entry without a link', `${good}\n- plain\n`, /expected "- \[name\]/],
    ['an H2 without entry', `${good}\n## Empty\n`, /every H2 section needs an entry/],
    ['no section', '# Name\n\n> Summary.\n', /every H2 section needs an entry/],
  ])('refuses %s', (_name, text, reason) => {
    expect(() => parse(text)).toThrow(reason);
  });
});

describe.each(Object.entries(LLMS))('%s', (file, { title, dir, links }) => {
  it('follows the llmstxt.org format: one H1 first, a quoted summary, then H2 sections of entries', () => {
    const parsed = parse(read(file));
    expect(parsed.title).toBe(title);
  });

  it('links to files of the public repository that exist, or to the documentation site', () => {
    const { urls } = parse(read(file));
    for (const url of urls.filter((candidate) => !onSite(candidate))) {
      expect(url.startsWith(PREFIX), `${url} does not start with ${PREFIX}`).toBe(true);
      const path = url.slice(PREFIX.length);
      expect(existsSync(join(root, path)), `${path} does not exist in the repository`).toBe(true);
    }
  });

  it('links the documentation site and the API reference of its package', () => {
    const { urls } = parse(read(file));
    expect(urls).toContain(SITE);
    expect(urls).toContain(`${SITE}/reference/${dir}`);
  });

  it('links exactly to the expected files and pages', () => {
    const { urls } = parse(read(file));
    expect(urls.map((url) => (onSite(url) ? url : url.slice(PREFIX.length)))).toEqual(links);
  });
});
