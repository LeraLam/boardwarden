import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));

/**
 * How to reach the people who enforce the code of conduct, in plain text on line 40 of
 * `CODE_OF_CONDUCT.md`. Changing it means writing it here and on that line. In double quotes: an
 * apostrophe may belong to an e-mail address, so a check for this exact address refuses one right
 * before it.
 */
// prettier-ignore
const CONDUCT_CONTACT = "contact@leralam.ch";

/** The line of `CODE_OF_CONDUCT.md` that names the contact, counted from 1. */
const CONTACT_LINE = 40;

/** Where the official text of the Contributor Covenant 2.1 asks for the contact. */
const COVENANT_CONTACT_PLACEHOLDER = '[INSERT CONTACT METHOD]';

/** SHA-256 of the official Markdown of the Contributor Covenant 2.1, placeholder included. */
const COVENANT_2_1_SHA256 = '977d781349351fd7c1f076e4c7dc7de2a05b40e12c773542c3815dd4ce7f37ba';

/** The only link to another GitHub owner in the seven files: the official covenant text cites it. */
const COVENANT_CREDIT = 'https://github.com/mozilla/diversity';

/** The security policy, as a link from an issue form or from the template chooser. */
const SECURITY_POLICY_URL = 'https://github.com/LeraLam/boardwarden/blob/main/SECURITY.md';

/** What a contributor reads before an issue or a pull request. */
const COMMUNITY_FILES = [
  'CONTRIBUTING.md',
  'SECURITY.md',
  'CODE_OF_CONDUCT.md',
  '.github/ISSUE_TEMPLATE/bug_report.yml',
  '.github/ISSUE_TEMPLATE/feature_request.yml',
  '.github/ISSUE_TEMPLATE/config.yml',
  '.github/PULL_REQUEST_TEMPLATE.md',
];

/** Every file the repository owes an outside contributor. */
const EXPECTED_FILES = ['README.md', 'LICENSE', 'CHANGELOG.md', ...COMMUNITY_FILES];

/** The public repository: the one GitHub repository the community files link to. */
const PUBLIC_REPOSITORY = 'LeraLam/boardwarden';

/**
 * A GitHub address, its owner (group 1) and its repository (group 2, if any); `docs.github.com`
 * and the like do not match.
 */
const GITHUB_ADDRESS = /(?<![\w.-])github\.com[/:]([\w.-]+)(?:\/([\w.-]+))?/gi;

/** An e-mail address. `@boardwarden/core@0.1.0` is none: its "domain" has no alphabetic suffix. */
const EMAIL_ADDRESS = /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}/g;

/** The text of a file of the repository, or `''` while it does not exist. */
function read(path: string): string {
  const fullPath = join(root, path);
  return existsSync(fullPath) ? readFileSync(fullPath, 'utf8') : '';
}

/** The lines of a file of the repository, none while it does not exist. */
function linesOf(path: string): string[] {
  const text = read(path);
  return text === '' ? [] : text.split('\n');
}

/** The lines under the `heading` line, up to the next `## ` heading. */
function section(lines: readonly string[], heading: string): string[] {
  const start = lines.indexOf(heading);
  if (start === -1) return [];
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  return lines.slice(start + 1, end === -1 ? undefined : end);
}

/** Whether `text` holds a Markdown link to `file`, written `](file)` or `](./file)`. */
function linksTo(text: string, file: string): boolean {
  return text.includes(`](${file})`) || text.includes(`](./${file})`);
}

