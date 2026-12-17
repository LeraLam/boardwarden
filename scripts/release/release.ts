/**
 * Release guard and provenance check, run by the release workflow.
 *
 * Self-contained on purpose: Node built-ins only, erasable TypeScript only, so that
 * `node scripts/release/release.ts` runs it as is, before any dependency is installed.
 */
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Registry {
  /** Whether name@version is on the registry. */
  isPublished(name: string, version: string): Promise<boolean>;
  /** dist.attestations of name@version, or undefined when the registry shows none (yet). */
  attestations(name: string, version: string): Promise<unknown>;
}

/** What a release will do; package names, in the publication order (PUBLISH_ORDER). */
export interface Plan {
  version: string;
  publish: string[];
  skip: string[];
}

export interface PlanOptions {
  root: string;
  tag: string;
  npmVersion: string;
  repository?: string;
  registry: Registry;
  /** Retry settings of the provenance check on packages already published. */
  attempts?: number;
  delayMs?: number;
  wait?: (ms: number) => Promise<void>;
}

export interface ProvenanceOptions {
  name: string;
  version: string;
  registry: Registry;
  attempts?: number;
  delayMs?: number;
  wait?: (ms: number) => Promise<void>;
}

export interface NpmResult {
  code: number;
  stdout: string;
}

export interface MainDeps {
  root: string;
  env: Record<string, string | undefined>;
  registry: Registry;
  npmVersion: () => Promise<string>;
  log: (line: string) => void;
  error: (line: string) => void;
  wait?: (ms: number) => Promise<void>;
}

/**
 * The publication order: a package comes after the ones it depends on. It must match the
 * "Order" list of PUBLISHING.md and the publish steps of .github/workflows/release.yml.
 */
export const PUBLISH_ORDER: readonly string[] = [
  '@boardwarden/core',
  '@boardwarden/server',
  '@boardwarden/store-jsonl',
  '@boardwarden/client',
  '@boardwarden/replay',
  '@boardwarden/three',
];
const ORDER_NOTE =
  'the publication order lives in PUBLISH_ORDER (scripts/release/release.ts) and must match PUBLISHING.md and .github/workflows/release.yml';

const SCOPE = '@boardwarden/';
const PACKAGE_NAME = /^@boardwarden\/[a-z0-9][a-z0-9-]*$/;
/** Versions published by hand, so without a provenance attestation (see PUBLISHING.md). */
const PUBLISHED_BY_HAND = new Set(['0.1.0']);
const MIN_NPM = [11, 5, 1] as const;
const PLAIN_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const DEPENDENCY_FIELDS = [
  'dependencies',
  'peerDependencies',
  'devDependencies',
  'optionalDependencies',
] as const;
const USAGE = 'Usage: node scripts/release/release.ts guard <tag> | provenance <name> <version>';

interface Workspace {
  name: string;
  version: string;
  manifest: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function checkNpm(npmVersion: string): void {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(npmVersion);
  const parts = match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
  if (!parts) {
    throw new Error(`Cannot read the npm version "${npmVersion}"`);
  }
  for (let i = 0; i < 3; i++) {
    const have = parts[i] ?? 0;
    const need = MIN_NPM[i] ?? 0;
    if (have > need) return;
    if (have < need) {
      throw new Error(
        `npm ${npmVersion} is too old: trusted publishing needs npm ${MIN_NPM.join('.')} or newer`,
      );
    }
  }
}

/** Position in the publication order; a name outside PUBLISH_ORDER comes after the others. */
function rank(name: string): number {
  const index = PUBLISH_ORDER.indexOf(name);
  return index === -1 ? PUBLISH_ORDER.length : index;
}

function inPublicationOrder(a: string, b: string): number {
  return rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0);
}

