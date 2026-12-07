#!/usr/bin/env bash
# Vercel "Ignored Build Step" (GEV-74).
# Exit 0 = skip this build. Exit 1 = build.
# Skips only when EVERY file changed since the previously deployed commit is under docs/ or is a *.md file.
# Fail-safe: any error, missing data or doubt means build.
set -Eeuo pipefail

build() { echo "vercel-ignore-build: BUILD ($1)"; exit 1; }
skip()  { echo "vercel-ignore-build: SKIP ($1)"; exit 0; }
trap 'build "unexpected error"' ERR

command -v git >/dev/null 2>&1 || build "git not available"
git rev-parse --git-dir >/dev/null 2>&1 || build "not a git checkout"
head_sha="$(git rev-parse --verify HEAD 2>/dev/null)" || build "no HEAD commit"

prev="${VERCEL_GIT_PREVIOUS_SHA:-}"
if [ -n "$prev" ] && git cat-file -e "${prev}^{commit}" 2>/dev/null; then
  base="$prev"
  base_label="previous deployed commit"
else
  # No usable previous deployment. HEAD^ only covers the last commit of a push,
  # so a production build never relies on it.
  [ "${VERCEL_ENV:-}" != "production" ] || build "production deploy without a usable previous sha"
  base="$(git rev-parse --verify "HEAD^" 2>/dev/null)" || build "no previous commit to compare"
  base_label="HEAD^ fallback"
fi

list="$(mktemp)"
trap 'rm -f "$list"' EXIT
# --no-renames lists both the old and the new path, so moving code into docs/ still builds.
git diff --name-only -z --no-renames "$base" "$head_sha" > "$list" 2>/dev/null || build "git diff failed"
[ -s "$list" ] || build "no changed files found"

while IFS= read -r -d '' file; do
  case "$file" in
    docs/*|*.md) ;;
    *) build "non-docs change: $file" ;;
  esac
done < "$list"

skip "only docs/ and *.md files changed since $base_label"
