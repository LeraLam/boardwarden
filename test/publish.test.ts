import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const packagesDir = join(root, 'packages');

interface Manifest {
  name: string;
  version: string;
  description?: string;
  files: string[];
  types?: unknown;
  exports: Record<string, unknown>;
  publishConfig?: { access?: string };
  repository?: unknown;
  bugs?: unknown;
  homepage?: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  devDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
  author?: unknown;
  keywords?: unknown;
}

/** The internal peers each package must declare, and whether each one is optional. */
const expectedInternalPeers: Record<string, Record<string, { optional: boolean }>> = {
  '@boardwarden/core': {},
  '@boardwarden/server': { '@boardwarden/core': { optional: false } },
  '@boardwarden/store-jsonl': {
    '@boardwarden/core': { optional: false },
    '@boardwarden/server': { optional: false },
  },
  '@boardwarden/replay': {
    '@boardwarden/core': { optional: false },
    '@boardwarden/server': { optional: false },
    '@boardwarden/store-jsonl': { optional: false },
  },
  '@boardwarden/client': { '@boardwarden/server': { optional: true } },
  '@boardwarden/three': {},
};

/**
 * The keywords every package has, so that a search for a board game, a party game or an alternative
 * to boardgame.io finds each of them on npm. Each package adds its own after these.
 */
const COMMON_KEYWORDS = [
  'boardwarden',
  'board-game',
  'boardgame',
  'party-game',
  'multiplayer',
  'turn-based',
  'boardgame.io',
] as const;

const packages = readdirSync(packagesDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map(({ name: dir }) => {
    const manifest = JSON.parse(
      readFileSync(join(packagesDir, dir, 'package.json'), 'utf8'),
    ) as Manifest;
    return { dir, manifest };
  });
const names = packages.map((p) => p.manifest.name).sort();

const rootManifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  scripts: Record<string, string>;
};
const publishing = readFileSync(join(root, 'PUBLISHING.md'), 'utf8');

/** Every manifest field that can name another package. */
const referenceFields = [
  'dependencies',
  'optionalDependencies',
  'peerDependencies',
  'devDependencies',
] as const;

/** The first capture group of every match, in order. */
const captures = (text: string, pattern: RegExp): (string | undefined)[] =>
  [...text.matchAll(pattern)].map(([, name]) => name);

/**
 * The files `tsc -p tsconfig.build.json` emits for a package, as `./`-relative paths. TypeScript
 * computes them from the build config without writing anything, so the test needs no prior build.
 */
function buildOutputs(dir: string): string[] {
  const packageDir = join(packagesDir, dir);
  const config = ts.getParsedCommandLineOfConfigFile(
    join(packageDir, 'tsconfig.build.json'),
    undefined,
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
        throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
      },
    },
  );
  if (config === undefined) throw new Error(`${dir}: tsconfig.build.json cannot be read`);
  expect(config.errors, `${dir}: tsconfig.build.json`).toEqual([]);
  return config.fileNames
    .flatMap((file) => ts.getOutputFileNames(config, file, false))
    .map((output) => `./${relative(packageDir, output).split(sep).join('/')}`);
}

/** Every path a manifest hands to consumers: each condition of each export, and `types`. */
function entryPoints(manifest: Manifest): [where: string, target: unknown][] {
  const entries = Object.entries(manifest.exports).flatMap(([subpath, conditions]) =>
    typeof conditions === 'object' && conditions !== null
      ? Object.entries(conditions).map(([condition, target]): [string, unknown] => [
          `exports['${subpath}'].${condition}`,
          target,
        ])
      : [[`exports['${subpath}']`, conditions] as [string, unknown]],
  );
  return 'types' in manifest ? [...entries, ['types', manifest.types]] : entries;
}