/** Reads one manifest; throws when it cannot be used. */
function readWorkspace(file: string): Workspace {
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read ${file}: ${errorMessage(error)}`, { cause: error });
  }
  if (!isRecord(manifest) || typeof manifest.name !== 'string') {
    throw new Error(`${file} has no name`);
  }
  if (!PACKAGE_NAME.test(manifest.name)) {
    throw new Error(
      `Workspace name "${manifest.name}" (in ${file}) must match ${String(PACKAGE_NAME)}`,
    );
  }
  const version = manifest.version;
  if (typeof version !== 'string') {
    throw new Error(`${manifest.name} has no version`);
  }
  return { name: manifest.name, version, manifest };
}

/**
 * The package a broken manifest stands for: its own name when it has a valid one, else the
 * one its directory implies (packages/core is @boardwarden/core).
 */
function brokenName(file: string, directory: string): string {
  try {
    const manifest: unknown = JSON.parse(readFileSync(file, 'utf8'));
    const name = isRecord(manifest) ? manifest.name : undefined;
    if (typeof name === 'string' && PACKAGE_NAME.test(name)) return name;
  } catch {
    // Unreadable or not JSON: the directory is all there is to go by.
  }
  return `${SCOPE}${directory}`;
}

/**
 * The usable workspaces, in the publication order; what cannot be read goes to `problems`, and
 * the package it stands for to `broken` (present, but not usable).
 */
function readWorkspaces(root: string, problems: string[], broken: Set<string>): Workspace[] {
  const packagesDir = join(root, 'packages');
  const workspaces: Workspace[] = [];
  try {
    for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
      const file = join(packagesDir, entry.name, 'package.json');
      if (!entry.isDirectory() || !existsSync(file)) continue;
      try {
        workspaces.push(readWorkspace(file));
      } catch (error) {
        problems.push(errorMessage(error));
        broken.add(brokenName(file, entry.name));
      }
    }
  } catch (error) {
    problems.push(`Cannot read ${packagesDir}: ${errorMessage(error)}`);
  }
  return workspaces.sort((a, b) => inPublicationOrder(a.name, b.name));
}

function isRealDate(year: number, month: number, day: number): boolean {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

function checkChangelog(root: string, version: string): void {
  const file = join(root, 'CHANGELOG.md');
  if (!existsSync(file)) {
    throw new Error(`CHANGELOG.md is missing (looked for ${file})`);
  }
  const prefix = `## [${version}] - `;
  const found = readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .some((line) => {
      if (!line.startsWith(prefix)) return false;
      const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(line.slice(prefix.length));
      return date !== null && isRealDate(Number(date[1]), Number(date[2]), Number(date[3]));
    });
  if (!found) {
    throw new Error(
      `CHANGELOG.md has no line "## [${version}] - YYYY-MM-DD" with a real calendar date`,
    );
  }
}

function checkRepository(workspace: Workspace, repository: string): void {
  const expected = `https://github.com/${repository}`;
  const repo = workspace.manifest.repository;
  const url = isRecord(repo) ? repo.url : undefined;
  if (typeof url !== 'string') {
    throw new Error(`${workspace.name} has no repository.url (expected ${expected})`);
  }
  const normalized = url.replace(/^git\+/, '').replace(/\.git$/, '');
  if (normalized !== expected) {
    throw new Error(
      `${workspace.name}: repository.url "${url}" does not match ${expected} (case-sensitive: npm checks provenance against it)`,
    );
  }
}

class MissingProvenanceError extends Error {
  readonly attempts: number;

  constructor(message: string, attempts: number) {
    super(message);
    this.attempts = attempts;
  }
}

/** One Error that lists every problem found. */
function refusal(problems: string[]): Error {
  return new Error(
    `The release is refused:\n${problems.map((problem) => `- ${problem}`).join('\n')}`,
  );
}

/**
 * Validates the release and decides which packages to publish, in the publication order.
 * Reports every problem at once (static checks first, the registry is not asked while there is
 * one); a registry failure is rethrown as it is.
 */
