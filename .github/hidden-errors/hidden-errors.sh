#!/usr/bin/env bash
# hidden-errors.sh [--base <commit>]: refuse a change that adds a place which
# hides a failure (rules.yml names the kinds, and how to state a reason).
#
# Semgrep reads the script, shell and workflow files that the change from the
# base to HEAD adds or edits, test files left out, and reports only the places
# that the base does not hold. The base is --base, else the point where HEAD
# left origin/main. Semgrep needs a committed tree.
#
# Exit 0: no new place. Exit 1: a new place. Exit 2: cannot read, with the cause
# on stderr. Self-test: hidden-errors.test.sh.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
die() {
  echo "hidden-errors: cannot read: $*" >&2
  exit 2
}
# File names and code are the change's own text, and a workflow runner reads
# `::` at the start of a line and `##[` anywhere in it as a command.
defuse() { tr '\r' '\n' | sed -e 's/^/| /' -e 's/##\[/## [/g'; }

case "${1:-}" in
  --base) base="${2:-}" ;;
  "") base="$(git merge-base origin/main HEAD)" || die "HEAD and origin/main share no history in this checkout" ;;
  *) die "unknown argument $1" ;;
esac
git cat-file -e "${base}^{commit}" || die "the base '$base' names no commit in this checkout"
rules="$here/rules.yml"
[ -r "$rules" ] || die "the rules file $rules is absent"
top="$(git rev-parse --show-toplevel)" || die "not inside a git work tree"
cd "$top" || die "the work tree $top does not open"

work="$(mktemp -d)" || die "no temporary folder"
trap 'rm -rf "$work"' EXIT

# --no-renames lists a renamed file as added, so an edit made with a rename is read.
git diff --name-only --no-renames --diff-filter=AM -z "$base" HEAD > "$work/changed" ||
  die "git does not list the changed files"
files=()
while IFS= read -r -d '' f; do
  name="${f##*/}"
  case "/$f" in */tests/* | */__tests__/* | */fixtures/*) continue ;; esac
  case "$name" in *.test.* | *_test.* | test-* | test_*) continue ;; esac
  if [ -L "$f" ] || [ ! -f "$f" ]; then continue; fi
  case "$name" in
    *.ts | *.tsx | *.mts | *.cts | *.js | *.jsx | *.mjs | *.cjs | *.sh | *.bash) files+=("$f") ;;
    *.yml | *.yaml) case "$f" in .github/workflows/*) files+=("$f") ;; esac ;;
    *.*) ;;
    *) if [ "$(head -c 2 -- "$f" | tr -d '\0')" = '#!' ]; then files+=("$f"); fi ;;
  esac
done < "$work/changed"
if [ "${#files[@]}" -eq 0 ]; then
  echo "hidden-errors: no file to read: the change adds or edits no script, shell or workflow file."
  exit 0
fi

# One install for each edit of the pins; the marker is written once it is whole.
pins="$(cksum < "$here/semgrep.txt")" || die "the versions file $here/semgrep.txt does not open"
venv="${RUNNER_TOOL_CACHE:-$HOME/.cache}/hidden-errors/semgrep-${pins%% *}"
if [ ! -e "$venv/installed" ]; then
  { python3 -m venv --clear "$venv" &&
    "$venv/bin/pip" install -q --disable-pip-version-check -r "$here/semgrep.txt" &&
    touch "$venv/installed"; } >&2 || die "Semgrep did not install"
fi

rc=0
PATH="$venv/bin:$PATH" semgrep scan --config "$rules" --error --metrics=off \
  --disable-version-check --disable-nosem --baseline-commit "$base" \
  --strict --no-git-ignore --x-ignore-semgrepignore-files --max-target-bytes=0 \
  -- "${files[@]}" > "$work/out" 2> "$work/log" || rc=$?
defuse < "$work/out"
case "$rc" in
  0) echo "hidden-errors: pass: ${#files[@]} changed file(s) read, no new place hides a failure." ;;
  1) echo "hidden-errors: refused: each place above is new and hides a failure." ;;
  *)
    defuse < "$work/log" >&2
    die "Semgrep ended with exit code $rc"
    ;;
esac
exit "$rc"
