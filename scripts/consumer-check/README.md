# Consumer check

Packs the six `@boardwarden/*` packages, installs the archives in an empty project and uses them
the way a consumer would. It proves that:

- the six archives install together, from the local `.tgz` files, with a single copy of
  `@boardwarden/core`;
- every public entry (`exports`) is present in the archive and can be imported at run time;
- the `boardwarden-replay` binary starts;
- every entry compiles with TypeScript 5.9 and 6.0, under `nodenext` and `bundler` module
  resolution, against `three` 0.160.0 and the latest `three`.

## Run it

From the repository root, one command runs both Node images (22.12 and 26) and stops at the first
failure, with a non-zero status. In a POSIX shell:

```sh
(for image in node:22.12 node:26; do docker run --rm -v "${PWD}:/src:ro" "$image" bash /src/scripts/consumer-check/run.sh || exit 1; done)
```

In Git Bash on Windows, which would otherwise rewrite the paths:

```sh
(export MSYS_NO_PATHCONV=1; for image in node:22.12 node:26; do docker run --rm -v "$(pwd -W):/src:ro" "$image" bash /src/scripts/consumer-check/run.sh || exit 1; done)
```

In PowerShell:

```powershell
foreach ($image in 'node:22.12', 'node:26') { docker run --rm -v "${PWD}:/src:ro" $image bash /src/scripts/consumer-check/run.sh; if ($LASTEXITCODE -ne 0) { break } }
```

The POSIX and Git Bash forms run in a subshell, so a failure does not close your terminal. To run
one image at a time, use the plain command:

```sh
docker run --rm -v "${PWD}:/src:ro" node:26 bash /src/scripts/consumer-check/run.sh
```

In Git Bash on Windows:

```sh
MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W):/src:ro" node:26 bash /src/scripts/consumer-check/run.sh
```

It needs the npm registry (dependencies, `three`, TypeScript, type packages) and takes several
minutes. The repository is mounted read-only and the work folder lives inside the container, so
nothing is written to the repository or to the host. The script refuses to run outside a container.

## Reading the result

Each check prints an `ok` line or a `FAIL` line that names the package and the entry (or the
step). A `FAIL tsc ...` line names the TypeScript version, the module resolution and the `three`
version; the compiler output under it names the file and the module. The run goes on after a
failed check and ends with `consumer check passed` and exit code 0,
or `consumer check FAILED: <n> failure(s)` and exit code 1. A failing setup step (install, build,
pack) stops the run and prints the end of its log.

## Maintenance

The public entries are listed in the `ENTRIES` array of `run.sh`, on purpose: change it whenever a
package adds or removes an entry, otherwise the check fails on the difference.