describe('publication readiness', () => {
  it('covers the six publishable packages', () => {
    expect(packages.map((p) => p.manifest.name).sort()).toEqual([
      '@boardwarden/client',
      '@boardwarden/core',
      '@boardwarden/replay',
      '@boardwarden/server',
      '@boardwarden/store-jsonl',
      '@boardwarden/three',
    ]);
  });

  it('gives every package the same 0.1.0 version', () => {
    for (const { manifest } of packages) expect(manifest.version).toBe('0.1.0');
  });

  it('refers to every internal package by the caret of the shared version, in every field', () => {
    for (const { manifest } of packages) {
      for (const field of referenceFields) {
        for (const [name, range] of Object.entries(manifest[field] ?? {})) {
          if (name.startsWith('@boardwarden/'))
            expect(range, `${manifest.name} ${field} ${name}`).toBe(`^${manifest.version}`);
        }
      }
    }
  });

  it('publishes publicly with repository metadata', () => {
    for (const { manifest } of packages) {
      expect(manifest.publishConfig).toEqual({ access: 'public' });
      expect(manifest.repository, manifest.name).toBeDefined();
      expect(manifest.bugs, manifest.name).toBeDefined();
      expect(manifest.homepage, manifest.name).toBeDefined();
    }
  });

  it('declares no internal package in dependencies or optionalDependencies', () => {
    for (const { manifest } of packages) {
      for (const field of ['dependencies', 'optionalDependencies'] as const) {
        const internal = Object.keys(manifest[field] ?? {}).filter((name) =>
          name.startsWith('@boardwarden/'),
        );
        expect(internal, `${manifest.name} ${field}`).toEqual([]);
      }
    }
  });

  it('keeps every example linked to the workspace by the caret of the shared version', () => {
    const examplesDir = join(root, 'examples');
    const examples = readdirSync(examplesDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map(
        ({ name: dir }) =>
          JSON.parse(readFileSync(join(examplesDir, dir, 'package.json'), 'utf8')) as Manifest,
      );
    const shared =
      packages.find((p) => p.manifest.name === '@boardwarden/core')?.manifest.version ?? 'unknown';
    expect(examples.length).toBeGreaterThan(0);
    let internalReferences = 0;
    const offenders: string[] = [];
    for (const example of examples) {
      for (const field of referenceFields) {
        for (const [name, range] of Object.entries(example[field] ?? {})) {
          if (!name.startsWith('@boardwarden/')) continue;
          internalReferences += 1;
          if (range !== `^${shared}`) offenders.push(`${example.name} ${field} ${name}: ${range}`);
        }
      }
    }
    expect(offenders).toEqual([]);
    expect(internalReferences).toBeGreaterThan(0);
  });

  it('declares internal peers as the caret of the shared version, optional only for the client types', () => {
    for (const { manifest } of packages) {
      const peers = Object.keys(manifest.peerDependencies ?? {}).filter((name) =>
        name.startsWith('@boardwarden/'),
      );
      const expected = expectedInternalPeers[manifest.name] ?? {};
      expect(peers.sort(), `${manifest.name} internal peers`).toEqual(Object.keys(expected).sort());
      for (const [name, { optional }] of Object.entries(expected)) {
        expect(
          manifest.peerDependenciesMeta?.[name]?.optional === true,
          `${manifest.name} peer ${name} optional`,
        ).toBe(optional);
        expect(manifest.peerDependencies?.[name], `${manifest.name} peer ${name} range`).toBe(
          `^${manifest.version}`,
        );
        expect(manifest.devDependencies?.[name], `${manifest.name} devDependency ${name}`).toBe(
          manifest.peerDependencies?.[name],
        );
      }
    }
  });

  it('points every manifest to the public repository', () => {
    for (const { dir, manifest } of packages) {
      expect(manifest.repository, manifest.name).toEqual({
        type: 'git',
        url: 'git+https://github.com/LeraLam/boardwarden.git',
        directory: `packages/${dir}`,
      });
      expect(manifest.bugs, manifest.name).toEqual({
        url: 'https://github.com/LeraLam/boardwarden/issues',
      });
      expect(manifest.homepage, manifest.name).toBe(
        `https://github.com/LeraLam/boardwarden/tree/main/packages/${dir}#readme`,
      );
    }
  });

  it('accepts any three from 0.160.0 on, with optional types', () => {
    const three = packages.find((p) => p.manifest.name === '@boardwarden/three')?.manifest;
    expect(three?.peerDependencies?.three).toBe('>=0.160.0');
    expect(three?.peerDependencies?.three).toMatch(/^>=\d+\.\d+\.\d+$/);
    expect(three?.peerDependencies?.['@types/three']).toMatch(/^>=\d+\.\d+\.\d+$/);
    expect(three?.peerDependenciesMeta?.['@types/three']?.optional).toBe(true);
  });

  it('documents the required peers in the Install section of each README', () => {
    for (const { dir, manifest } of packages) {
      const readme = readFileSync(join(packagesDir, dir, 'README.md'), 'utf8');
      const section = /^## Install\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(readme)?.[1] ?? '';
      expect(section, `${manifest.name} Install section`).not.toBe('');
      const tokens = new Set(
        section
          .split('\n')
          .filter((line) => /^npm install(?! -D)\b/.test(line))
          .flatMap((line) => (line.split('#')[0] ?? '').split(/\s+/).slice(2)),
      );
      const required = Object.keys(manifest.peerDependencies ?? {}).filter(
        (name) => manifest.peerDependenciesMeta?.[name]?.optional !== true,
      );
      for (const name of required) {
        expect(tokens.has(name), `${manifest.name} README installs ${name}`).toBe(true);
      }
      const hasInternalPeer = Object.keys(manifest.peerDependencies ?? {}).some((name) =>
        name.startsWith('@boardwarden/'),
      );
      if (hasInternalPeer || manifest.name === '@boardwarden/core') {
        expect(section, `${manifest.name} README on versions`).toMatch(
          /keep every `@boardwarden\/\*` package of a project at the same version/i,
        );
        expect(section, `${manifest.name} README upgrades together`).toContain('npm update');
        expect(section, `${manifest.name} README states the caret range`).toContain(
          `^${manifest.version}`,
        );
        expect(section, `${manifest.name} README on 0.x carets`).toContain('patch versions only');
        expect(section, `${manifest.name} README on exact versions`).not.toMatch(/exact/i);
      }
      if (manifest.name === '@boardwarden/three') {
        const tested = manifest.devDependencies?.three ?? '';
        expect(tested, 'the three devDependency').toMatch(/^\d+\.\d+\.\d+$/);
        for (const version of ['0.160.0', tested]) {
          expect(section, `${manifest.name} README names the tested three ${version}`).toContain(
            version,
          );
        }
      }
    }
  });

  it('builds on prepack so a pack never ships a stale or missing dist', () => {
    for (const { manifest } of packages) {
      expect(manifest.scripts?.prepack, manifest.name).toBe('tsc -p tsconfig.build.json');
    }
  });

  it('names the author as the LICENSE does, with tags and keywords', () => {
    const license = readFileSync(join(root, 'LICENSE'), 'utf8');
    const holder = /^Copyright \(c\) \d{4} (.+)$/m.exec(license)?.[1];
    expect(holder, 'the copyright line of LICENSE').toBeDefined();
    for (const { manifest } of packages) {
      expect(manifest.author, manifest.name).toBe(holder);
      expect(String(manifest.author), manifest.name).not.toMatch(/[@<]/);
      const keywords = manifest.keywords;
      expect(Array.isArray(keywords), `${manifest.name} keywords`).toBe(true);
      const list = keywords as unknown[];
      expect(list.length, `${manifest.name} keywords`).toBeGreaterThan(0);
      expect(
        list.every((k) => typeof k === 'string' && k !== ''),
        `${manifest.name} keywords`,
      ).toBe(true);
      expect(new Set(list).size, `${manifest.name} keywords unique`).toBe(list.length);
      expect(list, manifest.name).toContain('boardwarden');
    }
  });

  it.each(names)('%s has the search keywords common to every package', (name) => {
    const keywords = packages.find((p) => p.manifest.name === name)?.manifest.keywords;
    const list = Array.isArray(keywords) ? (keywords as unknown[]) : [];
    const missing = COMMON_KEYWORDS.filter((keyword) => !list.includes(keyword));
    expect(missing, `${name} lacks these keywords`).toEqual([]);
  });

  it('@boardwarden/server also has the game-server and websocket keywords', () => {
    const keywords = packages.find((p) => p.manifest.name === '@boardwarden/server')?.manifest
      .keywords;
    const list = Array.isArray(keywords) ? (keywords as unknown[]) : [];
    const missing = ['game-server', 'websocket'].filter((keyword) => !list.includes(keyword));
    expect(missing, '@boardwarden/server lacks these keywords').toEqual([]);
  });

  // npm search shows the description under the name: the two packages about games name both kinds.
  it.each(['@boardwarden/core', '@boardwarden/server'])(
    '%s describes itself for board games and party games',
    (name) => {
      const description = packages.find((p) => p.manifest.name === name)?.manifest.description;
      expect(description, `${name} description`).toContain('board games and party games');
    },
  );

  it('ships dist, README and LICENSE', () => {
    for (const { manifest } of packages) {
      expect(manifest.files).toEqual(expect.arrayContaining(['dist', 'README.md', 'LICENSE']));
    }
  });

  it('pack-checks every package', () => {
    const workspaces = captures(rootManifest.scripts['pack:check'] ?? '', /--workspace (\S+)/g);
    expect(workspaces.sort(), 'the workspaces of the pack:check script').toEqual(names);
  });

  it('documents a publication order with every package after its internal dependencies', () => {
    const order = captures(publishing, /^\d+\. `(@boardwarden\/[\w-]+)`$/gm);
    expect([...order].sort(), 'the order list of PUBLISHING.md').toEqual(names);
    expect(
      captures(publishing, /^npm publish \.\/tarballs\/boardwarden-([\w-]+)-0\.1\.0\.tgz$/gm).map(
        (short) => `@boardwarden/${short ?? ''}`,
      ),
      'the manual npm publish commands of PUBLISHING.md',
    ).toEqual(order);
    expect(
      captures(
        publishing,
        /^npm publish "\.\/tarballs\/boardwarden-([\w-]+)-\$VERSION\.tgz" --provenance$/gm,
      ).map((short) => `@boardwarden/${short ?? ''}`),
      'the npm publish --provenance commands of PUBLISHING.md',
    ).toEqual(order);
    for (const { manifest } of packages) {
      const internal = Object.keys({
        ...manifest.dependencies,
        ...manifest.peerDependencies,
      }).filter((name) => name.startsWith('@boardwarden/'));
      for (const dependency of internal) {
        expect(
          order.indexOf(dependency),
          `${manifest.name} is published after ${dependency}`,
        ).toBeLessThan(order.indexOf(manifest.name));
      }
    }
  });

  it('keeps the core free of runtime dependencies', () => {
    const core = packages.find((p) => p.manifest.name === '@boardwarden/core');
    expect(core?.manifest).not.toHaveProperty('dependencies');
  });

  it('points every export condition and the types entry to a file the build emits', () => {
    for (const { dir, manifest } of packages) {
      const outputs = buildOutputs(dir);
      for (const [where, target] of entryPoints(manifest)) {
        expect(typeof target, `${manifest.name} ${where} must be a path`).toBe('string');
        expect(outputs, `${manifest.name} ${where}`).toContain(target);
      }
    }
  });
});
