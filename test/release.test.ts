import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkProvenance,
  main,
  npmRegistry,
  npmVersionFromCli,
  planRelease,
  PUBLISH_ORDER,
  runNpm,
  type NpmResult,
  type Registry,
} from '../scripts/release/release.js';

const SHORTS = ['core', 'server', 'store-jsonl', 'client', 'replay', 'three'];
/** The publication order, which is not the alphabetical one. */
const ORDERED_NAMES = SHORTS.map((short) => `@boardwarden/${short}`);
const REPOSITORY = 'LeraLam/boardwarden';
const GOOD_URL = `git+https://github.com/${REPOSITORY}.git`;
const NPM_OK = '11.21.3';

type Manifest = Record<string, unknown>;

interface FixtureOptions {
  version?: string;
  /** Per-package manifest overrides, by short name. */
  overrides?: Record<string, Manifest>;
  /** CHANGELOG.md text; null means no file at all. */
  changelog?: string | null;
  /** Adds noise to packages/: a directory without package.json and a plain file. */
  noise?: boolean;
}

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'boardwarden-release-'));
  tempDirs.push(dir);
  return dir;
}

function changelogFor(version: string): string {
  return [
    '# Changelog',
    '',
    '## [Unreleased]',
    '',
    `## [${version}] - 2026-12-16`,
    '',
    '- Something happened.',
    '',
    '## [0.0.1] - 2026-01-02',
    '',
  ].join('\n');
}

/** Builds a throwaway repository: six workspaces and a CHANGELOG.md. Returns its root. */
function makeRepo(options: FixtureOptions = {}): string {
  const { version = '0.1.1', overrides = {}, changelog, noise = false } = options;
  const root = tempDir();
  for (const short of SHORTS) {
    const dir = join(root, 'packages', short);
    mkdirSync(dir, { recursive: true });
    const manifest: Manifest = {
      name: `@boardwarden/${short}`,
      version,
      repository: { type: 'git', url: GOOD_URL, directory: `packages/${short}` },
      dependencies: short === 'core' ? { ws: '^8.18.0' } : { '@boardwarden/core': `^${version}` },
      ...overrides[short],
    };
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest, null, 2));
  }
  if (noise) {
    mkdirSync(join(root, 'packages', 'notes'));
    writeFileSync(join(root, 'packages', 'README.md'), 'not a workspace');
  }
  if (changelog !== null) {
    writeFileSync(join(root, 'CHANGELOG.md'), changelog ?? changelogFor(version));
  }
  return root;
}

interface FakeRegistry extends Registry {
  published: Set<string>;
  asked: string[];
  attestationCalls: string[];
}

/** A registry backed by a set of `name@version` and, optionally, a queue of attestation answers. */
function fakeRegistry(
  published: string[] = [],
  attestationAnswers: unknown[] = [],
  attestationError?: Error,
): FakeRegistry {
  const answers = [...attestationAnswers];
  const registry: FakeRegistry = {
    published: new Set(published),
    asked: [],
    attestationCalls: [],
    isPublished(name, version) {
      registry.asked.push(`${name}@${version}`);
      return Promise.resolve(registry.published.has(`${name}@${version}`));
    },
    attestations(name, version) {
      registry.attestationCalls.push(`${name}@${version}`);
      if (attestationError) return Promise.reject(attestationError);
      return Promise.resolve(answers.shift());
    },
  };
  return registry;
}

const SLSA = {
  url: 'https://registry.npmjs.org/-/npm/v1/attestations/sigstore@4.1.0',
  provenance: { predicateType: 'https://slsa.dev/provenance/v1' },
};

async function plan(
  root: string,
  extra: {
    tag?: string;
    npmVersion?: string;
    repository?: string;
    registry?: Registry;
    attempts?: number;
    delayMs?: number;
    wait?: (ms: number) => Promise<void>;
  } = {},
) {
  return planRelease({
    root,
    tag: extra.tag ?? 'v0.1.1',
    npmVersion: extra.npmVersion ?? NPM_OK,
    registry: extra.registry ?? fakeRegistry(),
    wait: extra.wait ?? (() => Promise.resolve()),
    ...(extra.attempts === undefined ? {} : { attempts: extra.attempts }),
    ...(extra.delayMs === undefined ? {} : { delayMs: extra.delayMs }),
    ...(extra.repository === undefined ? {} : { repository: extra.repository }),
  });
}

describe('planRelease: accepted releases', () => {
  it('publishes every package when none is on the registry, in the publication order', async () => {
    const root = makeRepo();
    const result = await plan(root, { repository: REPOSITORY });
    expect(result).toEqual({ version: '0.1.1', publish: ORDERED_NAMES, skip: [] });
  });

  it('skips the packages already published and publishes the others', async () => {
    const root = makeRepo();
    const registry = fakeRegistry(
      ['@boardwarden/core@0.1.1', '@boardwarden/server@0.1.1'],
      [SLSA, SLSA],
    );
    const result = await plan(root, { registry });
    expect(result).toEqual({
      version: '0.1.1',
      publish: [
        '@boardwarden/store-jsonl',
        '@boardwarden/client',
        '@boardwarden/replay',
        '@boardwarden/three',
      ],
      skip: ['@boardwarden/core', '@boardwarden/server'],
    });
  });

  it('only counts the very version being released as published', async () => {
    const root = makeRepo();
    const registry = fakeRegistry(['@boardwarden/core@0.1.0', '@boardwarden/server@0.1.10']);
    const result = await plan(root, { registry });
    expect(result.skip).toEqual([]);
    expect(result.publish).toEqual(ORDERED_NAMES);
  });

  it('skips a package already on the registry with its provenance (0.1.1)', async () => {
    const registry = fakeRegistry(['@boardwarden/core@0.1.1'], [SLSA]);
    const result = await plan(makeRepo(), { registry });
    expect(result.skip).toEqual(['@boardwarden/core']);
    expect(result.publish).toEqual(ORDERED_NAMES.filter((name) => name !== '@boardwarden/core'));
    expect(registry.attestationCalls).toEqual(['@boardwarden/core@0.1.1']);
  });

  it('skips the hand-published 0.1.0 without asking for attestations', async () => {
    const root = makeRepo({ version: '0.1.0' });
    const registry = fakeRegistry(ORDERED_NAMES.map((name) => `${name}@0.1.0`));
    const result = await plan(root, { tag: 'v0.1.0', registry });
    expect(result).toEqual({ version: '0.1.0', publish: [], skip: ORDERED_NAMES });
    expect(registry.attestationCalls).toEqual([]);
  });

  it('resolves with an empty publish list when everything is already published (v0.1.0 case)', async () => {
    const root = makeRepo({ version: '0.1.0' });
    const registry = fakeRegistry(ORDERED_NAMES.map((name) => `${name}@0.1.0`));
    const result = await plan(root, { tag: 'v0.1.0', registry });
    expect(result).toEqual({ version: '0.1.0', publish: [], skip: ORDERED_NAMES });
  });

  it('ignores directories of packages/ without a package.json and plain files', async () => {
    const root = makeRepo({ noise: true });
    const result = await plan(root);
    expect(result.publish).toEqual(ORDERED_NAMES);
  });

  it('does not look at dependencies outside the @boardwarden scope', async () => {
    const root = makeRepo({
      overrides: { server: { dependencies: { '@boardwarden/core': '^0.1.1', ws: '^8.0.0' } } },
    });
    await expect(plan(root)).resolves.toMatchObject({ version: '0.1.1' });
  });

  it.each(['11.5.1', '11.10.0', '11.21.3', '12.0.0'])('accepts npm %s', async (npmVersion) => {
    await expect(plan(makeRepo(), { npmVersion })).resolves.toMatchObject({ version: '0.1.1' });
  });

  it('accepts a repository url without git+ and without .git', async () => {
    const root = makeRepo({
      overrides: {
        core: { repository: { type: 'git', url: `https://github.com/${REPOSITORY}` } },
      },
    });
    await expect(plan(root, { repository: REPOSITORY })).resolves.toMatchObject({
      version: '0.1.1',
    });
  });

  it('accepts a leap day in the changelog date', async () => {
    const root = makeRepo({ changelog: '## [0.1.1] - 2028-02-29\n' });
    await expect(plan(root)).resolves.toMatchObject({ version: '0.1.1' });
  });
});

