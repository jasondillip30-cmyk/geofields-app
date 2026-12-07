#!/usr/bin/env bash
# Tests scripts/vercel-ignore-build.sh against sample diffs in a throwaway git repo.
set -u
SCRIPT="$(cd "$(dirname "$0")" && pwd)/vercel-ignore-build.sh"
pass=0; fail=0
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
cd "$tmp" && git init -q . && git config user.email t@example.invalid && git config user.name t
mkdir -p src docs/knowledge && echo a > src/app.ts && echo a > docs/a.md && echo '{}' > package.json
git add -A && git commit -q -m base && BASE="$(git rev-parse HEAD)"

commit() { git add -A && git commit -q -m "$1" && git rev-parse HEAD; }
run() { # name expected_exit [env assignments...]
  local name="$1" want="$2"; shift 2
  env "$@" bash "$SCRIPT" >/tmp/ignore.out 2>&1; local got=$?
  if [ "$got" = "$want" ]; then pass=$((pass+1)); echo "ok   $name -> exit $got ($(cat /tmp/ignore.out))";
  else fail=$((fail+1)); echo "FAIL $name -> exit $got, wanted $want ($(cat /tmp/ignore.out))"; fi
}

echo b >> docs/knowledge/x.md; echo c >> README.md; commit "docs only" >/dev/null
run "docs-only, previous sha"            0 VERCEL_GIT_PREVIOUS_SHA="$BASE"
run "docs-only, no previous sha (preview)" 1 -u VERCEL_GIT_PREVIOUS_SHA
run "docs-only, no previous sha (production)" 1 -u VERCEL_GIT_PREVIOUS_SHA VERCEL_ENV=production
run "docs-only, bogus previous sha (preview)" 1 VERCEL_GIT_PREVIOUS_SHA=deadbeefdeadbeefdeadbeefdeadbeefdeadbeef
run "docs-only, bogus previous sha (production)" 1 VERCEL_GIT_PREVIOUS_SHA=deadbeefdeadbeefdeadbeefdeadbeefdeadbeef VERCEL_ENV=production

echo b >> src/app.ts; commit "code only" >/dev/null
run "code-only, previous sha"            1 VERCEL_GIT_PREVIOUS_SHA="$BASE"
run "code-only, no previous sha"         1 -u VERCEL_GIT_PREVIOUS_SHA

echo d >> docs/a.md; echo e >> package.json; commit "mixed" >/dev/null
run "mixed docs + config, previous sha"  1 VERCEL_GIT_PREVIOUS_SHA="$BASE"
run "mixed, no previous sha"             1 -u VERCEL_GIT_PREVIOUS_SHA

# Two commits in one push: code first, docs last. HEAD^ would wrongly look docs-only.
# The script must not use HEAD^; missing previous sha always builds.
P="$(git rev-parse HEAD)"; echo f >> src/app.ts; commit "code" >/dev/null; echo g >> docs/a.md; commit "docs last" >/dev/null
run "push of code+docs commits, previous sha" 1 VERCEL_GIT_PREVIOUS_SHA="$P"
run "same push, missing previous sha (preview)" 1 -u VERCEL_GIT_PREVIOUS_SHA
run "same push, missing previous sha (production)" 1 -u VERCEL_GIT_PREVIOUS_SHA VERCEL_ENV=production

# Moving code into docs/ must still build (rename shows old path).
P="$(git rev-parse HEAD)"; git mv src/app.ts docs/app.md && commit "rename" >/dev/null
run "rename src -> docs, previous sha"   1 VERCEL_GIT_PREVIOUS_SHA="$P"

# Markdown under app/, src/ or public/ is treated as code.
P="$(git rev-parse HEAD)"
mkdir -p src public app
echo hi > src/note.md; echo hi > public/notes.md; echo hi > app/page.md
commit "md in app trees" >/dev/null
run "src/public/app markdown, previous sha" 1 VERCEL_GIT_PREVIOUS_SHA="$P"

# Root README.md and docs/ still skip.
P="$(git rev-parse HEAD)"
echo z >> README.md
echo z >> docs/a.md
commit "root and docs md" >/dev/null
run "root README and docs md, previous sha" 0 VERCEL_GIT_PREVIOUS_SHA="$P"

# Nothing changed (redeploy of the same commit).
run "empty diff (same sha)"              1 VERCEL_GIT_PREVIOUS_SHA="$(git rev-parse HEAD)"

# Single-commit repo: no previous sha, so build (no HEAD^ fallback).
r="$(mktemp -d)"; ( cd "$r" && git init -q . && git config user.email t@example.invalid && git config user.name t && echo a > a.md && git add -A && git commit -q -m one )
( cd "$r" && env -u VERCEL_GIT_PREVIOUS_SHA bash "$SCRIPT" >/tmp/ignore.out 2>&1; got=$?; if [ $got = 1 ]; then echo "ok   first commit, nothing to compare -> exit 1 ($(cat /tmp/ignore.out))"; else echo "FAIL first commit -> $got"; exit 9; fi ) || fail=$((fail+1)); [ $fail -eq 0 ] && pass=$((pass+1))

# Not a git repo.
n="$(mktemp -d)"; ( cd "$n" && bash "$SCRIPT" >/tmp/ignore.out 2>&1; got=$?; if [ $got = 1 ]; then echo "ok   not a git checkout -> exit 1 ($(cat /tmp/ignore.out))"; else echo "FAIL not a git checkout -> $got"; exit 9; fi ) && pass=$((pass+1)) || fail=$((fail+1))

echo "passed=$pass failed=$fail"; [ "$fail" -eq 0 ]
