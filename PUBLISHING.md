# Publishing

The six packages are published together, at the same version, to the public npm registry under
the `@boardwarden` scope. Two regimes apply:

- **0.1.0 is published by hand** by the maintainer, from a fresh clone of the public repository,
  built in one throwaway `node:26` container and published from a second one, with two-factor
  authentication and without provenance.
- **From 0.1.1, `.github/workflows/release.yml` publishes** when a `vX.Y.Z` tag is pushed. It
  uses npm trusted publishing (OIDC), with provenance, and needs no npm token and no secret.

Staged publishing (`npm stage publish`) is not used.

The public repository is `LeraLam/boardwarden`, on the maintainer's GitHub account, created by
exporting the private repository in one commit.

## Prerequisites

- An npm account with two-factor authentication enabled.
- Publish rights on the `@boardwarden` scope. On npm, creating a user account or an organization
  grants a scope that matches its name ([scopes]): create the npm organization `boardwarden` if
  it does not exist yet, and give the account publish rights in it.
- Docker. Every Node command below runs in a `node:26` container, never with a Node installed on
  the workstation.
- In each `package.json`, `repository.url` set to
  `git+https://github.com/LeraLam/boardwarden.git`. npm requires it to match the GitHub
  repository exactly ([trusted publishers][tp]) and, for provenance, to be a public repository
  that matches, case included, the one the job runs from ([provenance][prov]).
- A `CHANGELOG.md` entry `## [X.Y.Z] - YYYY-MM-DD`, dated on the day of publication.
- The public repository `LeraLam/boardwarden`, set up in this order. It takes the former name of
  the private repository, which was renamed, and GitHub redirects the former name of a renamed
  repository only until another repository takes it ([renaming a repository][rename]): from then
  on, a remote, a `gh` command or a link that still names `LeraLam/boardwarden` reaches the public
  repository.
  1. In every clone of the private repository, point `origin` at its new name with
     `git remote set-url origin <new URL of the private repository>`, then run `git remote -v` and
     check that every line shows the new name.
  2. Only then create `LeraLam/boardwarden` on GitHub, public and empty: no README, no license, no
     `.gitignore`.
  3. Turn on private vulnerability reporting (see "Protecting releases on GitHub").
  4. Push the export as its `main` (see "First release, 0.1.0, by hand").

## Checks

```sh
npm ci --ignore-scripts
npm run check
npm run pack:check
```

These commands run inside the build container (see "First release, 0.1.0, by hand"), never with a
Node installed on the workstation.

Each archive listed by `pack:check` must contain only `dist/`, `README.md`, `LICENSE` and
`package.json`, plus `AGENTS.md` and `llms.txt` for `@boardwarden/core` and `@boardwarden/server`,
and `bin/` for `@boardwarden/replay`. Stop if anything else appears.

## Order

Publish in dependency order, so that every dependency exists on the registry first:

1. `@boardwarden/core`
2. `@boardwarden/server`
3. `@boardwarden/store-jsonl`
4. `@boardwarden/client`
5. `@boardwarden/replay`
6. `@boardwarden/three`

Scoped packages are private by default ([scopes]). Each `package.json` sets
`publishConfig.access` to `public`, a value npm applies at publish time ([package.json]), so no
`--access` flag is needed.

## First release, 0.1.0, by hand

