#!/usr/bin/env bash
# Vercel "Ignored Build Step" (GEV-74).
# Exit 0 = skip this build. Exit 1 = build.
# These exit codes are inverted from usual Unix convention: Vercel cancels
# the deployment on 0 and continues the build on 1 (or a crash).
# Skips only when EVERY file changed since the previously deployed commit is
# under docs/, or is a *.md file outside app/, src/ and public/.
# Fail-safe: any error, missing data or doubt means build.
# Never use HEAD^ as the base: Vercel deploys only the tip of a multi-commit
# push. Compare only to VERCEL_GIT_PREVIOUS_SHA, and build when it is missing
# or not in the clone (preview and production alike), including a depth-10 clone.
set -Eeuo pipefail

build() { echo "vercel-ignore-build: BUILD ($1)"; exit 1; }
skip()  { echo "vercel-ignore-build: SKIP ($1)"; exit 0; }
trap 'build "unexpected error"' ERR

command -v git >/dev/null 2>&1 || build "git not available"
git rev-parse --git-dir >/dev/null 2>&1 || build "not a git checkout"
head_sha="$(git rev-parse --verify HEAD 2>/dev/null)" || build "no HEAD commit"

prev="${VERCEL_GIT_PREVIOUS_SHA:-}"
[ -n "$prev" ] || build "no previous deployed sha"
git cat-file -e "${prev}^{commit}" 2>/dev/null || build "previous sha not in this clone"
base="$prev"
base_label="previous deployed commit"

list="$(mktemp)"
trap 'rm -f "$list"' EXIT
# --no-renames lists both the old and the new path, so moving code into docs/ still builds.
git diff --name-only -z --no-renames "$base" "$head_sha" > "$list" 2>/dev/null || build "git diff failed"
[ -s "$list" ] || build "no changed files found"

while IFS= read -r -d '' file; do
  case "$file" in
    # Markdown under app/, src/ or public/ is treated as code. A later MDX page
    # or a file served from public/ would otherwise stay stale until the next
    # non-markdown build.
    app/*|src/*|public/*) build "non-docs change: $file" ;;
    docs/*|*.md) ;;
    *) build "non-docs change: $file" ;;
  esac
done < "$list"

skip "only docs/ and *.md files changed since $base_label"
