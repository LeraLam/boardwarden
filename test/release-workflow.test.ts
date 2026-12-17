import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PUBLISH_ORDER } from '../scripts/release/release.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const workflow = readFileSync(join(root, '.github', 'workflows', 'release.yml'), 'utf8');
const ciWorkflow = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
const publishing = readFileSync(join(root, 'PUBLISHING.md'), 'utf8');

/** A `## ` section of PUBLISHING.md, without its heading, up to the next `## ` heading. */
function publishingSection(title: string): string {
  const heading = `\n## ${title}\n`;
  const at = publishing.indexOf(heading);
  if (at === -1) return '';
  const body = publishing.slice(at + heading.length);
  const end = body.indexOf('\n## ');
  return end === -1 ? body : body.slice(0, end);
}

/** The workflow without its comment lines, so a comment never satisfies or breaks a check. */
const code = workflow
  .split('\n')
  .filter((line) => !/^\s*#/.test(line))
  .join('\n');

/** Every text file of the repository, relative to the root with `/`, without dependencies, builds
 * or dot-folders. */
function repositoryFiles(dir = root, prefix = ''): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const skipped = ['node_modules', 'dist', 'coverage'].includes(entry.name);
    if (entry.name.startsWith('.') || skipped) return [];
    const path = `${prefix}${entry.name}`;
    if (entry.isDirectory()) return repositoryFiles(join(dir, entry.name), `${path}/`);
    return /\.(json|md|mdx|ts|tsx|js|mjs|cjs|yml|yaml|html|astro|sh)$/.test(entry.name)
      ? [path]
      : [];
  });
}

/** A path of PUBLISHING.md, where `*` stands for one folder name, as a regular expression. */
const pathPattern = (path: string): RegExp =>
  new RegExp(
    `^${path
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('[^/]+')}$`,
  );

/** The first capture group of every match, in order. */
const captures = (text: string, pattern: RegExp): (string | undefined)[] =>
  [...text.matchAll(pattern)].map(([, name]) => name);

/** The top-level block of a key (`on`, `concurrency`...): its indented lines, trimmed of blanks. */
function block(key: string): string[] {
  const lines = code.split('\n');
  const start = lines.findIndex((line) => line === `${key}:`);
  if (start === -1) return [];
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line !== '' && !line.startsWith(' ')) break;
    if (line.trim() !== '') body.push(line);
  }
  return body;
}

/** A job: its header (the keys before `steps:`) and its steps, each one as text. */
interface Job {
  header: string;
  steps: string[];
}

const emptyJob: Job = { header: '', steps: [] };

/** The jobs, by name. A job starts at a line with two spaces and its name. */
function parseJobs(): Map<string, Job> {
  const lines = code.split('\n');
  const start = lines.indexOf('jobs:');
  const bodies = new Map<string, string[]>();
  let current: string[] | undefined;
  for (const line of start === -1 ? [] : lines.slice(start + 1)) {
    const name = /^ {2}([\w-]+):$/.exec(line)?.[1];
    if (name !== undefined) {
      current = [line];
      bodies.set(name, current);
    } else current?.push(line);
  }
  const jobs = new Map<string, Job>();
  for (const [name, body] of bodies) {
    const text = body.join('\n');
    const at = text.indexOf('\n    steps:\n');
    const header = at === -1 ? text : text.slice(0, at);
    const stepsText = at === -1 ? '' : text.slice(at + '\n    steps:\n'.length);
    // Each step starts at a line beginning with six spaces and a dash.
    const steps = stepsText
      .split('\n')
      .reduce<string[][]>((all, line) => {
        if (line.startsWith('      - ')) all.push([line]);
        else all.at(-1)?.push(line);
        return all;
      }, [])
      .map((stepLines) => stepLines.join('\n').trimEnd());
    jobs.set(name, { header, steps });
  }
  return jobs;
}

const jobs = parseJobs();
const verify = jobs.get('verify') ?? emptyJob;
const publish = jobs.get('publish') ?? emptyJob;

/** The lines of a nested block of a job header (`permissions`, `outputs`), without its key. */
function nested(header: string, key: string): string[] {
  const lines = header.split('\n');
  const start = lines.findIndex((line) => line === `    ${key}:`);
  if (start === -1) return [];
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith('      ')) break;
    body.push(line);
  }
  return body;
}

/** The `run:` part of a step: its first line and the lines of its script, or '' without one. */
function runText(step: string): string {
  const lines = step.split('\n');
  const at = lines.findIndex((line) => /^\s*(?:- )?run:/.test(line));
  if (at === -1) return '';
  const body = [lines[at] ?? ''];
  for (const line of lines.slice(at + 1)) {
    if (!line.startsWith('          ')) break;
    body.push(line);
  }
  return body.join('\n');
}

/** The step with this action, in this job. */
const stepUsing = (job: Job, action: string): string | undefined =>
  job.steps.find((step) => step.includes(`uses: ${action}@`));

const publishOrder = captures(publishing, /^\d+\. `(@boardwarden\/[\w-]+)`$/gm).filter(
  (name): name is string => name !== undefined,
);
const shortName = (name: string): string => name.replace('@boardwarden/', '');

const tagOnMain = [
  '      - name: Tag on main',
  '        run: |',
  '          if ! git merge-base --is-ancestor HEAD origin/main; then',
  '            echo "::error::The tagged commit is not on main: push main first, then re-run this job."',
  '            exit 1',
  '          fi',
].join('\n');

const guardCommand = 'node scripts/release/release.ts guard "$GITHUB_REF_NAME"';

