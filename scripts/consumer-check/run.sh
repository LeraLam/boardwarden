#!/usr/bin/env bash
# Consumer check: packs the six @boardwarden/* packages, installs the archives in a fresh project
# and exercises them the way a consumer would. Runs only inside a node container, with the
# repository mounted read-only at /src (see README.md):
#
#   docker run --rm -v "<repo>:/src:ro" node:26 bash /src/scripts/consumer-check/run.sh
set -uo pipefail

# 1. Guard: the temporary project must never land on the host disk.
if [ ! -e /.dockerenv ] && [ ! -e /run/.containerenv ]; then
  echo "consumer-check runs only inside a container (see scripts/consumer-check/README.md)." >&2
  exit 2
fi

# 2. Locations.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
WORK="$(mktemp -d /tmp/consumer-check.XXXXXX)" || exit 1
LOGS="$WORK/logs"
PACKS="$WORK/packs"
mkdir -p "$LOGS" "$PACKS"
NODE_VERSION="$(node -v)"
FAILURES=0

# 3. Single source of truth: the public entries, as "<package> <entry>" pairs. Hard-coded on
# purpose: reading them from the archives' "exports" would let a removed entry go unnoticed.
# Update this list when a package adds or removes an entry.
ENTRIES=(
  "@boardwarden/core ."
  "@boardwarden/core ./testing"
  "@boardwarden/server ."
  "@boardwarden/server ./ws"
  "@boardwarden/server ./testing"
  "@boardwarden/client ."
  "@boardwarden/store-jsonl ."
  "@boardwarden/replay ."
  "@boardwarden/three ."
)

# Distinct package names, in order of first appearance.
PACKAGES=()
for pair in "${ENTRIES[@]}"; do
  pkg="${pair%% *}"
  case " ${PACKAGES[*]:-} " in
    *" $pkg "*) ;;
    *) PACKAGES+=("$pkg") ;;
  esac
done

# Specifier of an entry: "<package>" for ".", "<package>/<name>" for "./<name>".
specifier() {
  local pkg="$1" entry="$2"
  if [ "$entry" = "." ]; then echo "$pkg"; else echo "$pkg/${entry#./}"; fi
}

section() { printf '\n== %s ==\n' "$1"; }

fail() {
  echo "FAIL $*"
  FAILURES=$((FAILURES + 1))
}

# Runs a long setup command quietly; on failure prints the step and the end of its log, then stops.
setup_step() {
  local name="$1" log="$LOGS/$2.log"
  shift 2
  echo "-> $name"
  if ! "$@" > "$log" 2>&1; then
    echo "FAIL setup step '$name' failed (log: $log), last lines:" >&2
    tail -n 30 "$log" >&2
    exit 1
  fi
}

echo "consumer check"
echo "node $NODE_VERSION, npm $(npm -v)"
echo "work folder: $WORK"

# 4. Pack: build a copy of the repository, then pack the six workspaces.
section "pack"
mkdir -p "$WORK/repo"
copy_repo() {
  tar -C "$REPO_ROOT" --exclude=node_modules --exclude=dist --exclude=coverage \
    --exclude=./.git --exclude=./.claude -cf - . | tar -C "$WORK/repo" -xf -
}
setup_step "copy repository" copy copy_repo
cd "$WORK/repo" || exit 1
setup_step "npm ci" ci npm ci --no-audit --no-fund
setup_step "npm run build" build npm run build
WORKSPACE_ARGS=()
for pkg in "${PACKAGES[@]}"; do WORKSPACE_ARGS+=(--workspace "$pkg"); done
setup_step "npm pack" pack npm pack "${WORKSPACE_ARGS[@]}" --pack-destination "$PACKS"
shopt -s nullglob
TARBALLS=("$PACKS"/*.tgz)
shopt -u nullglob
if [ "${#TARBALLS[@]}" -ne "${#PACKAGES[@]}" ]; then
  echo "FAIL expected ${#PACKAGES[@]} archives, found ${#TARBALLS[@]} in $PACKS" >&2
  exit 1
fi
printf 'archive %s\n' "${TARBALLS[@]##*/}"