/** The labels named on the `labels:` line of an issue form, without brackets or quotes. */
function labelsOf(lines: readonly string[]): string[] {
  const line = lines.find((candidate) => candidate.startsWith('labels:'));
  if (line === undefined) return [];
  return line
    .slice('labels:'.length)
    .replace(/[[\]]/g, '')
    .split(',')
    .map((label) => label.trim().replace(/^["']|["']$/g, ''))
    .filter((label) => label !== '');
}

/** The lines under the top-level `key` line of a YAML file, up to the next top-level key. */
function yamlBlock(lines: readonly string[], key: string): string[] {
  const start = lines.indexOf(key);
  if (start === -1) return [];
  const end = lines.findIndex((line, index) => index > start && /^[^\s#-]/.test(line));
  return lines.slice(start + 1, end === -1 ? undefined : end);
}

/** The value of each `url:` line of a YAML block, without quotes. */
function urlsOf(block: readonly string[]): string[] {
  return block
    .map((line) => line.trim().replace(/^-\s+/, ''))
    .filter((line) => line.startsWith('url:'))
    .map((line) =>
      line
        .slice('url:'.length)
        .trim()
        .replace(/^["']|["']$/g, ''),
    );
}

/**
 * The elements of the `body` of an issue form: each one runs from its `- type:` line to the next
 * one, the last one to the end of `body`.
 */
function formElements(lines: readonly string[]): string[][] {
  const elements: string[][] = [];
  for (const line of yamlBlock(lines, 'body:')) {
    if (line.trimStart().startsWith('- type:')) elements.push([line]);
    else elements.at(-1)?.push(line);
  }
  return elements;
}

/** The element of an issue form whose `id` is `id`, if there is one. */
function elementWithId(elements: readonly string[][], id: string): string[] | undefined {
  return elements.find((element) => element.some((line) => line.trim() === `id: ${id}`));
}

/** Whether an element of an issue form must be filled in. */
function isRequired(element: readonly string[]): boolean {
  return element.some((line) => line.trim() === 'required: true');
}

describe('community files', () => {
  it.each(EXPECTED_FILES)('has %s', (path) => {
    expect(existsSync(join(root, path)), `${path} exists`).toBe(true);
  });

  it('links to no GitHub repository but the public one', () => {
    const foreign = COMMUNITY_FILES.flatMap((path) => {
      const text =
        path === 'CODE_OF_CONDUCT.md' ? read(path).replaceAll(COVENANT_CREDIT, '') : read(path);
      return [...text.matchAll(GITHUB_ADDRESS)]
        .filter(
          ([, owner, repository]) =>
            `${owner ?? ''}/${(repository ?? '').replace(/\.git$/, '')}` !== PUBLIC_REPOSITORY,
        )
        .map((match) => `${path}: ${match[0]}`);
    });

    expect(foreign).toEqual([]);
  });

  it('names the public repository nowhere by its former address', () => {
    for (const path of EXPECTED_FILES) {
      expect(read(path), path).not.toMatch(/github\.com[/:]boardwarden\//i);
    }
  });

  it('holds no e-mail address but the conduct contact', () => {
    const addresses = COMMUNITY_FILES.flatMap((path) => {
      const text =
        path === 'CODE_OF_CONDUCT.md' ? read(path).replaceAll(CONDUCT_CONTACT, '') : read(path);
      return [...text.matchAll(EMAIL_ADDRESS)].map((match) => `${path}: ${match[0]}`);
    });

    expect(addresses).toEqual([]);
  });
});

describe('CONTRIBUTING.md', () => {
  const text = read('CONTRIBUTING.md');

  it('repeats the docker run line of the Development section of README.md, as is', () => {
    const dockerLine = section(linesOf('README.md'), '## Development').find((line) =>
      line.startsWith('docker run '),
    );

    expect(dockerLine, 'the docker run line of README.md').toBeDefined();
    expect(text).toContain(dockerLine);
  });

  it.each([
    'npm run check',
    'npm run pack:check',
    'npm run docs:check',
    'Conventional Commits',
    '## [Unreleased]',
  ])('names %s', (expected) => {
    expect(text).toContain(expected);
  });

  it('names the MIT license', () => {
    expect(text).toMatch(/\bMIT\b/);
  });

  it.each(['LICENSE', 'SECURITY.md'])('links to %s', (file) => {
    expect(linksTo(text, file), `a Markdown link to ${file}`).toBe(true);
  });

  it('asks for no sign-off', () => {
    expect(text).not.toContain('Signed-off-by');
  });
});

describe('SECURITY.md', () => {
  const text = read('SECURITY.md');

  it.each([
    'https://github.com/LeraLam/boardwarden/security',
    'Report a vulnerability',
    '0.1.x',
    '7 days',
  ])('names %s', (expected) => {
    expect(text).toContain(expected);
  });
});

describe('.github/PULL_REQUEST_TEMPLATE.md', () => {
  const text = read('.github/PULL_REQUEST_TEMPLATE.md');

  it.each(['Closes #', 'CHANGELOG.md'])('names %s', (expected) => {
    expect(text).toContain(expected);
  });

  it('asks for a description, the tests, the changelog line, then the issue closed', () => {
    const outline = text
      .split('\n')
      .filter((line) => line.startsWith('## ') || line.startsWith('Closes #'));

    expect(outline).toEqual(['## Description', '## Tests', '## Changelog', 'Closes #']);
  });
});

describe('.github/ISSUE_TEMPLATE/config.yml', () => {
  const lines = linesOf('.github/ISSUE_TEMPLATE/config.yml');

  it('offers no blank issue', () => {
    expect(lines).toContain('blank_issues_enabled: false');
  });

  it('links to the security policy among its contact links', () => {
    expect(urlsOf(yamlBlock(lines, 'contact_links:'))).toContain(SECURITY_POLICY_URL);
  });
});

describe.each([
  ['.github/ISSUE_TEMPLATE/bug_report.yml', 'bug'],
  ['.github/ISSUE_TEMPLATE/feature_request.yml', 'enhancement'],
])('%s', (path, label) => {
  const lines = linesOf(path);

  it.each(['name:', 'description:', 'body:'])('has a top-level %s', (key) => {
    expect(lines.some((line) => line.startsWith(key))).toBe(true);
  });

  it(`labels a new issue ${label}, and only ${label}`, () => {
    expect(labelsOf(lines)).toEqual([label]);
  });
});

describe('.github/ISSUE_TEMPLATE/bug_report.yml', () => {
  const elements = formElements(linesOf('.github/ISSUE_TEMPLATE/bug_report.yml'));

  it('opens with a note that sends vulnerabilities to the security policy', () => {
    const first = elements[0] ?? [];

    expect(first[0]?.trim()).toBe('- type: markdown');
    expect(first.join('\n')).toContain(SECURITY_POLICY_URL);
  });

  it.each(['packages', 'node', 'reproduction', 'expected', 'actual'])('requires %s', (id) => {
    const element = elementWithId(elements, id);

    expect(element, `the element with id ${id}`).toBeDefined();
    expect(isRequired(element ?? []), `${id} is required`).toBe(true);
  });
});

describe('.github/ISSUE_TEMPLATE/feature_request.yml', () => {
  const elements = formElements(linesOf('.github/ISSUE_TEMPLATE/feature_request.yml'));

  it('requires problem', () => {
    const element = elementWithId(elements, 'problem');

    expect(element, 'the element with id problem').toBeDefined();
    expect(isRequired(element ?? []), 'problem is required').toBe(true);
  });

  it.each(['proposal', 'alternatives'])('asks for %s, without requiring it', (id) => {
    const element = elementWithId(elements, id);

    expect(element, `the element with id ${id}`).toBeDefined();
    expect(isRequired(element ?? []), `${id} is optional`).toBe(false);
  });
});

describe('CODE_OF_CONDUCT.md', () => {
  const text = read('CODE_OF_CONDUCT.md');

  it(`names the conduct contact once, on line ${String(CONTACT_LINE)}`, () => {
    expect(text.split(CONDUCT_CONTACT).length - 1, 'occurrences of the contact').toBe(1);
    expect(text.split('\n')[CONTACT_LINE - 1]).toContain(CONDUCT_CONTACT);
  });

  it('is the Contributor Covenant 2.1, byte for byte, but for its contact', () => {
    const official = text.replace(CONDUCT_CONTACT, () => COVENANT_CONTACT_PLACEHOLDER);

    expect(createHash('sha256').update(official).digest('hex')).toBe(COVENANT_2_1_SHA256);
  });
});