Why by hand: npm only lets you attach a trusted publisher to a package that already exists ("The
package you're configuring must already exist on the npm registry", [`npm trust`][trust]), and
provenance needs a supported cloud CI/CD provider with a cloud-hosted runner, so a publish from a
workstation has none ([provenance][prov]).

Two containers, like the two jobs of `release.yml` (see "Later releases, from CI"): one builds and
is never logged in, the other publishes and has no project code. Why: no npm credential then ever
exists where the project or its devDependencies run (`npm run check` runs their code), and
`npm publish` of an archive runs no lifecycle script, unlike a publish from a directory, which
would run the `prepack` script of each package after the login (npm CLI source, listed under
Sources; same finding as in "What the workflow relies on"). The `publishConfig.access: public` of
each archive applies, as in "Order".

**Date the entry first.** The commit that is exported, packed and tagged must already contain
`release.yml`, the six `repository.url` naming `LeraLam/boardwarden`, and the dated
`## [0.1.0] - YYYY-MM-DD` entry of `CHANGELOG.md`; otherwise the guard fails on the tag. So, on
the day planned for the publication, date the `CHANGELOG.md` entry on `main` of the private
repository, by pull request, then export that `main` and push the export as `main` of
`LeraLam/boardwarden`. Before that push, the export procedure runs the same guard on the
exported tree, and pushes only on the two lines quoted under "Container 1, build" below. Before
that push too, set up the public repository in the order of "Prerequisites": every clone of the
private repository points `origin` at its new name, checked with `git remote -v`; then create
`LeraLam/boardwarden` on GitHub, public and empty; then turn on private vulnerability reporting;
and only then push the export. Right after that push, before any announcement, check that the
Security tab of `LeraLam/boardwarden` shows **Report a vulnerability**, and turn private
vulnerability reporting on if it does not (see "Private vulnerability reporting" in "Protecting
releases on GitHub").
Export, push and publish on that same day: the entry gives the day of publication (see
"Prerequisites").
The guard checks only that the date is a real calendar date, not that it is today: check the date
by hand.

`<sha>` is the full 40-character SHA of the `Commit:` line printed by the export. Once the export
is pushed, it is the `main` of `LeraLam/boardwarden`. Write it down: the build container and
the tag use it.

On the workstation, create a new, empty directory `<dir>`, given as an absolute path. It carries the
archives from one container to the other. On Windows, start both containers from PowerShell, with
`<dir>` written as `C:\Users\<you>\boardwarden-0.1.0` (mounts checked with Docker Desktop on
2026-12-16); on Linux and macOS, from any shell (not checked here). Not from the Git Bash window:
during the review of this page (2026-12-16, not reproduced here), `-it` failed there with "cannot
attach stdin to a TTY-enabled container because stdin is not a terminal", and `winpty` rewrote the
container paths. Both containers need `-it`, and whether it works in your shell is not checked here:
before the day of the publication, run this in the shell you will use; it must start and end without
an error:

```sh
docker run --rm -it node:26 true
```

**Container 1, build.** Start a throwaway container with `<dir>` mounted. You never log in here:

```sh
docker run --rm -it -v "<dir>:/tarballs" node:26 bash
```

Inside the container, type the lines one at a time, and stop at the first one that fails or prints
something unexpected:

```sh
git clone https://github.com/LeraLam/boardwarden.git
cd boardwarden
git checkout --detach <sha>
git rev-parse HEAD
GITHUB_REPOSITORY=LeraLam/boardwarden node scripts/release/release.ts guard v0.1.0
npm ci --ignore-scripts
npm run check
npm run pack:check
npm pack --ignore-scripts --pack-destination /tarballs --workspace @boardwarden/core
npm pack --ignore-scripts --pack-destination /tarballs --workspace @boardwarden/server
npm pack --ignore-scripts --pack-destination /tarballs --workspace @boardwarden/store-jsonl
npm pack --ignore-scripts --pack-destination /tarballs --workspace @boardwarden/client
npm pack --ignore-scripts --pack-destination /tarballs --workspace @boardwarden/replay
npm pack --ignore-scripts --pack-destination /tarballs --workspace @boardwarden/three
cd /tarballs
sha256sum -- *.tgz > SHA256SUMS
sha256sum SHA256SUMS
exit
```

`git checkout --detach <sha>` puts the clone on that commit, and `git rev-parse HEAD` prints the
commit that will be packed. If it differs from `<sha>`, stop: check `<sha>` against the `Commit:`
line of the export, empty `<dir>` and start again. The tag is created on that SHA below, not on a
branch head that may have moved since.

The guard that follows confirms the guard run on the exported tree before the push: it is the one
CI runs on the tag (see "What release.yml does"). It uses Node built-ins only and needs no login,
and it reads the registry (`npm view`) only once every other check passes. Before 0.1.0 is on
the registry it can only refuse. Continue only if it prints exactly these two lines, the second
naming the six packages:

```text
The release is refused:
- 0.1.0 is published by hand, never from CI (see PUBLISHING.md, "First release, 0.1.0, by hand"); not on the registry yet: @boardwarden/core, @boardwarden/server, @boardwarden/store-jsonl, @boardwarden/client, @boardwarden/replay, @boardwarden/three. Publish them by hand, then re-run this job.
```

A line `npm view @boardwarden/<name>@0.1.0 failed: …`, without `The release is refused:`, comes
from the network or the registry: run the guard again, without touching `main` (checked with
`--network none` on 2026-12-16: `npm view @boardwarden/core@0.1.0 failed: EAI_AGAIN …`). Any other
line, for example `CHANGELOG.md has no line "## [0.1.0] - YYYY-MM-DD" with a real calendar date`,
means the commit is not ready: exit the container, nothing is packed or published yet, and see
"The build container stops before any publish" in "If something goes wrong".

- If `npm ci`, `npm run check`, `npm run pack:check` or `npm pack` fails, stop and empty `<dir>`:
  nothing is published at this stage. If the cause is the network or the registry, start the build
  container again, without touching `main`. Otherwise see "The build container stops before any
  publish" in "If something goes wrong".
- Write down the last hash, the SHA-256 of `SHA256SUMS`. It anchors the archives, like the `sums`
  output of `verify` in the CI. Container 2 needs it as `<sums>`.
- `npm ci --ignore-scripts` runs no dependency install script, and `npm pack --ignore-scripts`
  runs no lifecycle script of the packages. `--pack-destination` needs an existing directory:
  `/tarballs` is the mount.

**Container 2, publish.** A fresh `node:26`, with no clone and no `node_modules`, and only the
archives, mounted read-only. `-it` is required: without a terminal, npm cannot ask for the second
factor and every publish fails (see below).

```sh
docker run --rm -it -v "<dir>:/publish/tarballs:ro" -w /publish node:26 bash
```

Inside the container, type the lines one at a time, and stop if a check fails: pasted as a
block, the lines after a failed check would still run. Run `npm logout` even if a publish fails:

```sh
cd tarballs
echo "<sums>  SHA256SUMS" | sha256sum --check --strict && sha256sum --check --strict SHA256SUMS && echo ARCHIVES-OK
cd ..
npm login
npm publish ./tarballs/boardwarden-core-0.1.0.tgz
npm publish ./tarballs/boardwarden-server-0.1.0.tgz
npm publish ./tarballs/boardwarden-store-jsonl-0.1.0.tgz
npm publish ./tarballs/boardwarden-client-0.1.0.tgz
npm publish ./tarballs/boardwarden-replay-0.1.0.tgz
npm publish ./tarballs/boardwarden-three-0.1.0.tgz
npm logout
```

Continue only if `ARCHIVES-OK` is printed. The first check compares `SHA256SUMS` with the hash you
wrote down, the second checks each archive against `SHA256SUMS`, and `&&` runs each command only
if the one before succeeded. On two separate lines, an archive and `SHA256SUMS` changed together
would make the first check fail and the second one still print six `OK` and succeed. `--strict`
makes `sha256sum` fail on a badly formatted line.

- `--rm` deletes the container, and with it the local copy of the credential that `npm login`
  saves in the `.npmrc` file ([`npm login`][login]), when you exit. It does not end the token on
  the registry: `npm logout` does, and it invalidates the token everywhere, "not just for the
  current environment" ([`npm logout`][logout]). Run `npm logout` before you leave the publishing
  container, in every case, including after a failure. Deduction, not confirmed for the `web`
  login type: the page speaks of "a registry that supports token-based authentication", which
  npmjs.org should be, so logout ends the token's session ([`npm logout`][logout]). Deduction:
  afterwards, check on the npm account's tokens page that no unexpected token remains, as npm
  advises ("Remove any unused publish tokens from your npm account", [tp]).
- `npm login` uses the `web` authentication type by default ([`npm login`][login]). What follows
  comes from the npm CLI 11.21.3 source, not from the documentation (listed under Sources). npm
  prints `Login at:` and the URL, then, in a terminal, `Press ENTER to open in the browser...`,
  and meanwhile waits for the login to complete. Do not press ENTER: open the printed URL in a
  browser on the host and log in there; `npm login` then ends on its own. ENTER makes npm open a
  browser from inside the container, and under Docker Desktop the container runs on the WSL2
  kernel (`uname -r` ends in `microsoft-standard-WSL2`, checked on 2026-12-16): npm then stops
  with "Set the BROWSER environment variable to your desired browser." and `npm login` fails.
- Which kind of token `npm login` creates, and its lifetime, is not confirmed by the pages read:
  [`npm login`][login] says the CLI "automatically generates a legacy token of `publish` type",
  but [About access tokens][tokens] says that, as of November 2025, only granular access tokens
  are supported and legacy tokens have been removed.
- Each `npm publish` asks for a second factor ([two-factor authentication][twofa]). From the same
  source: npm asks for it only when its input and its output are a terminal, and otherwise fails
  with the registry's error. The registry asks either for a confirmation in the browser, printed
  as `Authenticate your account at:` and a URL, then the same `Press ENTER...` line (open the URL
  on the host, do not press ENTER), or for a one-time password (`This operation requires a
one-time password.`, then `Enter OTP:`). Without `--otp`, npm prompts for the one-time password
  on the command line ([`npm publish`][publish]).

Then tag `<sha>`, the commit checked in the build container, and push the tag to the public
repository. Do it from a clone of `LeraLam/boardwarden` on the workstation, never from the
checkout of the private repository: its `origin` is the private repository, and the push would
put the public commit in it. Push the tag only once all six packages are on the registry: CI never
publishes 0.1.0, and the guard refuses a `v0.1.0` run while a package is missing from the
registry, so a tag pushed too early fails without publishing. Before pushing it, set up
"Protecting releases on GitHub" (private vulnerability reporting, on since the public repository
was created, then the tag ruleset, then the `release` environment): the ruleset then already
covers `v0.1.0`, and its run waits for the approval like every later one.

```sh
git clone git@github.com:LeraLam/boardwarden.git
cd boardwarden
git tag v0.1.0 <sha>
git push origin v0.1.0
```

`release.yml` runs: `verify` runs its checks and packs the archives, then `publish` waits for the
approval of the `release` environment. After the approval, its guard finds the six packages
already on the registry (only 0.1.0 is skipped without a provenance attestation) and it
publishes nothing.

## Protecting releases on GitHub

Right after creating `LeraLam/boardwarden`, before pushing the export and before any
announcement, turn on private vulnerability reporting. Then, before pushing the `v0.1.0` tag, in
this order: the tag ruleset, then the `release` environment. The trusted publishers, which name
that environment, come later, right before 0.1.1 (next section).

**Private vulnerability reporting.** `SECURITY.md`, to which `CONTRIBUTING.md` and the issue forms
point, asks reporters to open the Security tab and choose **Report a vulnerability**. GitHub shows
that button only once the setting is on ([pvr]). In the repository settings, in the "Security and
quality" section of the sidebar, click "Advanced Security"; under "Advanced Security", to the right
of "Private vulnerability reporting", click **Enable** ([private vulnerability reporting][pvr]).
Owners and administrators of a public repository can turn it on ([pvr]). Not stated by the page
read: whether it is on by default for a new repository, so check it either way.

The "Tag on main" step of `release.yml` (see "What release.yml does") protects against a mistake,
not against someone malicious. The job runs the `release.yml` of the tagged commit, so a tag on a
commit whose `release.yml` drops that step skips it (deduction, not stated by the pages read). And
the trusted publisher configuration names the repository, the workflow file and optionally an
environment ([trusted publishers][tp] lists these fields), but no branch or tag: the page does not
say it restricts the ref. The real barriers are set by the maintainer on GitHub. npm recommends
both measures below among its "Additional security measures" ([tp]): "Use deployment environments
to add approval requirements", "Enable tag protection rules to control who can create release
tags", "Regularly audit your trusted publisher configurations" and "Remove any unused publish
tokens from your npm account".

**A tag ruleset on `v*`.** In the repository settings (the menu path is not confirmed by the pages
read), create a "New tag ruleset" ([creating a ruleset][create-ruleset]). Target pattern `v*`, in
fnmatch syntax ([creating a ruleset][create-ruleset]). Rules: "Restrict creations", "Restrict
updates" and "Restrict deletions" ([available rules][rules]); "Restrict deletions" and "Block force
pushes" are selected by default. With "Restrict creations", only users with bypass permissions can
create tags whose name matches the pattern; updates and deletions work the same way
([available rules][rules]). Enforcement "Active", and only the maintainer in the bypass list:
"Add bypass", the "Repository admin" role ("Repository admins, organization owners, and enterprise
owners" can bypass), "Always allow" ([creating a ruleset][create-ruleset]). See also
[rulesets][rulesets].

This ruleset is the confirmed barrier, and the one that does not depend on what is still unknown
about the environment below.

- Not confirmed by the pages read: on which plan a repository ruleset is available for a public
  repository of a personal account on GitHub Free. The pages only say that organization-wide
  rulesets need GitHub Team or Enterprise.
- Not confirmed: whether the pattern includes `refs/tags/`; the examples are bare names. Deduction:
  `*` does not match `/`, and `v0.1.1` contains none, so `v*` matches it.

**A deployment environment `release`.** The maintainer creates it on GitHub, after the tag ruleset
and before pushing `v0.1.0`; the trusted publishers, which name it, come later. What the pages say
([environments], [deployments]):

- A job that references an environment must follow its protection rules before running or
  accessing its secrets: GitHub holds the job until the approval.
- Required reviewers: up to six, one approval is enough; "Prevent self-review" exists.
- On GitHub Free, Pro or Team, required reviewers are only available for public repositories.
- By default administrators can bypass the protection rules, unless "Allow administrators to
  bypass configured protection rules" is deselected. A plan limit for that setting is not
  confirmed by the pages read.
- Name patterns must be configured for branches or tags individually ([deployments]).

Prerequisite: the job that publishes must declare `environment: release`. The environment only
applies to such a job, so otherwise no approval is asked. The `publish` job of `release.yml`
declares it (and `verify` does not, so it is not held). GitHub's OIDC reference says the token
carries it: its claims table lists `environment`, "The name of the environment used by the job.",
and "The subject claim includes the environment name when the job references an environment", in
the form `repo:ORG-NAME/REPO-NAME:environment:ENVIRONMENT-NAME` ([oidc]). Deduction, not stated by
the pages: a trusted publisher configured with `--env release` would refuse a publish from a job
that does not declare the environment.

Settings chosen, and why:

- Environment name `release`.
- Required reviewer: the maintainer.
- "Prevent self-review" left disabled on purpose: the maintainer is the only one, and pushes the
  tag himself, so enabling it would block every release.
- "Allow administrators to bypass configured protection rules" deselected: the maintainer is an
  administrator, and this way every tag run waits for an explicit approval and cannot be forced
  through by mistake (recommendation; it costs nothing to a sole maintainer who approves anyway).
- Deployment branches and tags: "Selected branches and tags", limited to the tag pattern `v*` (as
  a tag pattern, not a branch pattern).

Not confirmed by the pages read: how npm compares that claim with the "Environment name" field of
the trusted publisher. The trusted publishers page only says the field is optional ("If using
GitHub environments for deployment protection") and, in Troubleshooting, "All fields are
case-sensitive and must be exact." ([tp]), without naming this field. So the environment must be
named exactly `release`, same case, on GitHub, in `release.yml` and in the trusted publisher. The
first real test will be 0.1.1.

## Trusted publishers

Do this once per package, right before the 0.1.1 release, after "Protecting releases on GitHub"
(tag ruleset, then the `release` environment). A newly created trusted publisher configuration
must complete its first successful publish within 2 days, otherwise it expires: delete it, create
a new one and publish within 2 days ([trusted publishers][tp]).

On npmjs.com, for each package: Settings, then the "Trusted Publisher" section, then "Select your
publisher", then GitHub Actions ([trusted publishers][tp]). Fill in:

| Field                | Value                                                 |
| -------------------- | ----------------------------------------------------- |
| Organization or user | `LeraLam`                                             |
| Repository           | `boardwarden`                                         |
| Workflow filename    | `release.yml`                                         |
| Environment name     | `release`                                             |
| Allowed actions      | allow `npm publish` (the workflow uses `npm publish`) |

All fields are case-sensitive and must be exact. npm does not verify the configuration when you
save it: an error only appears at publish time. The workflow filename is the file name only, and
the file must exist in `.github/workflows/` ([trusted publishers][tp]). The environment `release`
must already exist on GitHub (section "Protecting releases on GitHub"). `npm stage publish` is
always allowed; for configurations created after 3 September 2026 you choose whether to also
permit direct publishing with `npm publish`, so enable it ([trusted publishers][tp]).

The same configuration can be made from the command line, one package per call, from a `node:26`
container where you are logged in. It needs npm 11.15.0 or later and two-factor authentication
enabled at the account level ([`npm trust`][trust]):

```sh
npm trust github @boardwarden/core --repo LeraLam/boardwarden --file release.yml --env release --allow-publish
npm trust github @boardwarden/server --repo LeraLam/boardwarden --file release.yml --env release --allow-publish
npm trust github @boardwarden/store-jsonl --repo LeraLam/boardwarden --file release.yml --env release --allow-publish
npm trust github @boardwarden/client --repo LeraLam/boardwarden --file release.yml --env release --allow-publish
npm trust github @boardwarden/replay --repo LeraLam/boardwarden --file release.yml --env release --allow-publish
npm trust github @boardwarden/three --repo LeraLam/boardwarden --file release.yml --env release --allow-publish
```

`--env release` is the `--environment|--env` option, "CI environment name"; checked with
`npm trust github --help` in npm 11.21.3 (`node:24`, 2026-12-16), next to [`npm trust`][trust].
npm asks for two-factor authentication on the first call ([`npm trust`][trust]). npm does not
verify a configuration when it is saved ([tp]): run `npm trust list` for each package
afterwards, for example `npm trust list @boardwarden/core` ([`npm trust`][trust]). Then run
`npm logout` before you leave the container, in every case, including after a failure.

Then, for each package, open Settings, Publishing access, choose "Require two-factor
authentication and disallow tokens" and click "Update Package Settings". Your trusted publishers
keep working, because they use OIDC tokens ([trusted publishers][tp]). This option is the one npm
recommends ([two-factor authentication][twofa]).

## Later releases, from CI

1. Raise the version of the six packages together. The bump rewrites every internal reference to
   `^<new version>`, in the `peerDependencies` and `devDependencies` of
   `packages/*/package.json`; the guard refuses anything else. Update at the same time every
   other file that names the version:
   - every `examples/*/package.json`, whose `@boardwarden/*` references name it (`0.1.0` today).
     Deduction, not stated by npm: npm links a workspace package for a dependency only when its
     version satisfies the range, so an example left at `0.1.0` would no longer use the packages
     of the repository from `0.1.1` on. The guard does not check the examples: it reads
     `packages/` only;
   - in `packages/*/README.md` (core, server, store-jsonl, replay and client), the sentence of
     the Install section that gives the range (`^0.1.0` at 0.1.0);
   - the tests that pin the version (the `^0.1.0` references and the `0.1.0` version):
     `test/publish.test.ts` and `packages/*/test/package.test.ts` (server, store-jsonl, replay,
     client and three);
   - `package-lock.json`, which records the version and the references of each workspace: update
     it with `npm install --ignore-scripts` in a `node:26` container.

   Add the dated `CHANGELOG.md` entry.

2. Merge to `main` by pull request.
3. First CI release only (0.1.1): configure the six trusted publishers now, in section "Trusted
   publishers" ("Protecting releases on GitHub", the tag ruleset and the `release` environment, is
   already done, before `v0.1.0`), and push the tag within 2 days ([tp]). Deduction, not stated
   by npm: the `v0.1.0` tag run publishes nothing, so it cannot validate a trusted publisher
   configuration.
4. Tag that `main` commit and push the tag. Push one tag at a time, the next only after the
   previous run has finished (see the paragraph "One release at a time" in "What release.yml
   does"):

   ```sh
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

5. The `verify` job runs first, with no approval. The `publish` job then waits for the
   maintainer's approval in the Actions run ("Review deployments", label not checked against the
   pages read) before it runs. This applies to every tag run, `v0.1.0` included. It needs the job
   to declare `environment: release` (see "Protecting releases on GitHub"). Deduction, not stated
   by npm: the 2-day window of a new trusted publisher keeps running while the job waits for
   approval, so on the first CI release (0.1.1) approve promptly.

`release.yml` runs on the push of a tag matching `v*.*.*`, and only in `LeraLam/boardwarden`.
It grants nothing at top level (`permissions: {}`) and has two jobs, each on `ubuntu-24.04`
(GitHub-hosted, no container) with `actions/setup-node` (Node 24, no dependency cache):

- `verify` has `contents: read` only, so it cannot request the OIDC token. It runs the checks
  with the project's devDependencies, then packs the six archives and uploads them.
- `publish` needs `verify`, declares `environment: release` and has `contents: read` and
  `id-token: write`. It is the only job that can request the OIDC token, and it installs and
  runs no project dependency: no `npm ci`, `npm install`, `npm run` or `npx`. It downloads the
  archives, checks them and publishes them. Its checkout is only there for
  `scripts/release/release.ts`, which uses Node built-ins only.

The checks run with the runner's Node 24, not in a `node:26` container; `ci.yml` covers `node:26`.

Why two jobs (deduction, from how the permissions work): a job that runs the project's
devDependencies and their code should not be able to request the OIDC token; in a single job with
`id-token: write`, any of them could. Here the code that runs with the token is the npm CLI,
`scripts/release/release.ts` and shell commands.

Residual risk (deduction, not confirmed): the split keeps the OIDC token away from the
devDependencies, but `verify` still runs them. Code from a compromised devDependency could alter
`dist/` before `npm pack` and compute `sums` itself; that content would then be published with a
valid provenance, because the provenance attests the `publish` run, not the `verify` job that
packed the archives. What limits it: the lockfile pins the versions and the integrity hashes, and
`npm ci --ignore-scripts` runs no install script.

### What release.yml does

In `verify`:

- The tagged commit must already be on `main` (`git merge-base --is-ancestor HEAD origin/main`);
  otherwise the job stops before installing anything. If the tag was pushed before `main`, push
  `main`, then re-run the jobs: there is no need to recreate the tag. This step guards against a
  mistake only, not against someone malicious: see "Protecting releases on GitHub".
- `npm ci --ignore-scripts`: no dependency install script runs.
- `npm run check`, then `npm run pack:check`.
- The guard, `node scripts/release/release.ts guard <tag>`, as an early gate: a release that
  cannot pass is refused before anyone is asked to approve. Its outputs are not used afterwards
  (see the paragraph "The guard runs twice, on purpose" below).
- The archives: `mkdir tarballs`, then `npm pack --ignore-scripts --pack-destination tarballs`
  with one `--workspace` per package, in the order below. `--pack-destination` does not create
  its directory: checked on npm 11.21.3 (`node:24`, 2026-12-16), `npm pack` fails with ENOENT when
  `tarballs/` does not exist, and with it writes the six files
  `boardwarden-<name>-<version>.tgz` (`<name>` without the scope). Then, in `tarballs/`,
  `sha256sum -- *.tgz > SHA256SUMS`, and the SHA-256 of `SHA256SUMS` itself is the job output
  `sums`.
- `actions/upload-artifact` uploads `tarballs/` as the artifact `tarballs`, fails if it is empty
  (`if-no-files-found: error`) and keeps it 30 days. `overwrite: true` lets "Re-run all jobs"
  upload an artifact of the same name again: not confirmed that it is needed.

In `publish`, after the approval of the `release` environment:

- `actions/download-artifact` downloads the artifact `tarballs` by name.
- "Check the archives" runs `sha256sum --check --strict` twice: `SHA256SUMS` against the `sums`
  output of `verify`, then each archive against `SHA256SUMS`. The artifact is not trusted by
  itself: the integrity is anchored by the `sums` output, a value GitHub passes from one job to
  the next, so a changed or swapped archive, or a changed checksum file, stops the job. (Deduction:
  an artifact is not a signed object; the two checks are what ties it to `verify`.) An extra
  archive not listed in `SHA256SUMS` is ignored by `sha256sum --check` (checked: exit code 0 with
  an extra file). That is harmless: `publish` only names the six archives, by version, and those
  six names must be in the anchored `SHA256SUMS`.
- The guard, again, `node scripts/release/release.ts guard <tag>`. It reports every problem it
  finds at once, not just the first, then fails. It fails unless:
  - npm is 11.5.1 or later;
  - the workspaces are exactly the six packages of the publication order (a seventh workspace, or
    a missing one, is refused). That order lives in the guard (`PUBLISH_ORDER` in
    `scripts/release/release.ts`) and must match the "Order" list above and the publish steps of
    `release.yml`; tests check it;
  - the six package names are `@boardwarden/<name>`;
  - the six `package.json` have the same plain `X.Y.Z` version, and each `@boardwarden/*`
    reference, in every dependency field, is `^X.Y.Z` and nothing else; no other name is an alias
    of one (`npm:@boardwarden/<name>@...`);
  - the tag is `v` followed by that version;
  - each `repository.url` names the repository the workflow runs in
    (`git+https://github.com/LeraLam/boardwarden.git`);
  - `CHANGELOG.md` has a dated entry `## [X.Y.Z] - YYYY-MM-DD`.

  It then skips each package whose version is already on the registry, provided npm shows its
  provenance attestation; only 0.1.0, published by hand, is skipped without one. For 0.1.0, which
  is published by hand only, a package not on the registry yet makes the guard fail and name it:
  CI never publishes 0.1.0. When all six are there, the job succeeds and publishes nothing. The
  packages it will publish ("Will publish") are listed in publication order.

For each package the guard marks `publish`, in the order above, the job publishes the archive
that `verify` packed (not the workspace), with the `npm publish` command below, then runs
`node scripts/release/release.ts provenance @boardwarden/<name> <version>`, which fails unless
`npm view @boardwarden/<name>@<version> dist.attestations` shows a provenance attestation (it
retries for a while, because the registry can lag). Each command is its own step; this is not a
script to run by hand. `$VERSION` is the version the guard prints.

```sh
npm publish "./tarballs/boardwarden-core-$VERSION.tgz" --provenance
npm publish "./tarballs/boardwarden-server-$VERSION.tgz" --provenance
npm publish "./tarballs/boardwarden-store-jsonl-$VERSION.tgz" --provenance
npm publish "./tarballs/boardwarden-client-$VERSION.tgz" --provenance
npm publish "./tarballs/boardwarden-replay-$VERSION.tgz" --provenance
npm publish "./tarballs/boardwarden-three-$VERSION.tgz" --provenance
```

**The guard runs twice, on purpose.** In `verify` it is an early gate: nothing is packed or
offered for approval when the release cannot pass. In `publish` it decides, at publish time and
after the approval, which packages are still to publish. This matters for "Re-run failed jobs":
that re-runs only `publish`, and the outputs of the earlier `verify` run would be stale (they
could say `publish` for a package a first attempt already published). Running the guard in
`publish` makes it skip what is on npm by then.

**One release at a time.** `release.yml` sets `concurrency: group: release` and
`cancel-in-progress: false`: whatever the tag, one run at a time, and a run in progress is never
cancelled. The concurrency page says that "any existing `pending` job or workflow in the same
concurrency group will be canceled" by default, and that the new one "will take its place"
([concurrency]). So with one run in progress and one pending, a third tag cancels the pending run:
re-run a cancelled run. The optional `queue` property, where `max` lets "Up to 100 jobs or workflow
runs" be pending ([concurrency]), is not used because actionlint 1.7.12 rejects it (checked on
2026-12-16: `unexpected key "queue" for "concurrency" section`). Deduction, not stated by the
page: a run whose `publish` job waits for the approval is in progress, so it holds the group.

What the workflow relies on:

- npm CLI 11.5.1 or later and Node 22.14.0 or later ([trusted publishers][tp]); Node 24 is
  recommended ([setup-node][setup-node]).
- GitHub Actions on a GitHub-hosted runner: self-hosted runners are not currently supported
  ([trusted publishers][tp]).
- `id-token: write` in the job that publishes ([trusted publishers][tp], [provenance][prov]), and
  only there.
- A public `repository` in each `package.json` that matches where the job runs, case included
  ([provenance][prov]).
- `package-manager-cache: false` in publishing workflows, because cache poisoning could expose
  the OIDC token ([setup-node][setup-node]); it is set in both jobs.
- An artifact is immutable since upload-artifact v4: `overwrite` is the documented way to replace
  one, and its outputs `artifact-id` and `artifact-digest` identify an upload
  ([upload-artifact][upload-artifact]). `download-artifact` downloads by `name` (or by
  `artifact-ids`) and its `digest-mismatch` input says what to do when the digest differs
  ([download-artifact][download-artifact]). The workflow does not use these digests: the
  `sha256sum` checks above are what it relies on.
- `npm publish <archive>.tgz` with OIDC trusted publishing: **not confirmed by the npm
  documentation**, established only by the npm CLI source. Read on 2026-12-16 in `node:24`
  (npm 11.21.3), `lib/commands/publish.js`: `#getManifest` reads a spec that is not a directory
  with `pacote.manifest` and applies its `publishConfig` (so `access: public` still applies);
  `oidc()` is called whatever the type of the spec; lifecycle scripts (`prepublishOnly`) run only
  for a directory spec, so none runs for an archive. The first real test is 0.1.1.
- Not confirmed: how npm compares the environment claim of the OIDC token with the environment of
  the trusted publisher (see "Protecting releases on GitHub").

Why `--provenance` is passed although trusted publishing already adds provenance by default
([trusted publishers][tp]): npm enables the automatic provenance only when the GitHub repository
and the package are public. Passing `--provenance` explicitly makes npm generate the provenance
or stop with an error (npm CLI source, listed under Sources).

## Checking a release

```sh
npm view @boardwarden/core@X.Y.Z dist.attestations
```

For a version published with provenance this prints the attestation URL and a `provenance` entry
with the predicate type `https://slsa.dev/provenance/v1`; for a version published without it,
nothing. This command is not documented on the npm pages listed under Sources; it was checked on
npm 11.21.3 (bundled with `node:24` and `node:26`) on 2026-12-16. To verify signatures from a
consumer's side, run `npm audit signatures` in a project that installed the packages
([provenance][prov]).

The provenance step of `release.yml` checks only that npm shows such an SLSA provenance
attestation for the version. It does not check which repository or workflow the attestation
names; `npm audit signatures`, run outside the job, is what verifies the signatures.

## If something goes wrong

**Re-running.** "Re-run failed jobs" re-runs `publish` only, and it waits for the approval again.
Its guard skips what is already published. It downloads the artifact `tarballs` that the earlier
`verify` attempt uploaded, and the archives are checked again against the `sums` output. Not
confirmed: that an artifact of an earlier attempt can be downloaded by name from a later attempt
of the same run; if the download fails, use "Re-run all jobs", which runs `verify` again and
uploads a new artifact (`overwrite: true`). The artifact is kept 30 days (`retention-days`);
deduction: after that, a re-run of `publish` alone has nothing to download, so use "Re-run all
jobs".

**A CI publish fails before its upload** because of a trusted publisher mismatch. The error is
"Unable to authenticate" ([trusted publishers][tp]), or sometimes E404 Not Found
([setup-node][setup-node]). Fix the configuration (organization, repository and workflow filename
are case-sensitive and must be exact; the 2-day window may also have expired, and it keeps
running while `publish` waits for approval), then re-run the failed job. The guard skips the
packages already published.

**The archives check fails** ("Check the archives"). The artifact is not the one `verify` packed,
or it is incomplete. Do not publish: re-run all jobs, and look at the first run if it fails again.

**A provenance check timed out, or a run stopped half-way.** Re-run the failed job. The guard
skips the packages already published once npm shows their provenance attestation, and fails if
one has none; then deprecate that version and release a new one (see "A published version is
wrong" below).

**The build container stops before any publish** (its guard refuses, or a check or a pack fails).
Nothing is published: empty `<dir>`. If the cause is the network or the registry, start the build
container again, without touching `main`. Otherwise the commit is at fault. This should be rare,
since the export procedure runs the same guard and the same checks before the push. Fix `main` of
the private repository by pull request. In the private checkout, delete the export branch
(`git branch -D public/v0.1.0`: the export never moves it to another commit) and export again,
following the maintainer's export procedure (pull the fixed `main`, export, look at the commit,
gitleaks, check and guard). Then replace `main` of `LeraLam/boardwarden`, which still holds the
refused commit `<old sha>`; no tag and no package refers to it yet:

```sh
git push --force-with-lease=main:<old sha> git@github.com:LeraLam/boardwarden.git public/v0.1.0:refs/heads/main
```

`<old sha>` is the `<sha>` of the refused export;
`git ls-remote git@github.com:LeraLam/boardwarden.git refs/heads/main` prints it.
`--force-with-lease` refuses the push if the public `main` is no longer `<old sha>`. It works as
long as no branch rule of the public repository blocks force pushes on `main`; this page sets up
tag rules only. If such a rule blocks the push, stop: lifting it is the maintainer's decision.
Deduction, not confirmed by the pages read: GitHub may still serve the old commit by its SHA, so
the push does not withdraw what that commit holds. Then start over with the new `<sha>`.

**A manual publish fails.** Read the error first. If npm refuses a package for what it is (its
name, its `package.json`, its content), stop: publish nothing more, and decide what to do before
any other publish, since a published version can never be used again (see "A published version is
wrong" below). If the cause is elsewhere (expired one-time password, network error), the packages
already published are fine. Fix the cause, then start a new publishing container (the second
`docker run` above) and check the sums again (`ARCHIVES-OK`). Before `npm login`, see which
packages are already on the registry:

```sh
npm view @boardwarden/core@0.1.0 version
npm view @boardwarden/server@0.1.0 version
npm view @boardwarden/store-jsonl@0.1.0 version
npm view @boardwarden/client@0.1.0 version
npm view @boardwarden/replay@0.1.0 version
npm view @boardwarden/three@0.1.0 version
```

`0.1.0` means the package is on the registry; an `E404` error means it is still to publish
(checked on npm 11.21.3 on 2026-12-16: an unknown package and an unknown version of a known
package both give `E404`). Any other output (a network error, a 5xx error): stop, and run the
six lines again before anything else. Then log in and publish the remaining archives, in the
same order. No version bump is needed, and nothing is packed again. Run `npm logout` before you
leave the publishing container, in every case, as after a successful run.

A package that is still missing from the registry once the 0.1.0 release is over can only be
published by hand, whatever its version: CI publishes through a trusted publisher, and npm only
attaches one to a package that already exists ([`npm trust`][trust]).

**A published version is wrong.** Once `package@version` has been used, you can never use it
again, even after unpublishing ([unpublish]). Deprecate the faulty version of each affected
package, with `npm deprecate <package-spec> <message>` ([deprecate]):

```sh
npm deprecate @boardwarden/core@0.1.0 "Faulty release, use 0.1.1 or later."
```

Then fix the problem, raise the version of all six packages together (here to `0.1.1`), and
publish them again in the order above.

**Unpublishing is a last resort, and often refused.** Within the first 72 hours after
publishing, npm allows it "as long as no other packages in the npm Public Registry depend on"
the package ([unpublish]). Regardless of age, it is allowed if no other package in the npm
Public Registry depends on it, it had less than 300 downloads over the last week, and it has a
single owner or maintainer ([unpublish]). Here the internal links are peer dependencies at
`^<version>` (also in `devDependencies`): `server` on `core`; `store-jsonl` on `core` and
`server`; `replay` on `core`, `server` and `store-jsonl`; `client` on `server`, as an optional
peer; `three` on none of them. The page never says whether peer dependencies, optional or not,
count among the packages that "depend on" another. Deduction, not confirmed: unpublishing `core`
is refused as soon as a package that peers on it is published. If unpublishing is really needed,
go in reverse dependency order: `three`, `replay`, `client`, `store-jsonl`, `server`, then
`core`. Once every version of a package is unpublished, no new version of that name can be
published for 24 hours ([unpublish]).

## Sources

All read on 2026-12-16.

- [Trusted publishers][tp]: last edited 2026-10-06.
- [Generating provenance statements][prov]: last edited 2026-05-04.
- [`npm trust`][trust]: npm 11.21.3, last edited 2026-06-02.
- [Requiring 2FA for package publishing][twofa]: last edited 2026-08-03.
- [`npm publish`][publish]: npm 11.21.3, last edited 2026-03-23.
- [`npm login`][login]: last edited 2025-10-05.
- [`npm logout`][logout]: last edited 2025-10-04.
- [About access tokens][tokens]: last edited 2026-09-10.
- [About rulesets][rulesets]: no last-edited date shown.
- [Available rules for rulesets][rules]: no last-edited date shown.
- [Creating rulesets for a repository][create-ruleset]: no last-edited date shown.
- [Configuring private vulnerability reporting for a repository][pvr]: the steps to turn it on.
  No last-edited date shown.
- [Managing environments for deployment][environments]: no last-edited date shown.
- [Deployments and environments][deployments]: no last-edited date shown.
- [`actions/setup-node` v7.2.0, advanced usage][setup-node]: section "Publishing to npm with
  Trusted Publisher (OIDC)".
- [Unpublishing packages and versions][unpublish]: no last-edited date shown.
- [Renaming a repository][rename]: the redirects of a former name, which stop working once a new
  repository takes it, and `git remote set-url` for the local clones. No last-edited date shown.
- [OpenID Connect reference][oidc]: the `environment` claim and the subject claim. No
  last-edited date shown.
- [Control the concurrency of workflows and jobs][concurrency]: `concurrency`, pending runs and
  the `queue` property. No last-edited date shown.
- [`npm deprecate`][deprecate]: last edited 2025-10-05.
- [About scopes][scopes]: last edited 2023-10-23.
- [`package.json`][package.json], section publishConfig: last edited 2026-06-08.
- [`actions/upload-artifact` v7.0.2][upload-artifact] (commit
  `cf430e030ddbb5b0abf93d22962f4752f3646cd9`), README: artifacts are immutable since v4, and the
  inputs `overwrite`, `if-no-files-found`, `retention-days` and the outputs `artifact-id` and
  `artifact-digest`.
- [`actions/download-artifact` v8.0.2][download-artifact] (commit
  `9000827ccba6bdab643e8b6fd33ac0654aef8333`), README: the inputs `name`, `artifact-ids`, `path`
  and `digest-mismatch`.
- npm CLI 11.20.0 source, read in a `node:26` image (Node 26.13.1): `lib/utils/oidc.js`, and
  `libnpmpublish/lib/publish.js` (`ensureProvenanceGeneration`). Source code read on 2026-12-16,
  not a web page.
- npm CLI 11.21.3 source, read in a `node:26` image (Node 26.15.0) on 2026-12-16:
  `lib/utils/auth.js` (`login`, `otplease`), `lib/utils/open-url.js` (`openUrlPrompt`),
  `lib/commands/publish.js` (the call to `otplease`), `npm-profile` 12.0.2 `lib/index.js`
  (`webAuthOpener`) and `@npmcli/promise-spawn` 9.0.2 `lib/index.js` (`open`). Not a web page.
- npm CLI 11.21.3 source, read in a `node:24` image on 2026-12-16: `lib/commands/publish.js`
  (`#getManifest`, the call to `oidc()`, the lifecycle scripts of a directory spec). Not a web
  page. The same image checked that `npm pack --pack-destination` needs an existing directory.

[tp]: https://docs.npmjs.com/trusted-publishers
[prov]: https://docs.npmjs.com/generating-provenance-statements
[trust]: https://docs.npmjs.com/cli/v11/commands/npm-trust
[twofa]: https://docs.npmjs.com/requiring-2fa-for-package-publishing-and-settings-modification
[publish]: https://docs.npmjs.com/cli/v11/commands/npm-publish
[login]: https://docs.npmjs.com/cli/v11/commands/npm-login
[logout]: https://docs.npmjs.com/cli/v11/commands/npm-logout
[tokens]: https://docs.npmjs.com/about-access-tokens
[rulesets]: https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets
[rules]: https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets
[create-ruleset]: https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository
[pvr]: https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/configure-vulnerability-reporting/configure-for-a-repository
[environments]: https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments
[deployments]: https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments
[setup-node]: https://github.com/actions/setup-node/blob/v7.2.0/docs/advanced-usage.md
[upload-artifact]: https://github.com/actions/upload-artifact/blob/cf430e030ddbb5b0abf93d22962f4752f3646cd9/README.md
[download-artifact]: https://github.com/actions/download-artifact/blob/9000827ccba6bdab643e8b6fd33ac0654aef8333/README.md
[unpublish]: https://docs.npmjs.com/policies/unpublish
[rename]: https://docs.github.com/en/repositories/creating-and-managing-repositories/renaming-a-repository
[oidc]: https://docs.github.com/en/actions/reference/security/oidc
[concurrency]: https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency
[deprecate]: https://docs.npmjs.com/cli/v11/commands/npm-deprecate
[scopes]: https://docs.npmjs.com/about-scopes
[package.json]: https://docs.npmjs.com/cli/v11/configuring-npm/package-json