# 6. Consumer projects: one per three version, each with a single install of the six archives,
# three and its types, two TypeScript versions and the types of the oldest supported Node line.
THREE_LATEST="$(npm view three version 2> "$LOGS/three-latest.log")"
if ! [[ "$THREE_LATEST" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "FAIL setup step 'npm view three version' returned '$THREE_LATEST', expected x.y.z (log: $LOGS/three-latest.log)" >&2
  exit 1
fi
THREE_VERSIONS=("0.160.0")
if [ "$THREE_LATEST" != "0.160.0" ]; then
  THREE_VERSIONS+=("$THREE_LATEST")
else
  echo "latest three is 0.160.0: only one three version is checked"
fi
TS_VERSIONS=("5.9" "6.0")
RESOLUTIONS=("nodenext" "bundler")
INSTALLED_TS=()

# Version of a package installed in the current consumer project, empty if it is missing.
installed_version() { node -p 'require(process.argv[1]).version' -- "./node_modules/$1/package.json" 2>/dev/null || true; }

# Checks what npm really installed in the current consumer project, a failed check and not a setup
# stop: @types/three follows the major.minor of three, the aliases are TypeScript 5.9.x and 6.0.x.
check_installed_versions() {
  local three types ts59 ts60
  three="$(installed_version three)"
  types="$(installed_version @types/three)"
  ts59="$(installed_version typescript-5.9)"
  ts60="$(installed_version typescript-6.0)"
  if [ -z "$three" ] || [ "${types%.*}" != "${three%.*}" ]; then
    fail "@types/three ${types:-<missing>} does not match three ${three:-<missing>}"
  fi
  case "$ts59" in 5.9.*) ;; *) fail "typescript-5.9 resolved to ${ts59:-<missing>}" ;; esac
  case "$ts60" in 6.0.*) ;; *) fail "typescript-6.0 resolved to ${ts60:-<missing>}" ;; esac
}

# 7. Checks on the current consumer project. A failed check prints a FAIL line, counts it and lets
# the run go on. THREE labels the sections.
run_checks() {
  section "origin of the installed @boardwarden packages (three $THREE)"
  # The lockfile records an archive as a path relative to the consumer: file:../packs/<name>.tgz.
  ORIGIN_OUTPUT="$(node --input-type=module -e '
    import { readFileSync } from "node:fs";
    const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
    for (const [path, info] of Object.entries(lock.packages ?? {})) {
      if (!path.includes("node_modules/@boardwarden/")) continue;
      const resolved = info.resolved;
      if (typeof resolved === "string" && /^file:\.\.\/packs\/[^/]+\.tgz$/.test(resolved)) {
        console.log("ok   " + path + " installed from " + resolved);
      } else {
        console.log("FAIL " + path + " was not installed from the local archives");
      }
    }
  ' 2>&1)"
  ORIGIN_CODE=$?
  echo "$ORIGIN_OUTPUT"
  ORIGIN_FAILED=0
  if [ "$ORIGIN_CODE" -ne 0 ]; then
    ORIGIN_FAILED=1
    fail "origin check could not run (node exited with $ORIGIN_CODE)"
  fi
  while IFS= read -r line; do
    if [ "${line%% *}" = "FAIL" ]; then FAILURES=$((FAILURES + 1)); ORIGIN_FAILED=1; fi
  done <<< "$ORIGIN_OUTPUT"
  ORIGIN_OK="$(grep -c '^ok ' <<< "$ORIGIN_OUTPUT")"
  if [ "$ORIGIN_FAILED" -eq 0 ] && [ "$ORIGIN_OK" -ne "${#PACKAGES[@]}" ]; then
    fail "$ORIGIN_OK @boardwarden packages installed from the local archives, expected ${#PACKAGES[@]}"
  fi

  section "exports of the archives match the entry list (three $THREE)"
  for pkg in "${PACKAGES[@]}"; do
    expected=()
    for pair in "${ENTRIES[@]}"; do
      [ "${pair%% *}" = "$pkg" ] && expected+=("${pair#* }")
    done
    EXPORTS_OUTPUT="$(node --input-type=module -e '
      import { readFileSync } from "node:fs";
      const [pkg, ...expected] = process.argv.slice(1);
      const manifest = JSON.parse(readFileSync("node_modules/" + pkg + "/package.json", "utf8"));
      const actual = Object.keys(manifest.exports ?? {});
      for (const entry of expected) {
        if (!actual.includes(entry)) {
          console.log("FAIL " + pkg + ": entry " + entry + " is missing from the archive'"'"'s exports");
        }
      }
      for (const entry of actual) {
        if (!expected.includes(entry)) {
          console.log("FAIL " + pkg + ": entry " + entry + " is exported by the archive but not checked by this script");
        }
      }
      if (actual.length > 0 && expected.every((entry) => actual.includes(entry))
        && actual.every((entry) => expected.includes(entry))) {
        console.log("ok   exports of " + pkg + ": " + actual.join(" "));
      }
    ' -- "$pkg" "${expected[@]}" 2>&1)"
    EXPORTS_CODE=$?
    echo "$EXPORTS_OUTPUT"
    if [ "$EXPORTS_CODE" -ne 0 ]; then
      fail "exports check of $pkg could not run (node exited with $EXPORTS_CODE)"
    fi
    while IFS= read -r line; do
      [ "${line%% *}" = "FAIL" ] && FAILURES=$((FAILURES + 1))
    done <<< "$EXPORTS_OUTPUT"
  done

  section "runtime import of every entry (three $THREE)"
  for pair in "${ENTRIES[@]}"; do
    pkg="${pair%% *}"
    entry="${pair#* }"
    spec="$(specifier "$pkg" "$entry")"
    if IMPORT_ERROR="$(node --input-type=module -e '
      const ns = await import(process.argv[1]);
      if (Object.keys(ns).length === 0) throw new Error("the module has no export");
    ' -- "$spec" 2>&1)"; then
      echo "ok   runtime import of $spec"
    else
      fail "runtime import of $spec (package $pkg, entry $entry): $(echo "$IMPORT_ERROR" | grep -m1 -E '^[A-Za-z]*Error' || echo "$IMPORT_ERROR" | head -n 1)"
    fi
  done

  section "boardwarden-replay binary (three $THREE)"
  if BIN_OUTPUT="$(./node_modules/.bin/boardwarden-replay --help 2>&1)"; then
    if grep -q '^Usage:' <<< "$BIN_OUTPUT" && grep -q 'boardwarden-replay' <<< "$BIN_OUTPUT"; then
      echo "ok   boardwarden-replay --help"
    else
      fail "boardwarden-replay --help (package @boardwarden/replay) printed no usage text"
      echo "$BIN_OUTPUT" | head -n 5
    fi
  else
    BIN_CODE=$?
    fail "boardwarden-replay --help (package @boardwarden/replay) exited with $BIN_CODE"
    echo "$BIN_OUTPUT" | head -n 5
  fi

  section "single copy of @boardwarden/core (three $THREE)"
  if ! npm ls @boardwarden/core --all; then
    fail "npm ls @boardwarden/core --all reported a problem"
  fi
  CORE_COUNT="$(npm query '[name="@boardwarden/core"]' | node -e '
    let data = "";
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => console.log(JSON.parse(data).length));
  ')"
  if [ "$CORE_COUNT" = "1" ]; then
    echo "ok   1 copy of @boardwarden/core"
  else
    fail "${CORE_COUNT:-?} copies of @boardwarden/core"
  fi
}