describe('planRelease: rejections', () => {
  it.each(['11.5.0', '11.4.99', '10.9.4', '9.9.9'])(
    'refuses npm %s (< 11.5.1)',
    async (npmVersion) => {
      const registry = fakeRegistry();
      await expect(plan(makeRepo(), { npmVersion, registry })).rejects.toThrow(
        new RegExp(`npm ${npmVersion.replaceAll('.', '\\.')}.*11\\.5\\.1`),
      );
      expect(registry.asked).toEqual([]);
    },
  );

  it('refuses workspaces that do not share one version and names the odd package', async () => {
    const root = makeRepo({ overrides: { server: { version: '0.1.2' } } });
    const registry = fakeRegistry();
    await expect(plan(root, { registry })).rejects.toThrow(/@boardwarden\/server.*0\.1\.2/);
    expect(registry.asked).toEqual([]);
  });

  it.each(['0.2.0-rc.1', '0.2.0+build.5', '1.2', 'v1.2.3', '1.2.x'])(
    'refuses the version %s, which is not a plain MAJOR.MINOR.PATCH',
    async (version) => {
      const root = makeRepo({ version, changelog: changelogFor(version) });
      await expect(plan(root, { tag: `v${version}` })).rejects.toThrow(
        new RegExp(
          `${version.replaceAll('.', '\\.').replaceAll('+', '\\+')}.*MAJOR\\.MINOR\\.PATCH`,
        ),
      );
    },
  );

  it('refuses a tag that does not match the package versions', async () => {
    const registry = fakeRegistry();
    await expect(plan(makeRepo(), { tag: 'v0.2.0', registry })).rejects.toThrow(
      /tag v0\.2\.0.*v0\.1\.1/,
    );
    expect(registry.asked).toEqual([]);
  });

  it('refuses a tag without the v prefix', async () => {
    await expect(plan(makeRepo(), { tag: '0.1.1' })).rejects.toThrow(/tag 0\.1\.1.*v0\.1\.1/);
  });

  it('refuses a tag that only starts like the version', async () => {
    await expect(plan(makeRepo(), { tag: 'v0.1.10' })).rejects.toThrow(/tag v0\.1\.10.*v0\.1\.1/);
    await expect(plan(makeRepo(), { tag: 'v0.1.1-rc.1' })).rejects.toThrow(/tag v0\.1\.1-rc\.1/);
  });

  it.each([
    '@other/core',
    '@boardwarden/Core',
    '@boardwarden/',
    '@boardwarden/-core',
    '@boardwarden/a b',
    '@boardwarden/a;b',
    '@boardwarden/a/b',
    'boardwarden-core',
  ])('refuses the workspace name %j, naming it', async (name) => {
    const root = makeRepo({ overrides: { server: { name } } });
    const registry = fakeRegistry();
    await expect(plan(root, { registry })).rejects.toThrow(name);
    expect(registry.asked).toEqual([]);
  });

  it('refuses a package already on the registry without provenance, after the retries', async () => {
    const registry = fakeRegistry(['@boardwarden/core@0.1.1']);
    const waits: number[] = [];
    await expect(
      plan(makeRepo(), {
        registry,
        attempts: 3,
        wait: (ms) => {
          waits.push(ms);
          return Promise.resolve();
        },
      }),
    ).rejects.toThrow(
      /@boardwarden\/core@0\.1\.1 is already on the registry without a provenance attestation: only 0\.1\.0 was published by hand.*PUBLISHING\.md.*deprecate/,
    );
    expect(registry.attestationCalls).toHaveLength(3);
    expect(waits).toHaveLength(2);
  });

  it('tells how many attempts found no provenance, to tell registry lag from a missing attestation', async () => {
    const registry = fakeRegistry(['@boardwarden/core@0.1.1']);
    const problems = await refusal(plan(makeRepo(), { registry, attempts: 3 }));
    expect(problems).toEqual([
      expect.stringMatching(
        /deprecate this version and release a new one \(no provenance attestation after 3 attempts\)$/,
      ),
    ]);
  });

  it('rethrows a registry error as is, without retrying or blaming the provenance', async () => {
    const registry = fakeRegistry(['@boardwarden/core@0.1.1'], [], new Error('boom'));
    const failure = await plan(makeRepo(), { registry }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe('boom');
    expect((failure as Error).message).not.toContain('without a provenance attestation');
    expect(registry.attestationCalls).toHaveLength(1);
  });

  it('passes delayMs to the provenance retries', async () => {
    const registry = fakeRegistry(['@boardwarden/core@0.1.1']);
    const waits: number[] = [];
    await expect(
      plan(makeRepo(), {
        registry,
        attempts: 3,
        delayMs: 1234,
        wait: (ms) => {
          waits.push(ms);
          return Promise.resolve();
        },
      }),
    ).rejects.toThrow(/without a provenance attestation/);
    expect(waits).toEqual([1234, 1234]);
  });

  it.each(['dependencies', 'peerDependencies', 'devDependencies', 'optionalDependencies'])(
    'accepts an internal dependency at ^<version>, in %s',
    async (field) => {
      const root = makeRepo({
        overrides: { client: { [field]: { '@boardwarden/replay': '^0.1.1' } } },
      });
      await expect(plan(root)).resolves.toMatchObject({ version: '0.1.1' });
    },
  );

  it.each(['dependencies', 'peerDependencies', 'devDependencies', 'optionalDependencies'])(
    'refuses an internal dependency that is not ^<version>, in %s',
    async (field) => {
      const root = makeRepo({
        overrides: { client: { [field]: { '@boardwarden/replay': '0.1.1' } } },
      });
      await expect(plan(root)).rejects.toThrow(
        `@boardwarden/client depends on @boardwarden/replay 0.1.1 (in ${field}): expected ^0.1.1`,
      );
    },
  );

  it.each(['dependencies', 'peerDependencies', 'devDependencies', 'optionalDependencies'])(
    'refuses an alias of an internal package under another name, in %s',
    async (field) => {
      const root = makeRepo({
        overrides: { client: { [field]: { c: 'npm:@boardwarden/core@^0.1.1' } } },
      });
      await expect(plan(root)).rejects.toThrow(
        `@boardwarden/client depends on c npm:@boardwarden/core@^0.1.1 (in ${field}): an alias of an @boardwarden package; name it by its own name, at ^0.1.1`,
      );
    },
  );

  it('refuses an alias of an internal package at an exact version too', async () => {
    const root = makeRepo({
      overrides: { server: { peerDependencies: { core: 'npm:@boardwarden/core@0.1.1' } } },
    });
    await expect(plan(root)).rejects.toThrow(
      '@boardwarden/server depends on core npm:@boardwarden/core@0.1.1 (in peerDependencies): an alias of an @boardwarden package; name it by its own name, at ^0.1.1',
    );
  });

  it.each([
    ['a bare exact version', '0.1.1'],
    ['a tilde range', '~0.1.1'],
    ['a lower bound', '>=0.1.1'],
    ['any version', '*'],
    ['a caret on another version', '^0.1.0'],
  ])('refuses an internal dependency written as %s', async (_form, range) => {
    const root = makeRepo({
      overrides: { client: { peerDependencies: { '@boardwarden/replay': range } } },
    });
    await expect(plan(root)).rejects.toThrow(
      `@boardwarden/client depends on @boardwarden/replay ${range} (in peerDependencies): expected ^0.1.1`,
    );
  });

  it('refuses an internal dependency pinned to another version', async () => {
    const root = makeRepo({
      overrides: { three: { dependencies: { '@boardwarden/core': '0.1.0' } } },
    });
    await expect(plan(root)).rejects.toThrow(/@boardwarden\/three.*@boardwarden\/core.*0\.1\.0/);
  });

  it('refuses a repository url with another case, since npm checks provenance case-sensitively', async () => {
    const root = makeRepo({
      overrides: {
        replay: {
          repository: { type: 'git', url: 'git+https://github.com/leralam/boardwarden.git' },
        },
      },
    });
    await expect(plan(root, { repository: REPOSITORY })).rejects.toThrow(
      /@boardwarden\/replay.*leralam\/boardwarden.*https:\/\/github\.com\/LeraLam\/boardwarden/,
    );
  });

  it.each(['boardwarden/boardwarden', `${REPOSITORY}-fork`, 'leralam/boardwarden'])(
    'refuses a run from %s, a repository the six manifests do not name',
    async (repository) => {
      const problems = await refusal(plan(makeRepo(), { repository }));
      expect(problems.filter((problem) => problem.includes('repository.url'))).toEqual(
        ORDERED_NAMES.map(
          (name) =>
            `- ${name}: repository.url "${GOOD_URL}" does not match https://github.com/${repository} (case-sensitive: npm checks provenance against it)`,
        ),
      );
    },
  );

  it('refuses a repository url that only starts like the repository', async () => {
    const root = makeRepo({
      overrides: {
        core: { repository: { type: 'git', url: `git+https://github.com/${REPOSITORY}-fork.git` } },
      },
    });
    await expect(plan(root, { repository: REPOSITORY })).rejects.toThrow(/@boardwarden\/core/);
  });

  it('refuses a workspace without repository.url when a repository is given', async () => {
    const root = makeRepo({ overrides: { three: { repository: undefined } } });
    await expect(plan(root, { repository: REPOSITORY })).rejects.toThrow(/@boardwarden\/three/);
  });

  it('skips the repository check when no repository is given', async () => {
    const root = makeRepo({
      overrides: { core: { repository: { type: 'git', url: 'https://example.org/other.git' } } },
    });
    await expect(plan(root)).resolves.toMatchObject({ version: '0.1.1' });
  });

  it('refuses a missing CHANGELOG.md', async () => {
    const registry = fakeRegistry();
    await expect(plan(makeRepo({ changelog: null }), { registry })).rejects.toThrow(
      /CHANGELOG\.md/,
    );
    expect(registry.asked).toEqual([]);
  });

  it.each([
    ['no entry for the version', '# Changelog\n\n## [0.0.1] - 2026-01-02\n'],
    ['an Unreleased entry', '# Changelog\n\n## [0.1.1] - Unreleased\n'],
    ['an impossible month and day', '# Changelog\n\n## [0.1.1] - 2026-13-40\n'],
    ['a day that does not exist', '# Changelog\n\n## [0.1.1] - 2027-02-29\n'],
    ['only a longer version', '# Changelog\n\n## [0.1.10] - 2026-12-16\n'],
    ['a version that matches only as a regex', '# Changelog\n\n## [0x1y1] - 2026-12-16\n'],
    ['a version in the text but not in a heading', 'Released [0.1.1] - 2026-12-16\n'],
    ['a short date', '# Changelog\n\n## [0.1.1] - 2026-12-1\n'],
  ])('refuses a CHANGELOG.md with %s', async (_label, changelog) => {
    await expect(plan(makeRepo({ changelog }))).rejects.toThrow(
      /CHANGELOG\.md.*## \[0\.1\.1\] - YYYY-MM-DD/,
    );
  });
});

/** The problems listed by a refusal; checks the heading of the message on the way. */
async function refusal(attempt: Promise<unknown>): Promise<string[]> {
  const failure = await attempt.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(Error);
  const lines = (failure as Error).message.split('\n');
  expect(lines[0]).toBe('The release is refused:');
  return lines.slice(1);
}

const ORDER_HINT = /PUBLISH_ORDER.*PUBLISHING\.md.*release\.yml/;

describe('planRelease: publication order', () => {
  it('is core, server, store-jsonl, client, replay, three', () => {
    expect(PUBLISH_ORDER).toEqual(ORDERED_NAMES);
  });

  it('refuses a workspace the workflow has no step for, and a listed package without workspace', async () => {
    const root = makeRepo({ overrides: { three: { name: '@boardwarden/extra' } } });
    const registry = fakeRegistry();
    const problems = await refusal(plan(root, { registry }));
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/^- @boardwarden\/extra .*not in PUBLISH_ORDER/);
    expect(problems[0]).toMatch(ORDER_HINT);
    expect(problems[1]).toMatch(/^- PUBLISH_ORDER lists @boardwarden\/three, but no workspace/);
    expect(problems[1]).toMatch(ORDER_HINT);
    expect(registry.asked).toEqual([]);
  });

  it('takes core, the first package to publish, as the version reference', async () => {
    const root = makeRepo({ overrides: { client: { version: '0.1.2' } } });
    const problems = await refusal(plan(root));
    expect(problems).toEqual([
      '- @boardwarden/client is at version 0.1.2 but @boardwarden/core is at 0.1.1: all packages must share one version',
    ]);
  });
});

