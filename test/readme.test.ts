import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { connect } from '@boardwarden/client';
import type * as ClientModule from '@boardwarden/client';
import ts from 'typescript';
import { beforeAll, describe, expect, it, vi } from 'vitest';

// The root README example connects with this `connect`: the test reads what its clients received.
vi.mock('@boardwarden/client', async (importOriginal) => {
  const actual = await importOriginal<typeof ClientModule>();
  return { ...actual, connect: vi.fn(actual.connect) };
});

const root = fileURLToPath(new URL('..', import.meta.url));

/** A file of the repository, with `\n` line ends. */
const read = (file: string): string =>
  readFileSync(join(root, file), 'utf8').replaceAll('\r\n', '\n');

const packageDirs = readdirSync(join(root, 'packages'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map(({ name }) => name);

/** The READMEs whose blocks are checked: the root one and the one of each package. */
const PACKAGE_READMES = packageDirs.map((dir) => `packages/${dir}/README.md`);
const READMES = ['README.md', ...PACKAGE_READMES];

/** The agent guides of the two packages that ship one: their blocks are checked like a README's. */
const AGENTS = ['packages/core/AGENTS.md', 'packages/server/AGENTS.md'];

/** The game of the core's guide, word for word: it is also a test of its own, so it is run. */
const AGENTS_GAME = 'test/agents/core-game.test.ts';

/** The example of the root README, word for word: the test below runs it. */
const EXAMPLE = 'test/readme/example.ts';

/** The documentation site: every package README links it, and the API reference of its package. */
const SITE = 'https://boardwarden.leralam.ch';

/** Languages that look like TypeScript or JavaScript but that the test would not compile. */
const UNCHECKED = new Set(['tsx', 'mts', 'cts', 'js', 'javascript', 'jsx', 'mjs', 'cjs']);

/** A TypeScript block of a README. */
interface Block {
  /** The README, relative to the repository root. */
  readonly file: string;
  /** The README line of the first line of code (the one after the opening fence), from 1. */
  readonly line: number;
  /** The lines of code. */
  readonly code: readonly string[];
  /** A fragment's preamble: its lines, and the README line of the first one. */
  readonly preamble?: { readonly line: number; readonly code: readonly string[] };
}

/**
 * Reads the `ts` blocks of a Markdown text, quoted ones included. A block whose previous non-blank
 * line ends a fragment marker is a fragment: the marker is either `<!-- fragment -->`, or a line
 * `<!-- fragment`, the lines of the preamble (what the fragment uses but does not declare), then a
 * line `-->`. The preamble is compiled just before the block. A marker that no `ts` block follows,
 * and a block in a language that looks like TypeScript but is not `ts`, are problems.
 */
function extractBlocks(markdown: string, file: string): { blocks: Block[]; problems: string[] } {
  const lines = markdown.split('\n');
  const blocks: Block[] = [];
  const problems: string[] = [];
  let pending: { marker: number; line: number; code: string[] } | undefined;
  const alone = (marker: number): string =>
    `${file}:${String(marker)}: a fragment marker must come just before a ts block`;

  for (let i = 0; i < lines.length; i++) {
    const text = lines[i] ?? '';
    if (text.trim() === '') continue;
    const fence = /^([ \t>]*)(`{3,}|~{3,})(.*)$/.exec(text);
    if (fence !== null) {
      const [, prefix = '', marks = '', rest = ''] = fence;
      const closing = new RegExp(`^[ \\t>]*${marks[0] ?? '`'}{${String(marks.length)},}\\s*$`);
      let end = i + 1;
      while (end < lines.length && !closing.test(lines[end] ?? '')) end++;
      const info = (rest.trim().split(/\s/)[0] ?? '').toLowerCase();
      if (info === 'ts' || info === 'typescript') {
        const code = lines
          .slice(i + 1, end)
          .map((line) =>
            line.startsWith(prefix) ? line.slice(prefix.length) : line.replace(/^[ \t>]*/, ''),
          );
        blocks.push({
          file,
          line: i + 2,
          code,
          ...(pending === undefined
            ? {}
            : { preamble: { line: pending.line, code: pending.code } }),
        });
      } else {
        if (pending !== undefined) problems.push(alone(pending.marker));
        if (UNCHECKED.has(info)) {
          problems.push(`${file}:${String(i + 1)}: a ${info} block is not checked: write it as ts`);
        }
      }
      pending = undefined;
      i = end;
      continue;
    }
    if (pending !== undefined) problems.push(alone(pending.marker));
    pending = undefined;
    if (text.trim() === '<!-- fragment -->') {
      pending = { marker: i + 1, line: i + 2, code: [] };
    } else if (text.trim() === '<!-- fragment') {
      let end = i + 1;
      while (end < lines.length && lines[end]?.trim() !== '-->') end++;
      pending = { marker: i + 1, line: i + 2, code: lines.slice(i + 1, end) };
      i = end;
    }
  }
  if (pending !== undefined) problems.push(alone(pending.marker));
  return { blocks, problems };
}

/**
 * What would hide a block's errors from the compiler: a `@ts-` directive anywhere, an `any` in a
 * preamble.
 */
function hiding(block: Block): string[] {
  const check = (lines: readonly string[], first: number, preamble: boolean): string[] =>
    lines.flatMap((text, i) => {
      const where = `${block.file}:${String(first + i)}`;
      return [
        ...(/@ts-(?:nocheck|ignore|expect-error)\b/.test(text)
          ? [`${where}: no @ts- directive in a README block: it hides errors`]
          : []),
        ...(preamble && /(?::|<|,|\bas)\s*any\b/.test(text)
          ? [`${where}: no any in a preamble: it hides the fragment's errors`]
          : []),
      ];
    });
  return [
    ...(block.preamble === undefined ? [] : check(block.preamble.code, block.preamble.line, true)),
    ...check(block.code, block.line, false),
  ];
}