# 7b. Type check: one usage file importing every entry, compiled by each TypeScript version under
# each module resolution.
type_checks() {
  section "type check (three $THREE)"
  local i=0 pair pkg entry spec
  : > usage.ts
  local names=()
  for pair in "${ENTRIES[@]}"; do
    pkg="${pair%% *}"
    entry="${pair#* }"
    spec="$(specifier "$pkg" "$entry")"
    echo "import * as e$i from '$spec';" >> usage.ts
    names+=("e$i")
    i=$((i + 1))
  done
  echo "export const all = [$(IFS=,; echo "${names[*]}")];" >> usage.ts
  local resolution module
  for resolution in "${RESOLUTIONS[@]}"; do
    if [ "$resolution" = "nodenext" ]; then module="nodenext"; else module="esnext"; fi
    cat > "tsconfig.$resolution.json" <<JSON
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2023", "DOM"],
    "module": "$module",
    "moduleResolution": "$resolution",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": false,
    "types": ["node"]
  },
  "files": ["usage.ts"]
}
JSON
  done
  local ts output
  for ts in "${TS_VERSIONS[@]}"; do
    for resolution in "${RESOLUTIONS[@]}"; do
      if output="$(node "node_modules/typescript-$ts/bin/tsc" -p "tsconfig.$resolution.json" 2>&1)"; then
        echo "ok   tsc $ts moduleResolution $resolution (three $THREE)"
      else
        fail "tsc $ts moduleResolution $resolution (three $THREE) did not compile the entries"
        echo "$output" | head -n 30
      fi
    done
  done
}

for THREE in "${THREE_VERSIONS[@]}"; do
  section "install (three $THREE)"
  THREE_SERIES="${THREE%.*}"
  CONSUMER="$WORK/consumer-three-$THREE"
  mkdir -p "$CONSUMER"
  cd "$CONSUMER" || exit 1
  echo '{"name":"consumer","private":true,"type":"module"}' > package.json
  setup_step "npm install of the archives with three $THREE" "install-$THREE" \
    npm install --no-audit --no-fund "${TARBALLS[@]}" "three@$THREE" "@types/three@~$THREE_SERIES.0" \
    "typescript-5.9@npm:typescript@~5.9.0" "typescript-6.0@npm:typescript@~6.0.0" "@types/node@22"
  echo "three $(installed_version three), @types/three $(installed_version @types/three)," \
    "typescript 5.9 $(installed_version typescript-5.9), typescript 6.0 $(installed_version typescript-6.0)"
  INSTALLED_TS+=("$(installed_version typescript-5.9)" "$(installed_version typescript-6.0)")
  check_installed_versions
  run_checks
  type_checks
done

# 8. Output.
section "result"
TS_SUMMARY="$(printf "%s\n" "${INSTALLED_TS[@]}" | sort -u | tr "\n" " ")"
TS_SUMMARY="${TS_SUMMARY% }"
if [ "$FAILURES" -eq 0 ]; then
  echo "consumer check passed (node $NODE_VERSION; three ${THREE_VERSIONS[*]}; typescript $TS_SUMMARY)"
  exit 0
fi
echo "consumer check FAILED: $FAILURES failure(s) (node $NODE_VERSION; three ${THREE_VERSIONS[*]}; typescript $TS_SUMMARY)"
exit 1