describe('planRelease: every problem at once', () => {
  it('reports a wrong repository.url and an unreleased CHANGELOG together', async () => {
    const root = makeRepo({
      overrides: {
        client: { repository: { type: 'git', url: 'git+https://github.com/Other/repo.git' } },
      },
      changelog: '# Changelog\n\n## [0.1.1] - Unreleased\n',
    });
    const registry = fakeRegistry();
    const problems = await refusal(plan(root, { repository: REPOSITORY, registry }));
    expect(problems).toEqual([
      `- @boardwarden/client: repository.url "git+https://github.com/Other/repo.git" does not match https://github.com/${REPOSITORY} (case-sensitive: npm checks provenance against it)`,
      '- CHANGELOG.md has no line "## [0.1.1] - YYYY-MM-DD" with a real calendar date',
    ]);
    expect(registry.asked).toEqual([]);
  });

  it('reports an old npm, a wrong tag and a wrong internal reference (^X.Y.Z) together', async () => {
    const root = makeRepo({
      overrides: { three: { dependencies: { '@boardwarden/core': '0.1.0' } } },
    });
    const registry = fakeRegistry();
    const problems = await refusal(plan(root, { npmVersion: '10.9.4', tag: 'v0.2.0', registry }));
    expect(problems).toEqual([
      '- npm 10.9.4 is too old: trusted publishing needs npm 11.5.1 or newer',
      '- The tag v0.2.0 does not match the package version: expected v0.1.1',
      '- @boardwarden/three depends on @boardwarden/core 0.1.0 (in dependencies): expected ^0.1.1',
    ]);
    expect(registry.asked).toEqual([]);
  });

  it('reports every wrong internal reference (^X.Y.Z) and every wrong repository.url, not only the first', async () => {
    const root = makeRepo({
      overrides: {
        server: { dependencies: { '@boardwarden/core': '~0.1.1' } },
        three: { dependencies: { '@boardwarden/core': '0.1.0' } },
        replay: { repository: { type: 'git', url: 'https://example.org/a.git' } },
        client: { repository: undefined },
      },
    });
    const problems = await refusal(plan(root, { repository: REPOSITORY }));
    expect(problems).toHaveLength(4);
    expect(problems.join('\n')).toMatch(/@boardwarden\/server depends on .*~0\.1\.1/);
    expect(problems.join('\n')).toMatch(/@boardwarden\/three depends on .*0\.1\.0/);
    expect(problems.join('\n')).toMatch(/@boardwarden\/replay: repository\.url/);
    expect(problems.join('\n')).toMatch(/@boardwarden\/client has no repository\.url/);
  });

  it('reports an unreadable manifest and an invalid name, and goes on with the other checks', async () => {
    const root = makeRepo({ overrides: { replay: { name: '@other/replay' } } });
    writeFileSync(join(root, 'packages', 'server', 'package.json'), '{ not json');
    const problems = await refusal(plan(root, { npmVersion: '10.9.4', tag: 'v0.2.0' }));
    expect(problems).toEqual([
      '- npm 10.9.4 is too old: trusted publishing needs npm 11.5.1 or newer',
      `- Workspace name "@other/replay" (in ${join(root, 'packages', 'replay', 'package.json')}) must match ${String(/^@boardwarden\/[a-z0-9][a-z0-9-]*$/)}`,
      expect.stringMatching(/^- Cannot read .*server.*package\.json: /),
      '- The tag v0.2.0 does not match the package version: expected v0.1.1',
    ]);
  });

  it('does not add "No workspace found" when the only manifest is unreadable', async () => {
    const root = tempDir();
    mkdirSync(join(root, 'packages', 'x'), { recursive: true });
    const file = join(root, 'packages', 'x', 'package.json');
    writeFileSync(file, '{ not json');
    const problems = await refusal(plan(root));
    expect(problems).toHaveLength(1);
    expect(problems[0]?.startsWith(`- Cannot read ${file}: `)).toBe(true);
  });

  it('does not blame PUBLISH_ORDER when the core manifest has no version', async () => {
    const root = makeRepo({ overrides: { core: { version: undefined } } });
    const problems = await refusal(plan(root));
    expect(problems).toEqual(['- @boardwarden/core has no version']);
  });

  it('ties a broken manifest to its own valid name rather than to its directory', async () => {
    const root = makeRepo();
    rmSync(join(root, 'packages', 'three'), { recursive: true });
    mkdirSync(join(root, 'packages', 'x'));
    writeFileSync(
      join(root, 'packages', 'x', 'package.json'),
      JSON.stringify({ name: '@boardwarden/three' }),
    );
    const problems = await refusal(plan(root));
    expect(problems).toEqual(['- @boardwarden/three has no version']);
  });

  it('does not blame PUBLISH_ORDER when the core manifest is not valid JSON', async () => {
    const root = makeRepo();
    const file = join(root, 'packages', 'core', 'package.json');
    writeFileSync(file, '{ not json');
    const problems = await refusal(plan(root));
    expect(problems).toHaveLength(1);
    expect(problems[0]?.startsWith(`- Cannot read ${file}: `)).toBe(true);
  });

  it('reports the npm version together with a missing workspace list, then stops', async () => {
    const root = tempDir();
    mkdirSync(join(root, 'packages'));
    const problems = await refusal(plan(root, { npmVersion: '10.9.4' }));
    expect(problems).toEqual([
      '- npm 10.9.4 is too old: trusted publishing needs npm 11.5.1 or newer',
      `- No workspace found in ${join(root, 'packages')}`,
    ]);
  });

  it('reports every package without provenance, after the retries of each', async () => {
    const registry = fakeRegistry(['@boardwarden/core@0.1.1', '@boardwarden/server@0.1.1']);
    const problems = await refusal(plan(makeRepo(), { registry, attempts: 2 }));
    expect(problems).toEqual([
      expect.stringMatching(/^- @boardwarden\/core@0\.1\.1 is already on the registry without/),
      expect.stringMatching(/^- @boardwarden\/server@0\.1\.1 is already on the registry without/),
    ]);
    expect(registry.attestationCalls).toEqual([
      '@boardwarden/core@0.1.1',
      '@boardwarden/core@0.1.1',
      '@boardwarden/server@0.1.1',
      '@boardwarden/server@0.1.1',
    ]);
  });

  it('rethrows a registry failure at once, even after a missing provenance', async () => {
    const registry: Registry = {
      isPublished: (name) =>
        Promise.resolve(name === '@boardwarden/core' || name === '@boardwarden/server'),
      attestations: (name) =>
        name === '@boardwarden/server'
          ? Promise.reject(new Error('boom'))
          : Promise.resolve(undefined),
    };
    const failure = await plan(makeRepo(), { registry, attempts: 1 }).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe('boom');
  });
});