/** The pack step of `verify`: the six archives, their checksums, and the checksum of the sums. */
const packStep = [
  '      - name: Pack',
  '        id: pack',
  '        run: |',
  '          mkdir tarballs',
  '          npm pack --ignore-scripts --pack-destination tarballs \\',
  publishOrder.map((name) => `            --workspace ${name}`).join(' \\\n'),
  '          cd tarballs',
  '          sha256sum -- *.tgz > SHA256SUMS',
  '          echo "sums=$(sha256sum SHA256SUMS | cut -d \' \' -f 1)" >> "$GITHUB_OUTPUT"',
].join('\n');

/** The step of `publish` that checks the downloaded archives against the sums of `verify`. */
const checkStep = [
  '      - name: Check the archives',
  '        env:',
  '          SUMS: ${{ needs.verify.outputs.sums }}',
  '        working-directory: tarballs',
  '        run: |',
  '          echo "$SUMS  SHA256SUMS" | sha256sum --check --strict',
  '          sha256sum --check --strict SHA256SUMS',
].join('\n');

/** The command that publishes the archive of a package (the form PUBLISHING.md documents). */
const publishCommand = (name: string): string =>
  `npm publish "./tarballs/boardwarden-${shortName(name)}-$VERSION.tgz" --provenance`;

/** The whole publish step of a package. */
const publishStep = (name: string): string =>
  [
    `      - name: Publish ${name}`,
    `        if: steps.guard.outputs.${shortName(name)} == 'publish'`,
    '        env:',
    '          VERSION: ${{ steps.guard.outputs.version }}',
    '        run: |',
    `          ${publishCommand(name)}`,
    `          node scripts/release/release.ts provenance ${name} "$VERSION"`,
  ].join('\n');

const actionPins = {
  'actions/checkout': '3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
  'actions/setup-node': '8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0',
  'actions/upload-artifact': 'cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2',
  'actions/download-artifact': '9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2',
};

/** The `- uses:` line of a pinned action. */
const pinned = (action: keyof typeof actionPins): string =>
  `      - uses: ${action}@${actionPins[action]}`;

/** The top-level keys of the workflow: no `env`, `defaults` or anything else. */
const topLevelKeys = ['name', 'on', 'permissions', 'concurrency', 'jobs'];

/** The non-indented lines of the workflow, as written: anything else at top level is refused. */
const expectedTopLevelLines = ['name: release', 'on:', 'permissions: {}', 'concurrency:', 'jobs:'];

/** The whole header of each job (everything before `steps:`): its keys, in order, and no other. */
const verifyHeader = [
  '  verify:',
  "    if: github.repository == 'LeraLam/boardwarden'",
  '    runs-on: ubuntu-24.04',
  '    timeout-minutes: 30',
  '    permissions:',
  '      contents: read',
  '    outputs:',
  '      sums: ${{ steps.pack.outputs.sums }}',
].join('\n');

const publishHeader = [
  '  publish:',
  '    needs: verify',
  "    if: github.repository == 'LeraLam/boardwarden'",
  '    runs-on: ubuntu-24.04',
  '    timeout-minutes: 30',
  '    environment: release',
  '    permissions:',
  '      contents: read',
  '      id-token: write',
].join('\n');

/** The guard step, the same text in both jobs. */
const guardStep = ['      - name: Guard', '        id: guard', `        run: ${guardCommand}`].join(
  '\n',
);

/** Each step of `verify`, as a whole and in order: every key of every step is compared. */
const expectedVerifySteps = [
  [
    pinned('actions/checkout'),
    '        with:',
    '          fetch-depth: 0',
    '          persist-credentials: false',
  ].join('\n'),
  tagOnMain,
  [
    pinned('actions/setup-node'),
    '        with:',
    '          node-version: 24',
    '          package-manager-cache: false',
  ].join('\n'),
  '      - run: npm ci --ignore-scripts',
  '      - run: npm run check',
  '      - run: npm run pack:check',
  guardStep,
  packStep,
  [
    pinned('actions/upload-artifact'),
    '        with:',
    '          name: tarballs',
    '          path: tarballs/',
    '          if-no-files-found: error',
    '          retention-days: 30',
    '          overwrite: true',
  ].join('\n'),
];

/** Each step of `publish`, as a whole and in order. */
const expectedPublishSteps = [
  [pinned('actions/checkout'), '        with:', '          persist-credentials: false'].join('\n'),
  [
    pinned('actions/setup-node'),
    '        with:',
    '          node-version: 24',
    '          registry-url: https://registry.npmjs.org',
    '          package-manager-cache: false',
  ].join('\n'),
  [
    pinned('actions/download-artifact'),
    '        with:',
    '          name: tarballs',
    '          path: tarballs',
  ].join('\n'),
  checkStep,
  guardStep,
  ...publishOrder.map(publishStep),
];