/**
 * Compiles each block as a module of its own, as if it were a file of `test/readme/` (where
 * `./game.js` is a game definition), with the options of `test/tsconfig.json`. Returns the errors
 * of each block, as `<README>:<line>: TS<code>: <message>`, and the errors that belong to no block.
 */
function compile(blocks: readonly Block[]): { errors: Map<Block, string[]>; global: string[] } {
  const config = ts.getParsedCommandLineOfConfigFile(
    join(root, 'test', 'tsconfig.json'),
    undefined,
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
        throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
      },
    },
  );
  if (config === undefined) throw new Error('test/tsconfig.json cannot be read');
  // Every block is a module, even one without import or export: no block sees another's names.
  const options = {
    ...config.options,
    noEmit: true,
    moduleDetection: ts.ModuleDetectionKind.Force,
  };

  const sources = new Map<string, { block: Block; text: string }>();
  for (const block of blocks) {
    const name = `${block.file.replace(/[^A-Za-z0-9]+/g, '-')}-${String(block.line)}.ts`;
    const path = join(root, 'test', 'readme', name).split(sep).join('/');
    sources.set(path, { block, text: [...(block.preamble?.code ?? []), ...block.code].join('\n') });
  }
  const source = (name: string): { block: Block; text: string } | undefined =>
    sources.get(name.replaceAll('\\', '/'));

  const host = ts.createCompilerHost(options, true);
  const fileExists = host.fileExists.bind(host);
  const readFile = host.readFile.bind(host);
  const getSourceFile = host.getSourceFile.bind(host);
  host.fileExists = (name) => source(name) !== undefined || fileExists(name);
  host.readFile = (name) => source(name)?.text ?? readFile(name);
  host.getSourceFile = (name, version, onError, create) => {
    const found = source(name);
    return found === undefined
      ? getSourceFile(name, version, onError, create)
      : ts.createSourceFile(name, found.text, version, true);
  };
  const program = ts.createProgram({ rootNames: [...sources.keys()], options, host });
  const message = (diagnostic: ts.Diagnostic): string =>
    `TS${String(diagnostic.code)}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`;

  const errors = new Map<Block, string[]>();
  for (const [path, { block }] of sources) {
    const sourceFile = program.getSourceFile(path);
    if (sourceFile === undefined) throw new Error(`${path} was not compiled`);
    const preambleLines = block.preamble?.code.length ?? 0;
    const where = (start: number | undefined): string => {
      const { line } = sourceFile.getLineAndCharacterOfPosition(start ?? 0);
      const readmeLine =
        block.preamble !== undefined && line < preambleLines
          ? block.preamble.line + line
          : block.line + line - preambleLines;
      return `${block.file}:${String(readmeLine)}`;
    };
    errors.set(block, [
      ...hiding(block),
      ...[
        ...program.getSyntacticDiagnostics(sourceFile),
        ...program.getSemanticDiagnostics(sourceFile),
      ].map((diagnostic) => `${where(diagnostic.start)}: ${message(diagnostic)}`),
    ]);
  }
  const global = [...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics()].map(
    message,
  );
  return { errors, global };
}

