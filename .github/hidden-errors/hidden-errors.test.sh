#!/usr/bin/env bash
# Self-test of hidden-errors.sh on the pinned Semgrep: each case commits files to
# a scratch git repository and compares the exit code of the check. One line per
# case; exit 0 only when every case gave the code it names.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com
export GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com
git init -q -b main "$scratch/repo"
cd "$scratch/repo"

failed=0
# put <file> <text>: write one file, its text read by printf %b.
put() {
	mkdir -p "$(dirname "$1")"
	printf '%b\n' "$2" >"$1"
}
commit() {
	git add -A
	git commit -q --allow-empty -m "$1"
}
# expect <exit code> <case> [<base>] [<script>]: run the check on HEAD.
expect() {
	local rc=0
	bash "${4:-$here/hidden-errors.sh}" --base "${3:-$base}" >"$scratch/out" 2>&1 || rc=$?
	if [ "$rc" -eq "$1" ]; then
		echo "ok: exit $rc: $2"
	else
		echo "NOT OK: exit $rc, expected $1: $2"
		sed 's/^/  | /' "$scratch/out"
		failed=1
	fi
}
# says <text>: the last check printed it.
says() {
	if ! grep -qF -- "$1" "$scratch/out"; then
		echo "NOT OK: the output does not say: $1"
		sed 's/^/  | /' "$scratch/out"
		failed=1
	fi
}
# kind <case> <file> <place> <the place with a reason> <with 14 characters>
kind() {
	git checkout -q --detach "$base"
	put "$2" "$3"
	commit place
	expect 1 "$1, no reason"
	put "$2" "$4"
	commit reason
	expect 0 "$1, reason stated"
	put "$2" "$5"
	commit short
	expect 1 "$1, reason of 14 characters"
}

put README.md base
commit base
base="$(git rev-parse HEAD)"

r15="abcdefg hijklmn"
r14="abcdefg hijklm"
wf="on: push\njobs:\n  a:\n    runs-on: x\n    steps:\n      - run: |\n          make"
kind "empty catch in .ts" a.ts "try {\n  f();\n} catch {\n}" \
	"try {\n  f();\n} catch {\n  // harmless: $r15\n}" "try { f(); } catch { /* harmless: $r14 */ }"
kind "empty .catch handler in .ts" a.ts "f().catch(() => {});" \
	"f().catch(() => {}); // harmless: $r15" "f().catch(() => { /* harmless: $r14 */ });"
kind "|| true in .sh" a.sh "make || true" "make || true # harmless: $r15" "make || true # harmless: $r14"
kind "|| : in .sh" a.sh "make || :" "make || : # harmless: $r15" "make || : # harmless: $r14"
kind "|| true in a workflow" .github/workflows/a.yml "$wf || true" \
	"$wf || true # harmless: $r15" "$wf || true # harmless: $r14"

# Every other form of a place, one file each, all refused in one run.
git checkout -q --detach "$base"
forms=(
	"ts:try { f(); } catch (e) { // later\n}"
	"ts:try { f(); } catch ({ message = g() }) {}"
	"js:p.catch((_e) => {});"
	"mjs:p.catch(e => { /* nothing */ });"
	"tsx:p.catch(async (e: unknown): Promise<void> => {});"
	"cjs:p\n  .catch(function (e) {});"
	"ts:fetch(\"http://x\").catch(() => {});"
	"sh:x=\$(make || true)"
	"bash:make || true; echo"
	"sh:make || : # why not"
	"sh:make ||\n  true"
	"sh:echo 'a # b' || true"
	"sh:make || true # nosemgrep"
)
n=0
for form in "${forms[@]}"; do
	n=$((n + 1))
	put "form$n.${form%%:*}" "${form#*:}"
done
put "build/ignored.sh" "make || true"
put .semgrepignore "*"
put tool "#!/bin/sh\nmake || true"
commit forms
expect 1 "every other form"
for i in $(seq "$n"); do says "form$i."; done
says build/ignored.sh
says "|     tool"

# A `/*` in a string or a regex literal starts no comment: a reason after it
# passes its own place only.
git checkout -q --detach "$base"
glob='const include = ["src/**/*.ts"];'
put glob.ts "$glob\ntry { f(); } catch {}\ng().catch(() => {});\nh().catch(() => {}); // harmless: $r15"
commit glob
expect 1 "places between a glob and a reason"
says "2┆ try"
says "3┆ g()"
git checkout -q --detach "$base"
put regex.ts 'const re = /\\/*$/;\ntry { f(); } catch {}\n// harmless: '"$r15"
commit regex
expect 1 "a place between a regex literal and a reason"

# Honest code that looks close to a place.
git checkout -q --detach "$base"
put a.ts "try { f(); } catch (e) { g(e); }\n// try {} catch {}\n/*\n * p.catch(() => {})\n */"
put b.ts "p.catch(() => null);\np.catch((e) => { g(e); });\np.catch(() => ({}));\nconst a = b || true;"
put c.ts "try { f(); } catch {\n  /*\n    harmless: $r15\n  */\n}"
put d.ts "$glob\ntry { f(); } catch {\n  // harmless: $r15\n}\ng().catch(() => {\n  /*\n    harmless: $r15\n  */\n});"
put a.sh "# make || true\nmake || truely\nmake || exit 1\ntrue"
put notes.md "make || true"
put config/a.yml "run: make || true"
commit honest
expect 0 "honest code"

# Code as it stands passes; a file moved with a new place does not.
git checkout -q --detach "$base"
old_ts="try { f(); } catch {}\nf().catch(() => {});"
put old.ts "$old_ts"
put old.sh "make || true\nmake test || :\necho one\necho two"
put .github/workflows/old.yml "$wf || true"
commit held
held="$(git rev-parse HEAD)"
put old.ts "const first = 1;\n$old_ts\nf();"
put old.sh "echo first\nmake || true\nmake test || :\necho one\necho two"
put .github/workflows/old.yml "# first\n$wf || true"
commit edited
expect 0 "places the base holds, files edited" "$held"
git mv old.sh moved.sh
commit moved
expect 0 "places the base holds, file moved" "$held"
put moved.sh "make || true\nmake test || :\necho one\necho two\nmake new || true"
commit "moved and added"
expect 1 "a place added to a moved file" "$held"
git checkout -q --detach "$held"
put old.sh "make || true\nmake test || :\necho one\nmake || true\necho two"
commit twice
expect 1 "a second copy of a place the base holds" "$held"

git checkout -q --detach "$base"
for f in x.test.ts x_test.ts test-x.ts test_x.ts tests/x.ts src/__tests__/x.ts fixtures/x.ts; do
	put "$f" "f().catch(() => {});"
done
commit "test files"
expect 0 "places in test files"
says "no file to read"

git checkout -q --detach "$base"
put a.sh "make"
commit clean
expect 2 "a base that names no commit" 0123456789012345678901234567890123456789
says "hidden-errors: cannot read: the base"
cp -R "$here" "$scratch/broken"
echo "rules: [" >"$scratch/broken/rules.yml"
expect 2 "a rules file that is not YAML" "$base" "$scratch/broken/hidden-errors.sh"
says "hidden-errors: cannot read: Semgrep"
rm "$scratch/broken/rules.yml"
expect 2 "no rules file" "$base" "$scratch/broken/hidden-errors.sh"
says "hidden-errors: cannot read: the rules file"

if [ "$failed" -ne 0 ]; then
	echo "hidden-errors self-test: FAILED"
	exit 1
fi
echo "hidden-errors self-test: every case passed"