export async function planRelease(options: PlanOptions): Promise<Plan> {
  const { root, tag, npmVersion, repository, registry, attempts, delayMs, wait } = options;
  const problems: string[] = [];
  const attempt = (check: () => void): void => {
    try {
      check();
    } catch (error) {
      problems.push(errorMessage(error));
    }
  };

  attempt(() => {
    checkNpm(npmVersion);
  });
  const checked = problems.length;
  const broken = new Set<string>();
  const workspaces = readWorkspaces(root, problems, broken);
  const first = workspaces[0];
  if (!first) {
    if (problems.length === checked)
      problems.push(`No workspace found in ${join(root, 'packages')}`);
    throw refusal(problems);
  }

  const names = new Set(workspaces.map((workspace) => workspace.name));
  for (const { name } of workspaces) {
    if (!PUBLISH_ORDER.includes(name)) {
      problems.push(
        `${name} is not in PUBLISH_ORDER, so the release workflow has no step to publish it (${ORDER_NOTE})`,
      );
    }
  }
  for (const name of PUBLISH_ORDER) {
    if (!names.has(name) && !broken.has(name)) {
      problems.push(`PUBLISH_ORDER lists ${name}, but no workspace has that name (${ORDER_NOTE})`);
    }
  }

  const version = first.version;
  for (const workspace of workspaces) {
    if (workspace.version !== version) {
      problems.push(
        `${workspace.name} is at version ${workspace.version} but ${first.name} is at ${version}: all packages must share one version`,
      );
    }
  }
  if (!PLAIN_VERSION.test(version)) {
    problems.push(
      `Version ${version} is not a plain MAJOR.MINOR.PATCH (a prerelease would be tagged latest by npm)`,
    );
  }
  if (tag !== `v${version}`) {
    problems.push(`The tag ${tag} does not match the package version: expected v${version}`);
  }
  for (const workspace of workspaces) {
    for (const field of DEPENDENCY_FIELDS) {
      const dependencies = workspace.manifest[field];
      if (!isRecord(dependencies)) continue;
      for (const [dependency, range] of Object.entries(dependencies)) {
        if (dependency.startsWith(SCOPE) && range !== `^${version}`) {
          problems.push(
            `${workspace.name} depends on ${dependency} ${String(range)} (in ${field}): expected ^${version}`,
          );
        } else if (
          !dependency.startsWith(SCOPE) &&
          typeof range === 'string' &&
          range.includes(SCOPE)
        ) {
          // An alias (`"c": "npm:@boardwarden/core@0.1.1"`) would escape the check above.
          problems.push(
            `${workspace.name} depends on ${dependency} ${range} (in ${field}): an alias of an @boardwarden package; name it by its own name, at ^${version}`,
          );
        }
      }
    }
  }
  if (repository !== undefined) {
    for (const workspace of workspaces) {
      attempt(() => {
        checkRepository(workspace, repository);
      });
    }
  }
  attempt(() => {
    checkChangelog(root, version);
  });
  if (problems.length > 0) throw refusal(problems);

  const onRegistry = new Map<string, boolean>();
  for (const name of PUBLISH_ORDER) onRegistry.set(name, await registry.isPublished(name, version));
  const publish = PUBLISH_ORDER.filter((name) => onRegistry.get(name) !== true);
  const skip = PUBLISH_ORDER.filter((name) => onRegistry.get(name) === true);

  if (PUBLISHED_BY_HAND.has(version)) {
    if (publish.length > 0) {
      throw refusal([
        `${version} is published by hand, never from CI (see PUBLISHING.md, "First release, ${version}, by hand"); not on the registry yet: ${publish.join(', ')}. Publish them by hand, then re-run this job.`,
      ]);
    }
    return { version, publish, skip };
  }

  for (const name of skip) {
    try {
      await checkProvenance({
        name,
        version,
        registry,
        ...(attempts === undefined ? {} : { attempts }),
        ...(delayMs === undefined ? {} : { delayMs }),
        ...(wait === undefined ? {} : { wait }),
      });
    } catch (error) {
      if (!(error instanceof MissingProvenanceError)) throw error;
      problems.push(
        `${name}@${version} is already on the registry without a provenance attestation: only ${[...PUBLISHED_BY_HAND].join(', ')} ${PUBLISHED_BY_HAND.size === 1 ? 'was' : 'were'} published by hand (see PUBLISHING.md); deprecate this version and release a new one (no provenance attestation after ${String(error.attempts)} attempts)`,
      );
    }
  }
  if (problems.length > 0) throw refusal(problems);
  return { version, publish, skip };
}

function hasProvenance(attestations: unknown): boolean {
  if (!isRecord(attestations)) return false;
  const provenance = attestations.provenance;
  if (!isRecord(provenance)) return false;
  const type = provenance.predicateType;
  return typeof type === 'string' && type.startsWith('https://slsa.dev/provenance/');
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

/** Resolves once the registry shows a SLSA provenance attestation; it can lag after a publish. */
export async function checkProvenance(options: ProvenanceOptions): Promise<void> {
  const { name, version, registry, attempts = 10, delayMs = 15000, wait = sleep } = options;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (hasProvenance(await registry.attestations(name, version))) return;
    if (attempt < attempts) await wait(delayMs);
  }
  throw new MissingProvenanceError(
    `${name}@${version}: no provenance attestation found after ${String(attempts)} attempts`,
    attempts,
  );
}