/**
 * A Markdown text without its `## <title>` section (headings inside code blocks do not count), or
 * `undefined` when it has no such section.
 */
function withoutSection(markdown: string, title: string): string | undefined {
  let inCode = false;
  let inside = false;
  let found = false;
  const kept: string[] = [];
  for (const line of markdown.split('\n')) {
    if (/^[ \t>]*(`{3,}|~{3,})/.test(line)) inCode = !inCode;
    else if (!inCode && line.startsWith('## ')) {
      inside = line.trim() === `## ${title}`;
      found ||= inside;
    }
    if (!inside) kept.push(line);
  }
  return found ? kept.join('\n') : undefined;
}

/** The paragraphs of a Markdown text: the runs of lines between blank lines. */
const paragraphs = (markdown: string): string[] => markdown.split(/\n\s*\n/);

/**
 * The lines of the `## <title>` section of a Markdown text, without its heading, up to the next
 * `## ` heading (headings inside code blocks do not count), or `undefined` when it has none.
 */
function sectionLines(markdown: string, title: string): string[] | undefined {
  let inCode = false;
  let inside = false;
  let found = false;
  const lines: string[] = [];
  for (const line of markdown.split('\n')) {
    if (/^[ \t>]*(`{3,}|~{3,})/.test(line)) inCode = !inCode;
    else if (!inCode && line.startsWith('## ')) {
      inside = line.trim() === `## ${title}`;
      found ||= inside;
      continue;
    }
    if (inside) lines.push(line);
  }
  return found ? lines : undefined;
}

/** A Markdown text up to its first `## ` heading (headings inside code blocks do not count). */
function lead(markdown: string): string {
  let inCode = false;
  const lines: string[] = [];
  for (const line of markdown.split('\n')) {
    if (/^[ \t>]*(`{3,}|~{3,})/.test(line)) inCode = !inCode;
    else if (!inCode && line.startsWith('## ')) break;
    lines.push(line);
  }
  return lines.join('\n');
}

/**
 * A sentence that says history requests are not sent, with `history` in backticks or not: a
 * negation, a verb of sending or asking, then history, all in one sentence; or "sends no history";
 * or "no history ... is sent"; or, in the passive, "history ... are never (or not) sent". A
 * sentence that only says which methods do not send one ("No method of `Client` sends ...") is
 * not a denial.
 */
const HISTORY_DENIAL =
  /\b(?:does not|doesn't|do not|don't|never|will not|won't|cannot|can't)\s+(?:\w+\s+)?(?:send|ask|request)s?\b[^.]*\bhistory\b|\bsends\s+no\s+`?history\b|\bno\s+`?history`?\s+\w+\s+(?:is|are)\s+sent\b|\bhistory\b[^.]*\b(?:is|are)\s+(?:never|not)\s+sent\b/i;

/** The lines of a Markdown text, outside code blocks, that deny sending `history` requests. */
function historyDenials(markdown: string, file: string): string[] {
  let inCode = false;
  return markdown.split('\n').flatMap((text, i) => {
    if (/^[ \t>]*(`{3,}|~{3,})/.test(text)) {
      inCode = !inCode;
      return [];
    }
    return !inCode && HISTORY_DENIAL.test(text) ? [`${file}:${String(i + 1)}: ${text}`] : [];
  });
}

/** The `type` of each message a source sends as `<socket>.send(JSON.stringify({ type: '…' }))`. */
function sentTypes(code: string): string[] {
  const source = ts.createSourceFile('source.ts', code, ts.ScriptTarget.Latest, true);
  const types: string[] = [];
  /** The object literal `{ ... }` of `<x>.send(JSON.stringify({ ... }))`, if the node is one. */
  const sentLiteral = (node: ts.Node): ts.ObjectLiteralExpression | undefined => {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    if (node.expression.name.text !== 'send') return;
    const [json] = node.arguments;
    if (json === undefined || !ts.isCallExpression(json)) return;
    if (json.expression.getText(source) !== 'JSON.stringify') return;
    const [message] = json.arguments;
    return message !== undefined && ts.isObjectLiteralExpression(message) ? message : undefined;
  };
  const visit = (node: ts.Node): void => {
    for (const property of sentLiteral(node)?.properties ?? []) {
      if (
        ts.isPropertyAssignment(property) &&
        ts.isIdentifier(property.name) &&
        property.name.text === 'type' &&
        ts.isStringLiteral(property.initializer)
      )
        types.push(property.initializer.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return types;
}

/** How many TCP servers and sockets the process holds open. */
const openTcp = (): number =>
  process
    .getActiveResourcesInfo()
    .filter((name) => name === 'TCPServerWrap' || name === 'TCPSocketWrap').length;

// A README of its own, to check the checker: blocks and fragments with errors, a fragment with a
// one-line marker, a quoted block that hides its error, a preamble that hides one with `any`, a js
// block, a block in another language, a marker with no block.
const FIXTURE = [
  '# Fixture', // 1
  '',
  '```ts',
  "const answer: number = 'forty-two';", // 4
  '```',
  '',
  '<!-- fragment',
  'declare const answer: number;', // 8
  'declare const later: Missing;', // 9
  '-->',
  '',
  '```ts',
  'const doubled: string = answer * 2;', // 13
  '```',
  '',
  '<!-- fragment -->', // 16
  '',
  '```TS',
  'const ok = 1;', // 19
  'const wrong: string = ok;', // 20
  '```',
  '',
  '> ```ts',
  '> // @ts-nocheck', // 24
  "> const hidden: number = 'x';",
  '> ```',
  '',
  '<!-- fragment',
  'declare const loose: any;', // 29
  '-->',
  '',
  '```ts',
  'loose.anything();', // 33
  '```',
  '',
  '```js', // 36
  'const notChecked = 1;',
  '```',
  '',
  '```sh',
  'echo not TypeScript',
  '```',
  '',
  '<!-- fragment -->', // 44
  '',
  'Text where a block should be.',
  '',
].join('\n');

const fixture = extractBlocks(FIXTURE, 'fixture.md');
const extracted = [...READMES, ...AGENTS].map((file) => extractBlocks(read(file), file));
const blocks = extracted.flatMap(({ blocks }) => blocks);

describe('the TypeScript blocks of the READMEs', () => {
  let compiled: ReturnType<typeof compile>;
  beforeAll(() => {
    compiled = compile([...fixture.blocks, ...blocks]);
  }, 120_000);

  it('are found with their line and their fragment preamble, quoted ones too', () => {
    expect(fixture.blocks).toEqual([
      { file: 'fixture.md', line: 4, code: ["const answer: number = 'forty-two';"] },
      {
        file: 'fixture.md',
        line: 13,
        code: ['const doubled: string = answer * 2;'],
        preamble: {
          line: 8,
          code: ['declare const answer: number;', 'declare const later: Missing;'],
        },
      },
      {
        file: 'fixture.md',
        line: 19,
        code: ['const ok = 1;', 'const wrong: string = ok;'],
        preamble: { line: 17, code: [] },
      },
      {
        file: 'fixture.md',
        line: 24,
        code: ['// @ts-nocheck', "const hidden: number = 'x';"],
      },
      {
        file: 'fixture.md',
        line: 33,
        code: ['loose.anything();'],
        preamble: { line: 29, code: ['declare const loose: any;'] },
      },
    ]);
    expect(fixture.problems).toEqual([
      'fixture.md:36: a js block is not checked: write it as ts',
      'fixture.md:44: a fragment marker must come just before a ts block',
    ]);
  });

  it('report an error with the README and the line where it is', () => {
    // Error codes, not messages: the wording of TypeScript may change from one version to another.
    expect(fixture.blocks.map((block) => compiled.errors.get(block))).toEqual([
      [expect.stringMatching(/^fixture\.md:4: TS2322: /)],
      [
        expect.stringMatching(/^fixture\.md:9: TS2304: /),
        expect.stringMatching(/^fixture\.md:13: TS2322: /),
      ],
      [expect.stringMatching(/^fixture\.md:20: TS2322: /)],
      ['fixture.md:24: no @ts- directive in a README block: it hides errors'],
      ["fixture.md:29: no any in a preamble: it hides the fragment's errors"],
    ]);
  });

  it('are found in each README that has an example', () => {
    expect([...new Set(blocks.map(({ file }) => file))]).toEqual(
      expect.arrayContaining([
        'README.md',
        'packages/client/README.md',
        'packages/core/README.md',
        'packages/server/README.md',
        'packages/three/README.md',
        ...AGENTS,
      ]),
    );
  });

  it('include the "Testing your game" block of @boardwarden/server', () => {
    const lines = read('packages/server/README.md').split('\n');
    const sections = blocks
      .filter(({ file }) => file === 'packages/server/README.md')
      .map(({ line }) => lines.slice(0, line).findLast((text) => text.startsWith('## ')));
    expect(sections).toContain('## Testing your game');
  });

  it('are all ts blocks, and no fragment marker is left without its block', () => {
    expect(extracted.flatMap(({ problems }) => problems)).toEqual([]);
  });

  it('compile without a global error', () => {
    expect(compiled.global).toEqual([]);
  });

  for (const block of blocks) {
    it(`${block.file}:${String(block.line)} compiles`, () => {
      expect(compiled.errors.get(block)).toEqual([]);
    });
  }
});

describe('the root README', () => {
  it('shows the example word for word', () => {
    expect(read('README.md')).toContain(`\`\`\`ts\n${read(EXAMPLE)}\`\`\`\n`);
  });

  it('would see a server left open', async () => {
    const before = openTcp();
    const server = createServer().listen(0, '127.0.0.1');
    await once(server, 'listening');
    expect(openTcp()).toBe(before + 1);
    server.close();
    await vi.waitFor(
      () => {
        expect(openTcp()).toBe(before);
      },
      { timeout: 5_000 },
    );
  });

  it('runs the example: a whole match through a local server, then everything stops', async () => {
    const before = openTcp();
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await import('./readme/example.js');
      const clients = await Promise.all(
        vi
          .mocked(connect)
          .mock.results.flatMap((result) => (result.type === 'return' ? [result.value] : [])),
      );
      expect(clients.length).toBeGreaterThan(0);
      for (const client of clients) {
        // Each seat received, from the server, the end of a match where moves were played.
        expect(client.state?.result).toMatchObject({ status: 'over' });
        expect(client.state?.version).toBeGreaterThan(0);
      }
      // What the example prints is the result its players received, as its comment shows it.
      expect(log).toHaveBeenCalledWith(clients[0]?.state?.result);
      const shown = /console\.log\(.*\); \/\/ (.+)$/m.exec(read(EXAMPLE))?.[1];
      expect(shown).toBe(inspect(clients[0]?.state?.result));
    } finally {
      log.mockRestore();
    }
    // Servers, client connections and the HTTP connection of `createRoom` are all closed.
    await vi.waitFor(
      () => {
        expect(openTcp()).toBe(before);
      },
      { timeout: 5_000 },
    );
  }, 30_000);

  it('installs every package the example imports, in one npm install line', () => {
    const imported = [
      ...read(EXAMPLE).matchAll(/['"](@boardwarden\/[a-z-]+)(?:\/[a-z-]+)?['"]/g),
    ].map(([, name]) => name);
    const install = read('README.md')
      .split('\n')
      .filter((line) => line.startsWith('npm install '));
    expect(imported.length).toBeGreaterThan(0);
    expect(install).toHaveLength(1);
    expect(install[0]?.split(/\s+/)).toEqual(expect.arrayContaining(imported));
  });

  it('has one row per package in its table, each with a description', () => {
    const rows = read('README.md')
      .split('\n')
      .filter((line) => line.startsWith('| [`@boardwarden/'));
    expect(rows).toHaveLength(packageDirs.length);
    for (const dir of packageDirs) {
      const { name } = JSON.parse(read(`packages/${dir}/package.json`)) as { name: string };
      const link = `| [\`${name}\`](packages/${dir}/README.md)`;
      const row = rows.filter((candidate) => candidate.startsWith(link));
      expect(row).toHaveLength(1);
      expect(row[0]?.slice(link.length)).toMatch(/^ *\| *[^ |][^|]*\|$/);
    }
  });

  it('links the documentation site right under its first paragraph', () => {
    const [, , link] = paragraphs(read('README.md'));
    expect(link).toContain('(https://boardwarden.leralam.ch)');
  });

  it('warns that a 0.x minor version may break the API, a patch never does, and links the changelog', () => {
    const warning = paragraphs(read('README.md')).find((paragraph) => paragraph.includes('0.x'));
    expect(warning).toMatch(/\bminor\b[^;]*\bmay break\b/);
    expect(warning).toMatch(/\bpatch\b[^;]*\bnever\b/);
    expect(warning).toContain('[CHANGELOG.md](CHANGELOG.md)');
  });
});

describe('the README of the repository, the READMEs and the llms.txt of @boardwarden/core and @boardwarden/server', () => {
  // npm, search engines and coding agents read the first paragraph: it names what the library is for.
  it.each([
    'README.md',
    'packages/core/README.md',
    'packages/server/README.md',
    'packages/core/llms.txt',
    'packages/server/llms.txt',
  ])(
    '%s says, in the paragraph after its title, that it is for board games and party games online',
    (file) => {
      const [title, first] = paragraphs(read(file));
      expect(title, `${file} opens with its title alone`).toMatch(/^# [^\n]+$/);
      expect(first).toContain('board games and party games online');
    },
  );
});

describe('the README of each package', () => {
  it.each(PACKAGE_READMES)('%s says 0.x is unstable, outside its Install section', (file) => {
    const outside = withoutSection(read(file), 'Install');
    expect(outside, `${file} has no "## Install" section`).toBeDefined();
    expect(outside).toContain('0.x: unstable');
  });

  // npm shows the README of a version for good: a developer who arrives there finds the site in one
  // click, and the page of the package in its API reference.
  it.each(packageDirs)(
    'of packages/%s links the documentation site and the API reference of its package, before its first section',
    (dir) => {
      const head = lead(read(`packages/${dir}/README.md`));
      expect(head).toContain(`(${SITE})`);
      expect(head).toContain(`(${SITE}/reference/${dir})`);
    },
  );

  it.each(['core', 'server'])(
    'of @boardwarden/%s points agents to the AGENTS.md and llms.txt of its archive, outside its Install section',
    (name) => {
      const outside = withoutSection(read(`packages/${name}/README.md`), 'Install');
      expect(outside).toContain(`node_modules/@boardwarden/${name}/AGENTS.md`);
      expect(outside).toContain(`node_modules/@boardwarden/${name}/llms.txt`);
    },
  );

  it('of @boardwarden/three opens with an experimental banner', () => {
    const [title, banner] = paragraphs(read('packages/three/README.md'));
    expect(title).toBe('# @boardwarden/three');
    expect(banner).toMatch(/experimental/i);
  });
});

describe('every README', () => {
  // Decision records and specs are not published: a README states the rule itself. Private project
  // names are not listed here, since this file is published with the repository.
  it('states its rules instead of citing a decision record or a spec', () => {
    const pattern = /\bADR[\s_-]?\d{4}\b|\bspec[\s_-]?\d/i;
    const hits = [...READMES, ...AGENTS].flatMap((file) =>
      read(file)
        .split('\n')
        .flatMap((text, i) => (pattern.test(text) ? [`${file}:${String(i + 1)}: ${text}`] : [])),
    );
    expect(hits).toEqual([]);
  });
});

describe('the agent guides of @boardwarden/core and @boardwarden/server', () => {
  const NAMES: Record<string, string> = {
    'packages/core/AGENTS.md': '@boardwarden/core',
    'packages/server/AGENTS.md': '@boardwarden/server',
  };

  it('shows the executed game of the core word for word, as a complete block', () => {
    const guide = read('packages/core/AGENTS.md');
    expect(guide).toContain(`\`\`\`ts\n${read(AGENTS_GAME)}\`\`\`\n`);
    const game = extractBlocks(guide, 'packages/core/AGENTS.md').blocks.filter(
      ({ code }) => `${code.join('\n')}\n` === read(AGENTS_GAME),
    );
    expect(game).toHaveLength(1);
    expect(game[0]?.preamble).toBeUndefined();
  });

  it.each(AGENTS)('%s has the npm install line of its package README, and no other', (file) => {
    const readme = file.replace('AGENTS.md', 'README.md');
    const install = (sectionLines(read(readme), 'Install') ?? []).filter((line) =>
      line.startsWith('npm install '),
    );
    expect(install, `${readme} has one npm install line in its Install section`).toHaveLength(1);
    const own = read(file)
      .split('\n')
      .filter((line) => line.startsWith('npm install '));
    expect(own).toEqual(install);
  });

  it.each(AGENTS)('%s has at most 200 lines, and says who it is for', (file) => {
    const text = read(file);
    expect(text.split('\n').length - 1).toBeLessThanOrEqual(200);
    const [title, audience] = paragraphs(text);
    expect(title).toBe(`# ${NAMES[file] ?? ''}`);
    expect(audience).toMatch(/^This file is for coding agents that /);
    expect(audience).toContain(NAMES[file] ?? '');
  });

  it('of @boardwarden/core names defineGame and the eleven functions of the contract', () => {
    const guide = read('packages/core/AGENTS.md');
    for (const name of [
      'defineGame',
      'setup',
      'awaiting',
      'legalActions',
      'apply',
      'defaultAction',
      'viewFor',
      'result',
      'parseOptions',
      'isUndoable',
      'scramble',
      'rngOf',
    ]) {
      expect(guide, name).toMatch(new RegExp(`\\b${name}\\b`));
    }
  });
});

describe('the README and the agent guide of @boardwarden/server', () => {
  // The options of simulateMatch, as its SimulationOptions interface declares them.
  const source = ts.createSourceFile(
    'simulate.ts',
    read('packages/server/src/testing/simulate.ts'),
    ts.ScriptTarget.Latest,
  );
  const options = source.statements
    .filter(ts.isInterfaceDeclaration)
    .filter((declaration) => declaration.name.text === 'SimulationOptions')
    .flatMap((declaration) => declaration.members)
    .flatMap((member) =>
      member.name !== undefined && ts.isIdentifier(member.name) ? [member.name.text] : [],
    );

  it('read the options of simulateMatch', () => {
    expect(options).toEqual(expect.arrayContaining(['seats', 'seed', 'botSeed', 'storage']));
  });

  it.each(['packages/server/README.md', 'packages/server/AGENTS.md'])(
    '%s names every option of simulateMatch',
    (file) => {
      const line = read(file)
        .split('\n')
        .find((text) => text.startsWith('- `simulateMatch(game, options)`'));
      expect(line, `${file} presents simulateMatch in a list item`).toBeDefined();
      const listed = line?.slice(line.indexOf('Options: ')) ?? '';
      expect(options.filter((option) => !listed.includes(`\`${option}\``))).toEqual([]);
    },
  );
});

// Sentences of its own, to check the checker: it finds each denial and leaves the true sentences.
describe('the search for a sentence that denies the history requests', () => {
  it.each([
    'This version does not send `history` requests.',
    'The client never sends a `history` request.',
    "It doesn't ask for the `history` pages.",
    'The client sends no `history` request.',
    'No `history` request is sent.',
    '`history` requests are never sent by this version.',
    'History requests are not sent.',
    'The client sends no history requests.',
  ])('finds "%s"', (sentence) => {
    expect(historyDenials(`# Fixture\n\n${sentence}\n`, 'fixture.md')).toEqual([
      `fixture.md:3: ${sentence}`,
    ]);
  });

  it.each([
    'No method of `Client` sends a `history` request.',
    'Once the seat is back, the client reads the `history` pages after `since` one at a time.',
    'The first page of the history is sent by the server.',
    'A `history` request is sent only after a reconnection.',
    '```ts\n// This version does not send `history` requests.\n```',
  ])('leaves "%s"', (text) => {
    expect(historyDenials(`# Fixture\n\n${text}\n`, 'fixture.md')).toEqual([]);
  });
});

// The README of a published version cannot be fixed: it must not deny what the client does.
describe('the history requests of @boardwarden/client', () => {
  it('are found in the code of the client, which sends some', () => {
    expect(sentTypes("ws.send(JSON.stringify({ type: 'leave' }));")).toEqual(['leave']);
    expect(sentTypes('socket.send(JSON.stringify(hello));')).toEqual([]);
    expect(sentTypes(read('packages/client/src/index.ts'))).toContain('history');
  });

  it('are denied by no README and no agent guide', () => {
    const hits = [...READMES, ...AGENTS].flatMap((file) => historyDenials(read(file), file));
    expect(hits).toEqual([]);
  });

  it('are told in the API of its README: no method sends one, the client sends them itself', () => {
    const lines = sectionLines(read('packages/client/README.md'), 'API') ?? [];
    const said = lines.find((line) => line.startsWith('No method of `Client` sends a `history`'));
    expect(said, 'the API section says which history requests are sent').toBeDefined();
    expect(said).toContain('only after a reconnection');
    expect(said).toContain('each following page of the history it missed');
  });

  // packages/client/test/reconnect.test.ts checks it: lost again during the catch-up, the client
  // asks since the last history entry it handed over, not since the last state.
  it('are asked since what the client handed over last: a state, or a history entry', () => {
    const lines = sectionLines(read('packages/client/README.md'), 'API') ?? [];
    const said = lines.find((line) => line.startsWith('After a close with code 1006'));
    expect(said, 'the Reconnection section says what `since` is').toBeDefined();
    expect(said).toContain('the version of the last `state` it handed over');
    expect(said).toContain('the version of the last history entry it handed over');
  });
});