describe('planRelease: a version published by hand is never published from CI', () => {
  const HAND = (missing: string[]) =>
    `- 0.1.0 is published by hand, never from CI (see PUBLISHING.md, "First release, 0.1.0, by hand"); not on the registry yet: ${missing.join(', ')}. Publish them by hand, then re-run this job.`;

  it('refuses 0.1.0 when no package is on the registry, naming all of them', async () => {
    const registry = fakeRegistry();
    const problems = await refusal(
      plan(makeRepo({ version: '0.1.0' }), { tag: 'v0.1.0', registry }),
    );
    expect(problems).toEqual([HAND(ORDERED_NAMES)]);
    expect(registry.attestationCalls).toEqual([]);
  });

  it('prints the refusal that PUBLISHING.md tells the maintainer to expect before 0.1.0', async () => {
    const problems = await refusal(
      plan(makeRepo({ version: '0.1.0' }), { tag: 'v0.1.0', registry: fakeRegistry() }),
    );
    const publishing = readFileSync(
      fileURLToPath(new URL('../PUBLISHING.md', import.meta.url)),
      'utf8',
    );
    expect(publishing).toContain(['The release is refused:', ...problems].join('\n'));
  });

  it('refuses 0.1.0 when some packages are missing, naming only those', async () => {
    const registry = fakeRegistry(
      ['@boardwarden/core@0.1.0', '@boardwarden/server@0.1.0', '@boardwarden/client@0.1.0'],
      [SLSA, SLSA, SLSA],
    );
    const problems = await refusal(
      plan(makeRepo({ version: '0.1.0' }), { tag: 'v0.1.0', registry }),
    );
    expect(problems).toEqual([
      HAND(['@boardwarden/store-jsonl', '@boardwarden/replay', '@boardwarden/three']),
    ]);
    expect(registry.attestationCalls).toEqual([]);
  });

  it('still refuses a static problem first, without asking the registry', async () => {
    const registry = fakeRegistry();
    const problems = await refusal(
      plan(makeRepo({ version: '0.1.0' }), { tag: 'v0.2.0', registry }),
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/tag v0\.2\.0/);
    expect(registry.asked).toEqual([]);
  });
});