describe('release workflow: trigger', () => {
  it('runs only when a vX.Y.Z tag is pushed', () => {
    expect(block('on')).toEqual(['  push:', "    tags: ['v*.*.*']"]);
  });

  it('has exactly the top-level keys name, on, permissions, concurrency and jobs', () => {
    expect(captures(code, /^["']?([\w-]+)["']?\s*:/gm)).toEqual(topLevelKeys);
  });

  it('runs one release at a time, whatever the tag, and never cancels one half-way', () => {
    expect(block('concurrency')).toEqual(['  group: release', '  cancel-in-progress: false']);
  });

  it('has no other non-indented line than the expected top-level ones', () => {
    const topLevelLines = code
      .split('\n')
      .filter((line) => line.trim() !== '' && !line.startsWith(' '));
    expect(topLevelLines).toEqual(expectedTopLevelLines);
  });

  it('has exactly the verify job and the publish job, in this order', () => {
    expect([...jobs.keys()]).toEqual(['verify', 'publish']);
  });
});

describe('release workflow: permissions', () => {
  it('grants nothing at top level', () => {
    expect(captures(code, /^(permissions): .+$/gm)).toEqual(['permissions']);
    expect(code).toMatch(/^permissions: \{\}$/m);
  });

  it('declares permissions in each job, and nowhere else', () => {
    expect(captures(code, /^\s*(permissions):/gm)).toEqual([
      'permissions',
      'permissions',
      'permissions',
    ]);
  });

  it('gives verify only contents: read', () => {
    expect(nested(verify.header, 'permissions')).toEqual(['      contents: read']);
  });

  it('gives publish only contents: read and id-token: write', () => {
    expect(nested(publish.header, 'permissions')).toEqual([
      '      contents: read',
      '      id-token: write',
    ]);
  });

  it('mentions id-token once in the whole file, comments included', () => {
    expect(workflow.match(/id-token/g)).toHaveLength(1);
  });
});

describe('release workflow: jobs', () => {
  it('runs on a GitHub-hosted ubuntu-24.04 runner, without a container', () => {
    expect(code).not.toMatch(/container:/);
    expect(captures(code, /^\s*(runs-on: .+)$/gm)).toEqual([
      'runs-on: ubuntu-24.04',
      'runs-on: ubuntu-24.04',
    ]);
    for (const job of [verify, publish])
      expect(job.header).toMatch(/^ {4}runs-on: ubuntu-24\.04$/m);
  });

  it('runs both jobs only in the public repository, a condition of the job itself', () => {
    for (const job of [verify, publish])
      expect(job.header).toMatch(/^ {4}if: github\.repository == 'LeraLam\/boardwarden'$/m);
    expect(captures(code, /^( {4}if: .+)$/gm)).toEqual([
      "    if: github.repository == 'LeraLam/boardwarden'",
      "    if: github.repository == 'LeraLam/boardwarden'",
    ]);
  });

  it('has no other condition than the two job ones and the six publish ones', () => {
    expect(captures(code, /^( *if: .+)$/gm)).toEqual([
      "    if: github.repository == 'LeraLam/boardwarden'",
      "    if: github.repository == 'LeraLam/boardwarden'",
      ...publishOrder.map(
        (name) => `        if: steps.guard.outputs.${shortName(name)} == 'publish'`,
      ),
    ]);
  });

  it('gives each job exactly these header keys and values, in this order, and no other', () => {
    expect(verify.header).toBe(verifyHeader);
    expect(publish.header).toBe(publishHeader);
  });

  it('gives each job a time limit', () => {
    for (const job of [verify, publish]) expect(job.header).toMatch(/^ {4}timeout-minutes: 30$/m);
  });

  it('asks for the release environment in the publish job only', () => {
    expect(captures(code, /^\s*(environment:.*)$/gm)).toEqual(['environment: release']);
    expect(publish.header).toMatch(/^ {4}environment: release$/m);
    expect(verify.header).not.toContain('environment');
  });

  it('makes publish wait for verify', () => {
    expect(captures(code, /^\s*(needs:.*)$/gm)).toEqual(['needs: verify']);
    expect(publish.header).toMatch(/^ {4}needs: verify$/m);
  });

  it('hands the checksum of the sums from verify to publish', () => {
    expect(nested(verify.header, 'outputs')).toEqual([
      '      sums: ${{ steps.pack.outputs.sums }}',
    ]);
    expect(nested(publish.header, 'outputs')).toEqual([]);
  });

  it('never lets a step fail silently', () => {
    expect(code).not.toContain('continue-on-error');
    expect(code).not.toMatch(/\|\|\s*(?:true|:)(?!\w)/);
  });

  it('does not queue-cancel a release half-way through', () => {
    expect(code).toMatch(/^ {2}cancel-in-progress: false$/m);
  });
});

describe('release workflow: no secret', () => {
  it.each([
    'secrets.',
    'secrets[',
    'toJSON(secrets',
    'NODE_AUTH_TOKEN',
    'NPM_TOKEN',
    '_authToken',
    'GITHUB_TOKEN',
    'github.token',
  ])('does not mention %s', (word) => {
    expect(workflow).not.toContain(word);
  });
});

describe('release workflow: expressions', () => {
  it('uses ${{ }} only in env values, job outputs and conditions', () => {
    expect(code.split('\n').filter((line) => line.includes('${{'))).toEqual([
      '      sums: ${{ steps.pack.outputs.sums }}',
      '          SUMS: ${{ needs.verify.outputs.sums }}',
      ...publishOrder.map(() => '          VERSION: ${{ steps.guard.outputs.version }}'),
    ]);
  });

  it('never puts ${{ }} in a run block', () => {
    const scripts = [...verify.steps, ...publish.steps].map(runText).filter((run) => run !== '');
    expect(scripts.length).toBeGreaterThan(0);
    for (const script of scripts) expect(script).not.toContain('${{');
  });
});

describe('release workflow: actions', () => {
  const uses = captures(code, /^\s*- uses: (.+)$/gm);

  it('uses exactly checkout, setup-node, upload-artifact and download-artifact', () => {
    expect(uses).toEqual([
      `actions/checkout@${actionPins['actions/checkout']}`,
      `actions/setup-node@${actionPins['actions/setup-node']}`,
      `actions/upload-artifact@${actionPins['actions/upload-artifact']}`,
      `actions/checkout@${actionPins['actions/checkout']}`,
      `actions/setup-node@${actionPins['actions/setup-node']}`,
      `actions/download-artifact@${actionPins['actions/download-artifact']}`,
    ]);
  });

  it('counts every uses: line as a step action', () => {
    expect(captures(workflow, /^\s*(?:- )?uses: (.+)$/gm)).toEqual(uses);
  });

  it.each(uses.map((use) => [use]))('pins %s to a full commit SHA and a version', (use) => {
    expect(use).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  });

  it('checks out the whole history in verify, without keeping credentials', () => {
    const checkout = stepUsing(verify, 'actions/checkout');
    expect(checkout).toMatch(/^ {10}persist-credentials: false$/m);
    expect(checkout).toMatch(/^ {10}fetch-depth: 0$/m);
  });

  it('checks out the default depth in publish, without keeping credentials', () => {
    const checkout = stepUsing(publish, 'actions/checkout');
    expect(checkout).toMatch(/^ {10}persist-credentials: false$/m);
    expect(checkout).not.toContain('fetch-depth');
  });

  it('sets up Node 24 without a dependency cache, in both jobs', () => {
    for (const job of [verify, publish]) {
      const setup = stepUsing(job, 'actions/setup-node');
      expect(setup).toMatch(/^\s+node-version: 24$/m);
      expect(setup).toMatch(/^\s+package-manager-cache: false$/m);
    }
  });

  it('points npm at the registry in publish only', () => {
    expect(stepUsing(publish, 'actions/setup-node')).toMatch(
      /^ {10}registry-url: https:\/\/registry\.npmjs\.org$/m,
    );
    expect(stepUsing(verify, 'actions/setup-node')).not.toContain('registry-url');
  });

  it('uploads the archives as the artifact tarballs, and fails when there is none', () => {
    const upload = stepUsing(verify, 'actions/upload-artifact');
    expect(upload).toMatch(/^ {10}name: tarballs$/m);
    expect(upload).toMatch(/^ {10}path: tarballs\/$/m);
    expect(upload).toMatch(/^ {10}if-no-files-found: error$/m);
    expect(upload).toMatch(/^ {10}retention-days: 30$/m);
    expect(upload).toMatch(/^ {10}overwrite: true$/m);
  });

  it('downloads the artifact tarballs in publish', () => {
    const download = stepUsing(publish, 'actions/download-artifact');
    expect(download).toMatch(/^ {10}name: tarballs$/m);
    expect(download).toMatch(/^ {10}path: tarballs$/m);
  });
});

describe('release workflow: order of the steps of verify', () => {
  it('runs exactly these steps, in this order', () => {
    expect(verify.steps).toEqual(expectedVerifySteps);
  });

  it('has the guard and the pack as its only ids', () => {
    expect(captures(verify.steps.join('\n'), /^\s*(?:- )?(id: .+)$/gm)).toEqual([
      'id: guard',
      'id: pack',
    ]);
  });

  it('publishes nothing', () => {
    expect(verify.steps.join('\n')).not.toContain('npm publish');
  });

  it('packs exactly the six packages, in the order of PUBLISHING.md, without scripts', () => {
    const pack = verify.steps.find((step) => step.includes('npm pack')) ?? '';
    expect(publishOrder).toHaveLength(6);
    expect(pack).toContain('npm pack --ignore-scripts --pack-destination tarballs');
    expect(captures(pack, /--workspace (@boardwarden\/[\w-]+)/g)).toEqual(publishOrder);
    expect(pack).toContain('mkdir tarballs');
  });
});

describe('release workflow: order of the steps of publish', () => {
  it('runs exactly these steps, in this order', () => {
    expect(publish.steps).toEqual(expectedPublishSteps);
  });

  it('has the guard as the step right before the first publish, and its only id', () => {
    expect(captures(publish.steps.join('\n'), /^\s*(?:- )?(id: .+)$/gm)).toEqual(['id: guard']);
    const first = publish.steps.findIndex((step) => step.includes('npm publish'));
    expect(first).toBeGreaterThan(0);
    const guard = publish.steps[first - 1];
    expect(guard).toMatch(/^ {8}id: guard$/m);
    expect(guard).toContain('release.ts guard');
  });

  it('checks the archives against the sums computed by verify, before anything else', () => {
    const check = publish.steps[3];
    expect(check).toBe(checkStep);
    expect(check).toContain('SUMS: ${{ needs.verify.outputs.sums }}');
    expect(publish.steps.findIndex((step) => step.includes('npm publish'))).toBeGreaterThan(3);
  });

  it('installs and runs no project dependency', () => {
    const scripts = publish.steps.map(runText).join('\n');
    expect(scripts).not.toMatch(/\bnpm\s+(?:ci|install|i|run|run-script|exec|x|rebuild|update)\b/);
    expect(scripts).not.toMatch(/\bnpx\b|\byarn\b|\bpnpm\b/);
  });

  it('has only the publishes after the guard (the guard itself is the step before them)', () => {
    expect(publish.steps.slice(5).every((step) => step.includes('npm publish'))).toBe(true);
  });
});

describe('release workflow: publishing', () => {
  const publishSteps = publish.steps.filter((step) => step.includes('npm publish'));

  it('publishes the packages in the order of PUBLISHING.md', () => {
    expect(publishOrder.length).toBeGreaterThan(0);
    expect(
      captures(code, /npm publish "\.\/tarballs\/boardwarden-([\w-]+)-\$VERSION\.tgz"/g),
    ).toEqual(publishOrder.map(shortName));
  });

  it('is the order the guard uses: PUBLISH_ORDER is the order of PUBLISHING.md', () => {
    expect(publishOrder.length).toBeGreaterThan(0);
    expect(PUBLISH_ORDER).toEqual(publishOrder);
  });

  it('has exactly one npm publish per step and no other npm publish', () => {
    expect(captures(code, /(npm publish\b.*)$/gm)).toHaveLength(publishOrder.length);
    expect(publishSteps).toHaveLength(publishOrder.length);
  });

  it('publishes an archive that was packed, never a workspace', () => {
    expect(code).not.toMatch(/npm publish --workspace/);
  });

  it.each(publishOrder.map((name) => [name]))(
    'publishes %s only when the guard says so',
    (name) => {
      const step = publishSteps.find((candidate) =>
        candidate.includes(`- name: Publish ${name}\n`),
      );
      expect(step).toBe(publishStep(name));
    },
  );

  it('documents the same six commands in PUBLISHING.md and in release.yml', () => {
    const documented = [...publishing.matchAll(/^npm publish "\.\/tarballs\/.+$/gm)].map(
      ([line]) => line,
    );
    const inWorkflow = [...publish.steps.join('\n').matchAll(/^ +(npm publish ".+)$/gm)].map(
      ([, line]) => line,
    );
    expect(documented).toEqual(publishOrder.map(publishCommand));
    expect(inWorkflow).toEqual(documented);
  });
});

describe('PUBLISHING.md: first release by hand', () => {
  const heading = '## First release, 0.1.0, by hand\n';
  const afterHeading = publishing.slice(publishing.indexOf(heading) + heading.length);
  const end = afterHeading.indexOf('\n## ');
  const section = end === -1 ? afterHeading : afterHeading.slice(0, end);
  const blocks = [...section.matchAll(/```sh\n([\s\S]*?)\n```/g)].map(([, text]) =>
    (text ?? '').split('\n'),
  );
  const cloneLine = 'git clone https://github.com/LeraLam/boardwarden.git';
  const buildBlock = blocks.find((lines) => lines.includes(cloneLine)) ?? [];
  const publishBlock = blocks.find((lines) => lines.includes('npm login')) ?? [];
  const flatSection = section.replace(/\s+/g, ' ');

  const packLines = PUBLISH_ORDER.map(
    (name) => `npm pack --ignore-scripts --pack-destination /tarballs --workspace ${name}`,
  );
  const publishLines = PUBLISH_ORDER.map(
    (name) => `npm publish ./tarballs/boardwarden-${shortName(name)}-0.1.0.tgz`,
  );

  it('has one block that builds and one block that publishes, and they are different', () => {
    expect(section).not.toBe('');
    expect(buildBlock).not.toEqual([]);
    expect(publishBlock).not.toEqual([]);
    expect(buildBlock).not.toBe(publishBlock);
  });

  it('builds with no install script, checks, packs the six archives and records their sums', () => {
    expect(buildBlock).toEqual([
      cloneLine,
      'cd boardwarden',
      'git checkout --detach <sha>',
      'git rev-parse HEAD',
      'GITHUB_REPOSITORY=LeraLam/boardwarden node scripts/release/release.ts guard v0.1.0',
      'npm ci --ignore-scripts',
      'npm run check',
      'npm run pack:check',
      ...packLines,
      'cd /tarballs',
      'sha256sum -- *.tgz > SHA256SUMS',
      'sha256sum SHA256SUMS',
      'exit',
    ]);
  });

  it('never logs in, publishes or sets a trusted publisher where the project code runs', () => {
    const text = buildBlock.join('\n');
    expect(text).not.toMatch(/npm login/);
    expect(text).not.toMatch(/npm publish/);
    expect(text).not.toMatch(/npm trust/);
  });

  it('publishes in a container with no clone, no install and no project script', () => {
    const text = publishBlock.join('\n');
    for (const forbidden of ['git clone', 'npm ci', 'npm run', 'npm pack', 'npx']) {
      expect(text, forbidden).not.toContain(forbidden);
    }
  });

  it('checks the sums, chained and strictly, with one witness, before it logs in, then publishes', () => {
    expect(publishBlock).toEqual([
      'cd tarballs',
      'echo "<sums>  SHA256SUMS" | sha256sum --check --strict && sha256sum --check --strict SHA256SUMS && echo ARCHIVES-OK',
      'cd ..',
      'npm login',
      ...publishLines,
      'npm logout',
    ]);
  });

  it('checks -it first, then starts the build container writable and the other one read-only', () => {
    const runs = blocks.flat().filter((line) => line.includes('docker run '));
    expect(runs).toEqual([
      'docker run --rm -it node:26 true',
      'docker run --rm -it -v "<dir>:/tarballs" node:26 bash',
      'docker run --rm -it -v "<dir>:/publish/tarballs:ro" -w /publish node:26 bash',
    ]);
  });

  it('starts both containers from PowerShell on Windows, never from the Git Bash window', () => {
    expect(flatSection).toContain('start both containers from PowerShell');
    expect(flatSection).toContain('`C:\\Users\\<you>\\boardwarden-0.1.0`');
    expect(flatSection).not.toContain('C:/Users/<you>');
    expect(flatSection).not.toContain('MSYS_NO_PATHCONV');
    expect(flatSection).toContain('cannot attach stdin to a TTY-enabled container');
  });

  it('confirms in the build container the guard run on the exported tree before the push', () => {
    expect(flatSection).toContain('confirms the guard run on the exported tree before the push');
  });

  it('runs the guard again, without touching main, when npm view fails', () => {
    expect(flatSection).toContain(
      'comes from the network or the registry: run the guard again, without touching `main`',
    );
  });

  it('stops and empties <dir> when a check or a pack fails in the build container', () => {
    expect(flatSection).toContain('stop and empty `<dir>`');
    expect(flatSection).toContain('start the build container again, without touching `main`');
    expect(flatSection).toContain(
      'see "The build container stops before any publish" in "If something goes wrong"',
    );
  });

  it('checks <sha> again when the clone is not on it', () => {
    expect(flatSection).toContain('check `<sha>` against the `Commit:` line of the export');
  });

  it('says that starting the containers from Linux and macOS shells is not checked', () => {
    expect(flatSection).toContain('from any shell (not checked here)');
  });

  it('keeps the replacement of the public main out of the procedure itself', () => {
    expect(section).not.toContain('--force-with-lease');
  });

  it('dates the CHANGELOG entry on main, by pull request, before the export and the containers', () => {
    const dating = flatSection.indexOf(
      'date the `CHANGELOG.md` entry on `main` of the private repository, by pull request',
    );
    expect(dating).toBeGreaterThan(-1);
    expect(dating).toBeLessThan(flatSection.indexOf('**Container 1, build.**'));
    expect(flatSection).toContain('Export, push and publish on that same day');
    const reminder = flatSection.indexOf('otherwise the guard fails on the tag');
    expect(reminder).toBeGreaterThan(-1);
    expect(reminder).toBeLessThan(flatSection.indexOf('**Container 1, build.**'));
  });

  it('defines <sha> as the Commit: line of the export', () => {
    expect(flatSection).toContain(
      '`<sha>` is the full 40-character SHA of the `Commit:` line printed by the export',
    );
  });

  it('runs the guard right after the commit check and continues only on the expected refusal', () => {
    expect(flatSection).toContain('Continue only if it prints exactly these two lines');
  });

  it('continues to the login only if ARCHIVES-OK is printed', () => {
    expect(flatSection).toContain('Continue only if `ARCHIVES-OK` is printed');
  });

  it('logs in without pressing ENTER, from a terminal', () => {
    expect(flatSection).toContain('Do not press ENTER');
    expect(flatSection).toContain('`-it` is required');
    expect(flatSection).not.toContain('is not confirmed by that page');
    expect(flatSection).not.toContain('should print a URL');
    expect(flatSection).not.toMatch(/--browser/);
  });

  it('says the guard checks that the date is real, not that it is today', () => {
    expect(flatSection).toContain('checks only that the date is a real calendar date');
  });

  it('tags from a clone of the public repository, never from the private checkout', () => {
    expect(blocks).toContainEqual([
      'git clone git@github.com:LeraLam/boardwarden.git',
      'cd boardwarden',
      'git tag v0.1.0 <sha>',
      'git push origin v0.1.0',
    ]);
    expect(flatSection).toContain('never from the checkout of the private repository');
  });

  it('has no bare npm ci line anywhere in PUBLISHING.md', () => {
    expect(publishing).not.toMatch(/^npm ci$/m);
  });
});

describe('PUBLISHING.md: the public repository, on the account LeraLam', () => {
  const flat = publishing.replace(/\s+/g, ' ');
  const prerequisites = publishingSection('Prerequisites').replace(/\s+/g, ' ');
  const trusted = publishingSection('Trusted publishers');

  it('names LeraLam/boardwarden, and never the former address of the public repository', () => {
    expect(flat).toContain('The public repository is `LeraLam/boardwarden`');
    expect(publishing).not.toContain('boardwarden/boardwarden');
    expect(publishing).not.toContain('GitHub organization `boardwarden`');
  });

  it('orders the steps before the push: the remotes of the private clones, the empty public repository, private vulnerability reporting, the push', () => {
    const steps = [
      'In every clone of the private repository, point `origin` at its new name',
      'git remote set-url origin <new URL of the private repository>',
      'then run `git remote -v`',
      'Only then create `LeraLam/boardwarden` on GitHub, public and empty: no README, no license, no `.gitignore`',
      'Turn on private vulnerability reporting',
      'Push the export as its `main`',
    ];
    const at = steps.map((step) => prerequisites.indexOf(step));
    for (const [i, position] of at.entries()) expect(position, steps[i]).toBeGreaterThan(-1);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('gives the same order in the first release by hand, where the export is pushed', () => {
    const first = publishingSection('First release, 0.1.0, by hand').replace(/\s+/g, ' ');
    const steps = [
      'push the export as `main` of `LeraLam/boardwarden`',
      'Before that push too, set up the public repository in the order of "Prerequisites":',
      'every clone of the private repository points `origin` at its new name, checked with `git remote -v`;',
      'then create `LeraLam/boardwarden` on GitHub, public and empty;',
      'then turn on private vulnerability reporting;',
      'and only then push the export.',
      'Right after that push, before any announcement',
      '`<sha>` is the full 40-character SHA',
    ];
    const at = steps.map((step) => first.indexOf(step));
    for (const [i, position] of at.entries()) expect(position, steps[i]).toBeGreaterThan(-1);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('says why the remotes come first, citing GitHub', () => {
    expect(prerequisites).toContain(
      'from then on, a remote, a `gh` command or a link that still names `LeraLam/boardwarden` reaches the public repository',
    );
    expect(prerequisites).toContain('([renaming a repository][rename])');
    expect(publishing).toContain(
      '\n[rename]: https://docs.github.com/en/repositories/creating-and-managing-repositories/renaming-a-repository\n',
    );
    expect(publishingSection('Sources')).toContain('[Renaming a repository][rename]');
  });

  it('gives the trusted publishers the owner LeraLam and the repository boardwarden', () => {
    expect(trusted).toMatch(/^\| Organization or user \| `LeraLam` +\|$/m);
    expect(trusted).toMatch(/^\| Repository +\| `boardwarden` +\|$/m);
    for (const name of PUBLISH_ORDER) {
      expect(trusted).toContain(
        `\nnpm trust github ${name} --repo LeraLam/boardwarden --file release.yml --env release --allow-publish\n`,
      );
    }
  });
});

describe('PUBLISHING.md: internal references', () => {
  const flat = publishing.replace(/\s+/g, ' ');

  it('states in the guard list that each internal reference is ^X.Y.Z, in every dependency field', () => {
    expect(flat).toContain(
      'each `@boardwarden/*` reference, in every dependency field, is `^X.Y.Z` and nothing else',
    );
  });

  it('no longer calls the internal links exact', () => {
    expect(flat).not.toMatch(/exact (and|peer|dependency)/i);
    expect(flat).not.toMatch(/pinned exactly|exact version|exact pins?\b/i);
    expect(flat).not.toMatch(/pin each other/i);
  });

  it('tells the version bump to rewrite the internal references, the examples and the READMEs', () => {
    expect(flat).toContain('The bump rewrites every internal reference to `^<new version>`');
    expect(flat).toContain('every `examples/*/package.json`');
    expect(flat).toContain('`packages/*/README.md`');
    expect(flat).not.toContain('`examples/threejs/package.json`');
  });

  it('names in step 1 every file that holds the current version, and only paths that exist', () => {
    const later = publishing.slice(publishing.indexOf('## Later releases, from CI'));
    const stepOne = later.slice(0, later.indexOf('\n2. '));
    const manifest = readFileSync(join(root, 'packages', 'core', 'package.json'), 'utf8');
    const { version } = JSON.parse(manifest) as { version: string };
    // PUBLISHING.md quotes versions as examples, and the guard tests build fixtures at their own.
    // CHANGELOG.md: an entry may quote the range of its own version, and it is never rewritten.
    const notBumped = ['PUBLISHING.md', 'test/release.test.ts', 'CHANGELOG.md'];
    const named = captures(stepOne, /`([\w./*-]+\/[\w./*-]+|[\w.-]+\.json)`/g).map((path) =>
      pathPattern(path ?? ''),
    );
    // `^<version>` in any file; the plain `"<version>"` in JSON files (manifests, examples, lock).
    const holds = (file: string): boolean => {
      const text = readFileSync(join(root, file), 'utf8');
      return (
        text.includes(`^${version}`) || (file.endsWith('.json') && text.includes(`"${version}"`))
      );
    };
    const files = repositoryFiles();
    const holders = files.filter((file) => !notBumped.includes(file) && holds(file));
    expect(holders.filter((file) => !named.some((pattern) => pattern.test(file)))).toEqual([]);
    const stale = named.filter((pattern) => !files.some((file) => pattern.test(file)));
    expect(stale.map(String)).toEqual([]);
  });

  it('says the guard refuses an alias of an internal package', () => {
    expect(flat).toContain('no other name is an alias of one');
  });
});

describe('PUBLISHING.md: if something goes wrong', () => {
  const flat = publishing.replace(/\s+/g, ' ');
  const blocks = [...publishing.matchAll(/```sh\n([\s\S]*?)\n```/g)].map(([, text]) =>
    (text ?? '').split('\n'),
  );

  it('checks with npm view which packages of 0.1.0 are already on the registry', () => {
    expect(blocks).toContainEqual(PUBLISH_ORDER.map((name) => `npm view ${name}@0.1.0 version`));
  });

  it('stops on a refusal of the content of a package, before any other publish', () => {
    expect(flat).toContain('stop: publish nothing more');
  });

  it('replaces the public main as a rare way back, when the build container stops', () => {
    expect(flat).toContain('**The build container stops before any publish**');
    expect(flat).toContain(
      'If the cause is the network or the registry, start the build container again',
    );
    expect(flat).toContain('Otherwise the commit is at fault');
    expect(flat).toContain('`git branch -D public/v0.1.0`');
    // A new export without these steps could leave without gitleaks. The procedure is named, not its
    // file, which the export leaves out of the public repository.
    expect(flat).toContain(
      "export again, following the maintainer's export procedure (pull the fixed `main`, export, look at the commit, gitleaks, check and guard). Then replace `main`",
    );
    expect(blocks).toContainEqual([
      'git push --force-with-lease=main:<old sha> git@github.com:LeraLam/boardwarden.git public/v0.1.0:refs/heads/main',
    ]);
  });

  it('defines <old sha>, and stops when a branch rule blocks the replacement', () => {
    expect(flat).toContain('`<old sha>` is the `<sha>` of the refused export');
    expect(flat).toContain(
      '`git ls-remote git@github.com:LeraLam/boardwarden.git refs/heads/main`',
    );
    expect(flat).toContain('If such a rule blocks the push, stop');
  });

  it('stops on any npm view output other than 0.1.0 or E404', () => {
    expect(flat).toContain('Any other output');
  });

  it('says a package missing from the registry after 0.1.0 can only be published by hand', () => {
    expect(flat).toContain('can only be published by hand');
  });

  it('cites the one unpublishing page it read', () => {
    expect(flat).not.toContain('The two pages');
  });
});

describe('PUBLISHING.md and the workflows: the files of each archive', () => {
  const manifests = readdirSync(join(root, 'packages'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(
      (entry) =>
        JSON.parse(readFileSync(join(root, 'packages', entry.name, 'package.json'), 'utf8')) as {
          name: string;
          files: string[];
        },
    );
  const entries = [...new Set(manifests.flatMap((manifest) => manifest.files))];
  /** The short names of the packages whose `files` field holds this entry, sorted. */
  const holders = (entry: string): string[] =>
    manifests
      .filter((manifest) => manifest.files.includes(entry))
      .map((manifest) => manifest.name.replace('@boardwarden/', ''))
      .sort();

  /** The comment lines right above a step, joined, without their `#`. */
  const commentAbove = (text: string, step: string): string => {
    const lines = text.split('\n');
    const at = lines.findIndex((line) => line.trim() === step);
    const comment: string[] = [];
    for (let i = at - 1; at > 0 && i >= 0 && /^\s*#/.test(lines[i] ?? ''); i -= 1) {
      comment.unshift((lines[i] ?? '').replace(/^\s*#\s?/, ''));
    }
    return comment.join(' ');
  };

  /**
   * The packages a text ties to an entry: the names after the first " for " that follows the
   * entry, up to the next comma or full stop, without backticks or scope, sorted.
   */
  const tiedTo = (text: string, entry: string): string[] => {
    const escaped = entry.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    const at = text.search(new RegExp(`\\b${escaped}\\b`));
    const rest = at === -1 ? '' : text.slice(at);
    const list = / for ([^,.]+)/.exec(rest)?.[1] ?? '';
    return list
      .split(/\band\b/)
      .map((name) => name.replace(/[`\s]/g, '').replace('@boardwarden/', ''))
      .filter((name) => name !== '')
      .sort();
  };

  const texts: [string, string][] = [
    ['PUBLISHING.md, section "Checks"', publishingSection('Checks').replace(/\s+/g, ' ')],
    ['ci.yml', commentAbove(ciWorkflow, '- run: npm run pack:check')],
    ['release.yml', commentAbove(workflow, '- run: npm run pack:check')],
  ];

  it('reads the files of the six packages, and the three texts', () => {
    expect(manifests).toHaveLength(6);
    expect(entries).toEqual(expect.arrayContaining(['dist', 'README.md', 'LICENSE']));
    for (const [name, text] of texts) expect(text, name).toContain('package.json');
  });

  it.each(texts)('%s names every entry of the files field of each package', (_name, text) => {
    const missing = entries.filter(
      (entry) => !new RegExp(`\\b${entry.replace(/[.]/g, '\\.')}\\b`).test(text),
    );
    expect(missing).toEqual([]);
  });

  it.each(texts)(
    '%s ties each entry that only some packages have to exactly those packages',
    (_name, text) => {
      const partial = entries.filter((entry) => holders(entry).length < manifests.length);
      expect(partial.length).toBeGreaterThan(0);
      for (const entry of partial) expect(tiedTo(text, entry), entry).toEqual(holders(entry));
    },
  );
});

describe('PUBLISHING.md: private vulnerability reporting', () => {
  const flat = publishing.replace(/\s+/g, ' ');
  const protecting = publishingSection('Protecting releases on GitHub').replace(/\s+/g, ' ');
  const security = readFileSync(join(root, 'SECURITY.md'), 'utf8');

  it('turns it on first, before the tag ruleset, with the path the GitHub docs give', () => {
    const at = protecting.indexOf('**Private vulnerability reporting.**');
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(protecting.indexOf('**A tag ruleset on `v*`.**'));
    expect(protecting).toContain(
      'Right after creating `LeraLam/boardwarden`, before pushing the export and before any announcement, turn on private vulnerability reporting',
    );
    expect(protecting).toContain(
      'in the "Security and quality" section of the sidebar, click "Advanced Security"; under "Advanced Security", to the right of "Private vulnerability reporting", click **Enable**',
    );
  });

  // The order of the prerequisites turns it on before the push; the first release names it
  // where the export is pushed, and checks it right after.
  it('is named in the first release by hand where the export is pushed: on since the creation, checked right after the push, with a pointer to its subsection', () => {
    const first = publishingSection('First release, 0.1.0, by hand').replace(/\s+/g, ' ');
    const push = first.indexOf('push the export as `main` of `LeraLam/boardwarden`');
    const before = first.indexOf(
      'then turn on private vulnerability reporting; and only then push the export.',
    );
    const checked = first.indexOf(
      'Right after that push, before any announcement, check that the Security tab of `LeraLam/boardwarden` shows **Report a vulnerability**, and turn private vulnerability reporting on if it does not (see "Private vulnerability reporting" in "Protecting releases on GitHub")',
    );
    expect(push).toBeGreaterThan(-1);
    expect(before).toBeGreaterThan(push);
    expect(checked).toBeGreaterThan(before);
    // In the paragraph of the push, before the build container and any publish.
    expect(checked).toBeLessThan(first.indexOf('`<sha>` is the full 40-character SHA'));
    expect(first).not.toContain('Right after that push, before any announcement, turn on');
  });

  it('is named first among the settings to set up before the tag is pushed', () => {
    const flat = publishing.replace(/\s+/g, ' ');
    const at = flat.indexOf('set up "Protecting releases on GitHub" (');
    expect(at).toBeGreaterThan(-1);
    const list = flat.slice(at, flat.indexOf(')', at));
    expect(list).toContain(
      'private vulnerability reporting, on since the public repository was created,',
    );
    expect(list).not.toContain('since the export was pushed');
    const reporting = list.indexOf('private vulnerability reporting');
    expect(reporting).toBeGreaterThan(-1);
    expect(reporting).toBeLessThan(list.indexOf('the tag ruleset'));
    expect(list.indexOf('the tag ruleset')).toBeLessThan(list.indexOf('the `release` environment'));
  });

  it('names the button SECURITY.md sends reporters to, which exists only with the setting on', () => {
    expect(security).toContain('**Report a vulnerability**');
    expect(protecting).toContain('**Report a vulnerability**');
  });

  it('cites the GitHub page in Sources, at its canonical address', () => {
    // The former address, under security-advisories/, answers 301 to this one.
    expect(publishing).toContain(
      '\n[pvr]: https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/configure-vulnerability-reporting/configure-for-a-repository\n',
    );
    expect(publishingSection('Sources')).toContain(
      '[Configuring private vulnerability reporting for a repository][pvr]',
    );
    expect(flat).toContain('click **Enable** ([private vulnerability reporting][pvr])');
  });
});