export function runNpm(args: string[]): Promise<NpmResult> {
  return new Promise((done, fail) => {
    execFile('npm', args, { maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      if (!error) {
        done({ code: 0, stdout });
      } else if (typeof error.code === 'number') {
        done({ code: error.code, stdout });
      } else {
        fail(new Error(`npm ${args.join(' ')} could not run`, { cause: error }));
      }
    });
  });
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** `npm view <spec> <field>`: the stdout on success, undefined on E404, a rejection otherwise. */
async function view(
  run: (args: string[]) => Promise<NpmResult>,
  spec: string,
  field: string,
): Promise<string | undefined> {
  const { code, stdout } = await run(['view', spec, field, '--json', '--prefer-online']);
  if (code === 0) return stdout;
  const body = parseJson(stdout);
  const error = isRecord(body) ? body.error : undefined;
  const errorCode = isRecord(error) ? error.code : undefined;
  if (errorCode === 'E404') return undefined;
  if (typeof errorCode === 'string') {
    const summary = isRecord(error) && typeof error.summary === 'string' ? error.summary : '';
    throw new Error(`npm view ${spec} failed: ${errorCode} ${summary}`.trimEnd());
  }
  throw new Error(`npm view ${spec} failed with exit code ${String(code)}`);
}

/** The npm registry, queried through the npm CLI. */
export function npmRegistry(run: (args: string[]) => Promise<NpmResult> = runNpm): Registry {
  return {
    async isPublished(name, version) {
      const spec = `${name}@${version}`;
      const stdout = await view(run, spec, 'version');
      if (stdout === undefined) return false;
      if (parseJson(stdout) !== version) {
        throw new Error(`npm view ${spec} printed an unexpected answer: ${stdout.trim()}`);
      }
      return true;
    },
    async attestations(name, version) {
      const spec = `${name}@${version}`;
      const stdout = await view(run, spec, 'dist.attestations');
      if (stdout === undefined || stdout.trim() === '') return undefined;
      const parsed = parseJson(stdout);
      if (parsed === undefined) {
        throw new Error(`npm view ${spec} printed an answer that is not JSON: ${stdout.trim()}`);
      }
      return parsed;
    },
  };
}

async function guard(tag: string, deps: MainDeps): Promise<void> {
  const { root, env, registry, log } = deps;
  if (env.GITHUB_REPOSITORY === undefined) {
    log('GITHUB_REPOSITORY is not set: repository.url check skipped.');
  }
  const plan = await planRelease({
    root,
    tag,
    npmVersion: await deps.npmVersion(),
    registry,
    ...(deps.wait ? { wait: deps.wait } : {}),
    ...(env.GITHUB_REPOSITORY === undefined ? {} : { repository: env.GITHUB_REPOSITORY }),
  });
  log(`Release ${plan.version} (tag ${tag}).`);
  if (plan.publish.length > 0) log(`Will publish: ${plan.publish.join(', ')}`);
  if (plan.skip.length > 0) log(`Already on the registry, skipped: ${plan.skip.join(', ')}`);
  if (plan.publish.length === 0) {
    log('Every package is already on the registry: nothing will be published.');
  }
  const lines = [`version=${plan.version}`];
  for (const name of PUBLISH_ORDER) {
    lines.push(`${name.slice(SCOPE.length)}=${plan.skip.includes(name) ? 'skip' : 'publish'}`);
  }
  const outputFile = env.GITHUB_OUTPUT;
  if (outputFile) appendFileSync(outputFile, lines.join('\n') + '\n');
  else lines.forEach(log);
}

/** Runs a command (`guard <tag>` or `provenance <name> <version>`); returns the exit code. */
export async function main(argv: string[], deps: MainDeps): Promise<number> {
  try {
    const [command, first, second, ...rest] = argv;
    if (command === 'guard' && first !== undefined && second === undefined) {
      await guard(first, deps);
    } else if (
      command === 'provenance' &&
      first !== undefined &&
      second !== undefined &&
      rest.length === 0
    ) {
      if (!PACKAGE_NAME.test(first)) {
        deps.error(`Invalid package name "${first}": expected ${String(PACKAGE_NAME)}`);
        return 1;
      }
      if (!PLAIN_VERSION.test(second)) {
        deps.error(`Invalid version "${second}": expected a plain MAJOR.MINOR.PATCH`);
        return 1;
      }
      await checkProvenance({
        name: first,
        version: second,
        registry: deps.registry,
        ...(deps.wait ? { wait: deps.wait } : {}),
      });
      deps.log(`${first}@${second}: provenance attestation found.`);
    } else {
      deps.error(USAGE);
      return 1;
    }
    return 0;
  } catch (error) {
    deps.error(errorMessage(error));
    return 1;
  }
}

export function npmVersionFromCli(): Promise<string> {
  return new Promise((done, fail) => {
    execFile('npm', ['--version'], (error, stdout) => {
      if (error) fail(new Error('npm --version could not run', { cause: error }));
      else done(stdout.trim());
    });
  });
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2), {
    root: fileURLToPath(new URL('../..', import.meta.url)),
    env: process.env,
    registry: npmRegistry(),
    npmVersion: npmVersionFromCli,
    log: (line) => {
      console.log(line);
    },
    error: (line) => {
      console.error(line);
    },
  });
}