describe('checkProvenance', () => {
  it('resolves at the first attempt without waiting', async () => {
    const registry = fakeRegistry([], [SLSA]);
    const waits: number[] = [];
    await checkProvenance({
      name: '@boardwarden/core',
      version: '0.1.1',
      registry,
      wait: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    });
    expect(registry.attestationCalls).toEqual(['@boardwarden/core@0.1.1']);
    expect(waits).toEqual([]);
  });

  it('retries after two misses, waiting delayMs each time', async () => {
    const registry = fakeRegistry([], [undefined, {}, SLSA]);
    const waits: number[] = [];
    await checkProvenance({
      name: '@boardwarden/core',
      version: '0.1.1',
      registry,
      delayMs: 250,
      wait: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    });
    expect(registry.attestationCalls).toHaveLength(3);
    expect(waits).toEqual([250, 250]);
  });

  it('rejects after the last attempt, naming the package and version', async () => {
    const registry = fakeRegistry();
    const waits: number[] = [];
    await expect(
      checkProvenance({
        name: '@boardwarden/server',
        version: '0.1.1',
        registry,
        attempts: 3,
        delayMs: 10,
        wait: (ms) => {
          waits.push(ms);
          return Promise.resolve();
        },
      }),
    ).rejects.toThrow(/@boardwarden\/server@0\.1\.1.*no provenance attestation/);
    expect(registry.attestationCalls).toHaveLength(3);
    expect(waits).toEqual([10, 10]);
  });

  it('uses 10 attempts and 15 seconds by default', async () => {
    const registry = fakeRegistry();
    const waits: number[] = [];
    await expect(
      checkProvenance({
        name: '@boardwarden/core',
        version: '0.1.1',
        registry,
        wait: (ms) => {
          waits.push(ms);
          return Promise.resolve();
        },
      }),
    ).rejects.toThrow(/no provenance attestation/);
    expect(registry.attestationCalls).toHaveLength(10);
    expect(waits).toEqual(Array<number>(9).fill(15000));
  });

  it.each([
    ['an object without provenance', { url: 'https://example.org/a' }],
    ['a provenance without predicateType', { provenance: {} }],
    [
      'a predicateType that is not SLSA',
      { provenance: { predicateType: 'https://example.org/p' } },
    ],
    ['a predicateType that is not a string', { provenance: { predicateType: 1 } }],
    ['a string', 'https://slsa.dev/provenance/v1'],
    ['null', null],
  ])('counts %s as missing', async (_label, answer) => {
    const registry = fakeRegistry([], [answer]);
    await expect(
      checkProvenance({
        name: '@boardwarden/core',
        version: '0.1.1',
        registry,
        attempts: 1,
        wait: () => Promise.resolve(),
      }),
    ).rejects.toThrow(/@boardwarden\/core@0\.1\.1.*no provenance attestation/);
  });

  it('actually waits through the default wait between attempts', async () => {
    const registry = fakeRegistry([], [undefined, SLSA]);
    const started = Date.now();
    await checkProvenance({ name: '@boardwarden/core', version: '0.1.1', registry, delayMs: 30 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(25);
    expect(registry.attestationCalls).toHaveLength(2);
  });
});

describe('npmRegistry', () => {
  function runner(result: NpmResult) {
    const calls: string[][] = [];
    const run = (args: string[]): Promise<NpmResult> => {
      calls.push(args);
      return Promise.resolve(result);
    };
    return { calls, run };
  }

  const NOT_FOUND = JSON.stringify({
    error: { code: 'E404', summary: 'Not found', detail: 'not in this registry' },
  });
  const SERVER_ERROR = JSON.stringify({
    error: { code: 'E500', summary: 'Internal Server Error' },
  });

  describe('isPublished', () => {
    it('is true when npm prints the version', async () => {
      const { calls, run } = runner({ code: 0, stdout: '"0.1.1"\n' });
      await expect(npmRegistry(run).isPublished('@boardwarden/core', '0.1.1')).resolves.toBe(true);
      expect(calls).toHaveLength(1);
      const args = calls[0] ?? [];
      expect(args).toContain('view');
      expect(args).toContain('@boardwarden/core@0.1.1');
      expect(args).toContain('version');
      expect(args).toContain('--json');
      expect(args).toContain('--prefer-online');
    });

    it('is false on E404 (missing package or missing version)', async () => {
      const { run } = runner({ code: 1, stdout: NOT_FOUND });
      await expect(npmRegistry(run).isPublished('@boardwarden/core', '0.1.1')).resolves.toBe(false);
    });

    it('rejects on another npm error, with its code', async () => {
      const { run } = runner({ code: 1, stdout: SERVER_ERROR });
      await expect(npmRegistry(run).isPublished('@boardwarden/core', '0.1.1')).rejects.toThrow(
        /@boardwarden\/core@0\.1\.1.*E500/,
      );
    });

    it('rejects on a non-zero exit without JSON, with the exit code', async () => {
      const { run } = runner({ code: 7, stdout: 'boom' });
      await expect(npmRegistry(run).isPublished('@boardwarden/core', '0.1.1')).rejects.toThrow(
        /@boardwarden\/core@0\.1\.1.*code 7/,
      );
    });

    it('rejects when a successful npm prints nothing usable', async () => {
      const { run } = runner({ code: 0, stdout: '' });
      await expect(npmRegistry(run).isPublished('@boardwarden/core', '0.1.1')).rejects.toThrow(
        /@boardwarden\/core@0\.1\.1/,
      );
    });

    it('rejects when npm prints another version than asked', async () => {
      const { run } = runner({ code: 0, stdout: '"0.1.0"' });
      await expect(npmRegistry(run).isPublished('@boardwarden/core', '0.1.1')).rejects.toThrow(
        /@boardwarden\/core@0\.1\.1/,
      );
    });
  });

  describe('attestations', () => {
    it('returns the parsed dist.attestations', async () => {
      const { calls, run } = runner({ code: 0, stdout: JSON.stringify(SLSA) + '\n' });
      await expect(npmRegistry(run).attestations('@boardwarden/core', '0.1.1')).resolves.toEqual(
        SLSA,
      );
      const args = calls[0] ?? [];
      expect(args).toContain('view');
      expect(args).toContain('@boardwarden/core@0.1.1');
      expect(args).toContain('dist.attestations');
      expect(args).toContain('--json');
      expect(args).toContain('--prefer-online');
    });

    it.each(['', '  \n'])('is undefined when npm prints nothing (%j)', async (stdout) => {
      const { run } = runner({ code: 0, stdout });
      await expect(
        npmRegistry(run).attestations('@boardwarden/core', '0.1.1'),
      ).resolves.toBeUndefined();
    });

    it('is undefined on E404', async () => {
      const { run } = runner({ code: 1, stdout: NOT_FOUND });
      await expect(
        npmRegistry(run).attestations('@boardwarden/core', '0.1.1'),
      ).resolves.toBeUndefined();
    });

    it('rejects on another npm error, with its code', async () => {
      const { run } = runner({ code: 1, stdout: SERVER_ERROR });
      await expect(npmRegistry(run).attestations('@boardwarden/core', '0.1.1')).rejects.toThrow(
        /@boardwarden\/core@0\.1\.1.*E500/,
      );
    });

    it('rejects on a non-zero exit without JSON', async () => {
      const { run } = runner({ code: 3, stdout: '' });
      await expect(npmRegistry(run).attestations('@boardwarden/core', '0.1.1')).rejects.toThrow(
        /@boardwarden\/core@0\.1\.1.*code 3/,
      );
    });
  });
});

describe('main', () => {
  function harness(
    options: {
      env?: Record<string, string | undefined>;
      registry?: Registry;
      npmVersion?: string;
      root?: string;
    } = {},
  ) {
    const logs: string[] = [];
    const errors: string[] = [];
    const waits: number[] = [];
    const deps = {
      root: options.root ?? makeRepo(),
      env: options.env ?? {},
      registry: options.registry ?? fakeRegistry(),
      npmVersion: () => Promise.resolve(options.npmVersion ?? NPM_OK),
      log: (line: string) => logs.push(line),
      error: (line: string) => errors.push(line),
      wait: (ms: number) => {
        waits.push(ms);
        return Promise.resolve();
      },
    };
    return { deps, logs, errors, waits };
  }

  const USAGE = /^Usage: .*guard <tag>.*provenance <name> <version>/;

  it('guard writes the outputs to GITHUB_OUTPUT and returns 0', async () => {
    const outputFile = join(tempDir(), 'github-output');
    const registry = fakeRegistry(['@boardwarden/store-jsonl@0.1.1'], [SLSA]);
    const { deps, logs, errors } = harness({ env: { GITHUB_OUTPUT: outputFile }, registry });
    await expect(main(['guard', 'v0.1.1'], deps)).resolves.toBe(0);
    expect(readFileSync(outputFile, 'utf8')).toBe(
      [
        'version=0.1.1',
        'core=publish',
        'server=publish',
        'store-jsonl=skip',
        'client=publish',
        'replay=publish',
        'three=publish',
        '',
      ].join('\n'),
    );
    expect(errors).toEqual([]);
    expect(logs).toContain(
      'Will publish: @boardwarden/core, @boardwarden/server, @boardwarden/client, @boardwarden/replay, @boardwarden/three',
    );
    expect(logs).toContain('Already on the registry, skipped: @boardwarden/store-jsonl');
  });

  it('guard appends to an existing GITHUB_OUTPUT instead of overwriting it', async () => {
    const outputFile = join(tempDir(), 'github-output');
    writeFileSync(outputFile, 'earlier=1\n');
    const { deps } = harness({ env: { GITHUB_OUTPUT: outputFile } });
    await expect(main(['guard', 'v0.1.1'], deps)).resolves.toBe(0);
    expect(readFileSync(outputFile, 'utf8').startsWith('earlier=1\nversion=0.1.1\n')).toBe(true);
  });

  it('guard logs the output lines when GITHUB_OUTPUT is not set', async () => {
    const { deps, logs } = harness();
    await expect(main(['guard', 'v0.1.1'], deps)).resolves.toBe(0);
    expect(logs).toContain('version=0.1.1');
    expect(logs).toContain('core=publish');
    expect(logs).toContain('store-jsonl=publish');
  });

  it('guard says when every package is already on the registry', async () => {
    const outputFile = join(tempDir(), 'github-output');
    const root = makeRepo({ version: '0.1.0' });
    const registry = fakeRegistry(ORDERED_NAMES.map((name) => `${name}@0.1.0`));
    const { deps, logs } = harness({ root, registry, env: { GITHUB_OUTPUT: outputFile } });
    await expect(main(['guard', 'v0.1.0'], deps)).resolves.toBe(0);
    expect(logs.join('\n')).toMatch(/already on the registry.*nothing will be published/i);
    const lines = readFileSync(outputFile, 'utf8').trimEnd().split('\n');
    expect(lines).toEqual([
      'version=0.1.0',
      'core=skip',
      'server=skip',
      'store-jsonl=skip',
      'client=skip',
      'replay=skip',
      'three=skip',
    ]);
    expect(logs).toContain(`Already on the registry, skipped: ${ORDERED_NAMES.join(', ')}`);
  });

  it('guard passes GITHUB_REPOSITORY down to the repository check', async () => {
    const root = makeRepo({
      overrides: {
        core: { repository: { type: 'git', url: 'git+https://github.com/Other/repo.git' } },
      },
    });
    const wrong = harness({ root, env: { GITHUB_REPOSITORY: REPOSITORY } });
    await expect(main(['guard', 'v0.1.1'], wrong.deps)).resolves.toBe(1);
    expect(wrong.errors.join('\n')).toContain('@boardwarden/core');
    const unset = harness({ root });
    await expect(main(['guard', 'v0.1.1'], unset.deps)).resolves.toBe(0);
  });

  it('guard says when the repository check is skipped for lack of GITHUB_REPOSITORY', async () => {
    const unset = harness();
    await expect(main(['guard', 'v0.1.1'], unset.deps)).resolves.toBe(0);
    expect(unset.logs).toContain('GITHUB_REPOSITORY is not set: repository.url check skipped.');
    const set = harness({ env: { GITHUB_REPOSITORY: REPOSITORY } });
    await expect(main(['guard', 'v0.1.1'], set.deps)).resolves.toBe(0);
    expect(set.logs).not.toContain('GITHUB_REPOSITORY is not set: repository.url check skipped.');
  });

  it('guard returns 1 with the message when the plan is refused, and writes no output', async () => {
    const outputFile = join(tempDir(), 'github-output');
    const { deps, errors, logs } = harness({ env: { GITHUB_OUTPUT: outputFile } });
    await expect(main(['guard', 'v0.2.0'], deps)).resolves.toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/tag v0\.2\.0.*v0\.1\.1/);
    expect(logs).not.toContain('version=0.1.1');
    expect(() => readFileSync(outputFile, 'utf8')).toThrow();
  });

  it('guard returns 1 when npm is too old', async () => {
    const { deps, errors } = harness({ npmVersion: '10.9.4' });
    await expect(main(['guard', 'v0.1.1'], deps)).resolves.toBe(1);
    expect(errors.join('\n')).toMatch(/npm 10\.9\.4.*11\.5\.1/);
  });

  it('guard returns 1 when the registry fails', async () => {
    const registry: Registry = {
      isPublished: () => Promise.reject(new Error('registry unreachable')),
      attestations: () => Promise.resolve(undefined),
    };
    const { deps, errors } = harness({ registry });
    await expect(main(['guard', 'v0.1.1'], deps)).resolves.toBe(1);
    expect(errors).toEqual(['registry unreachable']);
  });

  it('guard waits between the provenance attempts of a package published without attestation', async () => {
    const registry = fakeRegistry(['@boardwarden/core@0.1.1']);
    const { deps, errors, waits } = harness({ registry });
    await expect(main(['guard', 'v0.1.1'], deps)).resolves.toBe(1);
    expect(errors.join('\n')).toContain('without a provenance attestation');
    expect(registry.attestationCalls).toHaveLength(10);
    expect(waits).toEqual(Array<number>(9).fill(15000));
  });

  it('guard lists every problem in one message, and writes no output', async () => {
    const outputFile = join(tempDir(), 'github-output');
    const root = makeRepo({
      overrides: {
        client: { repository: { type: 'git', url: 'git+https://github.com/Other/repo.git' } },
      },
      changelog: '# Changelog\n\n## [0.1.1] - Unreleased\n',
    });
    const registry = fakeRegistry();
    const { deps, errors } = harness({
      root,
      registry,
      env: { GITHUB_REPOSITORY: REPOSITORY, GITHUB_OUTPUT: outputFile },
    });
    await expect(main(['guard', 'v0.1.1'], deps)).resolves.toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^The release is refused:\n- @boardwarden\/client: repository\.url/);
    expect(errors[0]).toContain('\n- CHANGELOG.md has no line "## [0.1.1] - YYYY-MM-DD"');
    expect(registry.asked).toEqual([]);
    expect(existsSync(outputFile)).toBe(false);
  });

  it('guard refuses 0.1.0 when packages are not on the registry, and writes no output', async () => {
    const outputFile = join(tempDir(), 'github-output');
    const root = makeRepo({ version: '0.1.0' });
    const registry = fakeRegistry(['@boardwarden/core@0.1.0']);
    const { deps, errors, logs } = harness({ root, registry, env: { GITHUB_OUTPUT: outputFile } });
    await expect(main(['guard', 'v0.1.0'], deps)).resolves.toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('0.1.0 is published by hand, never from CI');
    expect(errors[0]).toContain(
      'not on the registry yet: @boardwarden/server, @boardwarden/store-jsonl, @boardwarden/client, @boardwarden/replay, @boardwarden/three.',
    );
    expect(errors[0]).not.toContain('@boardwarden/core,');
    expect(registry.attestationCalls).toEqual([]);
    expect(logs).not.toContain('version=0.1.0');
    expect(existsSync(outputFile)).toBe(false);
  });

  it('provenance logs the success and returns 0', async () => {
    const registry = fakeRegistry([], [SLSA]);
    const { deps, logs, errors } = harness({ registry });
    await expect(main(['provenance', '@boardwarden/core', '0.1.1'], deps)).resolves.toBe(0);
    expect(logs.join('\n')).toContain('@boardwarden/core@0.1.1');
    expect(errors).toEqual([]);
    expect(registry.attestationCalls).toEqual(['@boardwarden/core@0.1.1']);
  });

  it('provenance returns 1 with the message when there is none, after waiting between attempts', async () => {
    const { deps, errors, waits } = harness();
    await expect(main(['provenance', '@boardwarden/core', '0.1.1'], deps)).resolves.toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/@boardwarden\/core@0\.1\.1.*no provenance attestation/);
    expect(waits).toEqual(Array<number>(9).fill(15000));
  });

  it.each([
    ['a name starting with a dash', ['provenance', '--registry=https://example.org', '0.1.1']],
    ['a name outside the scope', ['provenance', '@other/core', '0.1.1']],
    ['a name with a space', ['provenance', '@boardwarden/a b', '0.1.1']],
    ['a version that is a tag', ['provenance', '@boardwarden/core', 'latest']],
    ['a version starting with a dash', ['provenance', '@boardwarden/core', '--json']],
    ['a prerelease version', ['provenance', '@boardwarden/core', '0.1.1-rc.1']],
  ])('provenance refuses %s before any registry call', async (_label, argv) => {
    const registry = fakeRegistry([], [SLSA]);
    const { deps, errors, logs } = harness({ registry });
    await expect(main(argv, deps)).resolves.toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(
      argv[1] === '@boardwarden/core' ? (argv[2] ?? '') : (argv[1] ?? ''),
    );
    expect(logs).toEqual([]);
    expect(registry.asked).toEqual([]);
    expect(registry.attestationCalls).toEqual([]);
  });

  it.each([
    ['no command', []],
    ['an unknown command', ['publish', 'v0.1.1']],
    ['guard without a tag', ['guard']],
    ['guard with an extra argument', ['guard', 'v0.1.1', 'extra']],
    ['provenance without a version', ['provenance', '@boardwarden/core']],
    ['provenance with an extra argument', ['provenance', '@boardwarden/core', '0.1.1', 'x']],
  ])('prints the usage and returns 1 on %s', async (_label, argv) => {
    const { deps, errors, logs } = harness();
    await expect(main(argv, deps)).resolves.toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(USAGE);
    expect(logs).toEqual([]);
  });
});

