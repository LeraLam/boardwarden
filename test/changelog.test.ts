import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const packagesDir = join(root, 'packages');
const changelogPath = join(root, 'CHANGELOG.md');

/** The version of every publishable package, from `packages/<dir>/package.json`. */
const versions = readdirSync(packagesDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map(
    ({ name: dir }) =>
      (
        JSON.parse(readFileSync(join(packagesDir, dir, 'package.json'), 'utf8')) as {
          version: string;
        }
      ).version,
  );

/** The lines of `CHANGELOG.md`, none while the file does not exist. */
const lines = existsSync(changelogPath) ? readFileSync(changelogPath, 'utf8').split(/\r?\n/) : [];

/** The heading of every entry: each line that opens a `## [` section. */
const entries = lines.filter((line) => line.startsWith('## ['));

/**
 * A released entry, `## [x.y.z] - YYYY-MM-DD`, or `## [x.y.z] - Unreleased` until it is published.
 * A withdrawn release keeps its entry with the Keep a Changelog 1.1.0 suffix: `## [x.y.z] - YYYY-MM-DD [YANKED]`.
 */
const RELEASE = /^## \[(\d+\.\d+\.\d+)\] - (?:(\d{4}-\d{2}-\d{2})(?: \[YANKED\])?|Unreleased)$/;

/** The versions that have an entry, in the order of the file. */
const released = entries.flatMap((entry) => {
  const version = RELEASE.exec(entry)?.[1];
  return version === undefined ? [] : [version];
});

/** Whether `date`, written `YYYY-MM-DD`, is a day of the calendar (not `2026-02-30`). */
function isCalendarDate(date: string): boolean {
  const time = Date.parse(`${date}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === date;
}

/** The lines under the first `## ` heading that starts with `heading`, up to the next one. */
function section(heading: string): string[] {
  const start = lines.findIndex((line) => line.startsWith(heading));
  if (start === -1) return [];
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  return lines.slice(start + 1, end === -1 ? undefined : end);
}

describe('changelog', () => {
  it('sits at the repository root', () => {
    expect(existsSync(changelogPath), 'CHANGELOG.md').toBe(true);
  });

  it('follows Keep a Changelog 1.1.0', () => {
    expect(lines[0], 'the first line').toBe('# Changelog');
    expect(lines.join('\n')).toContain('https://keepachangelog.com/en/1.1.0/');
  });

  it('has an entry for the common version of the packages', () => {
    const common = [...new Set(versions)];
    expect(common, 'the versions of packages/*/package.json').toHaveLength(1);
    expect(released, 'the entries of CHANGELOG.md').toContain(common[0]);
  });

  it('dates every entry, or marks it Unreleased', () => {
    for (const entry of entries) {
      if (entry === '## [Unreleased]') continue;
      const date = RELEASE.exec(entry);
      expect(date, `${entry} must read "## [x.y.z] - YYYY-MM-DD" or "- Unreleased"`).not.toBeNull();
      const day = date?.[2];
      if (day !== undefined) expect(isCalendarDate(day), `${entry}: ${day}`).toBe(true);
    }
  });

  it('gives each version a single entry', () => {
    expect(released.length, released.join(', ')).toBe(new Set(released).size);
  });

  it('presents the six packages of 0.1.0 on one line each, with three as experimental', () => {
    const entry = section('## [0.1.0] ');
    const bullets = entry.flatMap((line) => {
      const name = /^- (?:\*\*)?`(@boardwarden\/[\w-]+)`/.exec(line)?.[1];
      return name === undefined ? [] : [{ name, line }];
    });
    expect(bullets.map((b) => b.name).sort(), 'the packages listed in the 0.1.0 entry').toEqual([
      '@boardwarden/client',
      '@boardwarden/core',
      '@boardwarden/replay',
      '@boardwarden/server',
      '@boardwarden/store-jsonl',
      '@boardwarden/three',
    ]);
    for (const { name, line } of bullets) {
      expect(/experimental/i.test(line), line).toBe(name === '@boardwarden/three');
    }
  });

  it('names in the core line of 0.1.0 the functions the core README presents', () => {
    const core = section('## [0.1.0] ').find((line) => line.startsWith('- `@boardwarden/core`'));
    const names = [
      'rngOf',
      'randomAction',
      'recordPlaythrough',
      'checkPlaythrough',
      'assertPlaythrough',
    ];
    const readme = readFileSync(join(packagesDir, 'core', 'README.md'), 'utf8');
    for (const name of names) expect(readme, 'the core README').toContain(`\`${name}\``);
    expect(names.filter((name) => !core?.includes(`\`${name}\``))).toEqual([]);
  });

  it('states the 0.x versioning policy', () => {
    const policy = section('## Versioning');
    expect(policy.join('\n'), 'a "## Versioning" section').not.toBe('');
    const bullets = policy
      .filter((line) => line.startsWith('- '))
      .map((line) => line.toLowerCase());
    const rules: Record<string, string[]> = {
      'one version for the six packages': ['same version'],
      'the 0.x API is not stable: a minor may break it, a patch never does': [
        '0.x',
        'not stable',
        'minor',
        'may break',
        'patch',
        'never',
      ],
      'a migration note for each breaking change': ['breaking change', 'migration'],
      'extension interfaces only gain optional members': ['`storage`', '`connection`', 'optional'],
      '`RoomRecord` only gains optional fields': ['`roomrecord`', 'optional'],
    };
    for (const [rule, terms] of Object.entries(rules)) {
      const carried = bullets.some((bullet) => terms.every((term) => bullet.includes(term)));
      expect(
        carried,
        `a single bullet of "## Versioning" must state "${rule}" (${terms.join(', ')})`,
      ).toBe(true);
    }
  });
});