describe('release.ts run by Node as is', () => {
  it('prints the usage on stderr and exits with 1 when given no argument', () => {
    const script = fileURLToPath(new URL('../scripts/release/release.ts', import.meta.url));
    const result = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Usage: .*guard <tag>.*provenance <name> <version>/);
  });
});

describe.skipIf(process.platform === 'win32')(
  'the real npm runner, with a fake npm executable',
  () => {
    const originalPath = process.env.PATH;

    afterEach(() => {
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
    });

    /** Puts a fake `npm` first in PATH: it records its arguments, one per line, then prints and exits. */
    function fakeNpm(stdout: string, code: number) {
      const dir = tempDir();
      const argsFile = join(dir, 'args.txt');
      const outFile = join(dir, 'out.txt');
      writeFileSync(outFile, stdout);
      const script = [
        '#!/bin/sh',
        `for arg in "$@"; do printf '%s\\n' "$arg" >> '${argsFile}'; done`,
        `cat '${outFile}'`,
        `exit ${String(code)}`,
        '',
      ].join('\n');
      writeFileSync(join(dir, 'npm'), script);
      chmodSync(join(dir, 'npm'), 0o755);
      process.env.PATH = `${dir}${delimiter}${originalPath ?? ''}`;
      return { argsFile };
    }

    it('returns the stdout with code 0', async () => {
      fakeNpm('"0.1.1"\n', 0);
      await expect(runNpm(['view', 'x'])).resolves.toEqual({ code: 0, stdout: '"0.1.1"\n' });
    });

    it('returns the non-zero exit code with the stdout (npm prints its E404 JSON there)', async () => {
      const body = JSON.stringify({ error: { code: 'E404', summary: 'Not found' } });
      fakeNpm(body, 1);
      await expect(runNpm(['view', 'x'])).resolves.toEqual({ code: 1, stdout: body });
    });

    it('hands its arguments to npm literally, without a shell', async () => {
      const { argsFile } = fakeNpm('', 0);
      const tricky = 'a b;$(touch pwned)';
      await runNpm(['view', tricky, '--json']);
      expect(readFileSync(argsFile, 'utf8')).toBe(`view\n${tricky}\n--json\n`);
      expect(existsSync(join(process.cwd(), 'pwned'))).toBe(false);
    });

    it('rejects when npm cannot run at all', async () => {
      process.env.PATH = tempDir();
      await expect(runNpm(['view', 'x'])).rejects.toThrow(/could not run/);
    });

    it('reads the npm version, trimmed', async () => {
      const { argsFile } = fakeNpm('11.21.3\n', 0);
      await expect(npmVersionFromCli()).resolves.toBe('11.21.3');
      expect(readFileSync(argsFile, 'utf8')).toBe('--version\n');
    });

    it('rejects when npm --version cannot run', async () => {
      process.env.PATH = tempDir();
      await expect(npmVersionFromCli()).rejects.toThrow(/could not run/);
    });
  },
);
