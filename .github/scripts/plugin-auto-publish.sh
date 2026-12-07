#!/usr/bin/env bash
# Publishes a plugin pull request to the market with no maintainer step (run by plugin-auto-publish.yml).
#
# The pull request is only read as data: nothing in it runs. The market check is main's devkit, copied
# aside before the merge. Held for a maintainer instead: what is not a plugin's own publication (the
# devkit, the workflows, blocklist.json, the docs), a published version changed or removed (a version's
# contents never change), and an existing plugin updated by someone other than the account that
# published it or a maintainer (no one takes over another publisher's plugin id).
#
# Input (environment): PR_NUMBER, PR_AUTHOR, PR_ASSOCIATION, PR_HEAD_LABEL, REPO; the pull request's
# head fetched as refs/remotes/pr/head; the main branch checked out. DRY_RUN=1: merge and check, no push.
# Output: HOLD_FILE gets the reason it was held; PUBLISHED_FILE gets the merge commit.
# Exit: 0 published, 3 held, anything else a failure of the run itself.
set -euo pipefail
: "${PR_NUMBER:?}" "${PR_AUTHOR:?}" "${PR_HEAD_LABEL:?}" "${REPO:?}"
ASSOCIATION="${PR_ASSOCIATION:-NONE}"
PR_REF=refs/remotes/pr/head
BASE_REF=refs/remotes/origin/main
HOLD_FILE="${HOLD_FILE:-/dev/null}"
PUBLISHED_FILE="${PUBLISHED_FILE:-/dev/null}"

hold() {
	echo "HOLD: $*"
	printf '%s\n' "$*" > "$HOLD_FILE"
	exit 3
}

# --- what the pull request changes -----------------------------------------------------------

base=$(git merge-base "$BASE_REF" "$PR_REF")
declare -A plugins=()
changed=0
while IFS=$'\t' read -r status file; do
	[ -n "$file" ] || continue
	changed=1
	case "$file" in
		plugins/index.json | plugins/phone/index.json)
			[ "$status" = M ] || hold "\`$file\` is added or removed; only its regenerated contents may change."
			continue
			;;
	esac
	if [[ "$file" =~ ^plugins/(packages|phone/packages)/([a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*)/(.+)$ ]]; then
		kind=${BASH_REMATCH[1]}
		id=${BASH_REMATCH[2]}
		rest=${BASH_REMATCH[3]}
	else
		hold "\`$file\` is outside a plugin's own folder (plugins/packages/<id>/ or plugins/phone/packages/<id>/), so this is more than publishing a plugin."
	fi
	[ "$status" != D ] || hold "\`$file\` is removed. Publishing only adds a version; removing one is for a maintainer."
	if [[ "$rest" =~ ^([0-9]+\.[0-9]+\.[0-9]+[^/]*)/ ]]; then
		version=${BASH_REMATCH[1]}
		if git cat-file -e "$BASE_REF:plugins/$kind/$id/$version" 2>/dev/null; then
			hold "\`$id\` $version is already published, and a published version never changes. Raise \`version\` in package.json and submit again."
		fi
		[ "$status" = A ] || hold "\`$file\` changes a file of a version folder; a version's files are only added."
	fi
	plugins["$kind/$id"]=1
done < <(git diff --name-status --no-renames "$base" "$PR_REF")
[ "$changed" = 1 ] || hold "The pull request changes no files."
[ "${#plugins[@]}" -gt 0 ] || hold "The pull request publishes no plugin."

# --- an existing plugin: its publisher, or a maintainer ---------------------------------------

case "$ASSOCIATION" in OWNER | MEMBER | COLLABORATOR) maintainer=1 ;; *) maintainer= ;; esac
for key in "${!plugins[@]}"; do
	git cat-file -e "$BASE_REF:plugins/$key/plugin.json" 2>/dev/null || continue
	[ -z "$maintainer" ] || continue
	# The GitHub accounts whose commits published it on main.
	owners=$(gh api "repos/$REPO/commits?path=plugins/$key/plugin.json&sha=main&per_page=100" --jq '[.[].author.login // empty] | unique | join(" ")')
	if [[ " $owners " != *" $PR_AUTHOR "* ]]; then
		hold "\`${key#*/}\` is already in the market, published by ${owners:-an account GitHub cannot name}. An update comes from that account or a maintainer."
	fi
done

# --- merge into main, regenerate the index with main's devkit, check, push --------------------

devkit=$(mktemp -d)
cp -R plugins/devkit/. "$devkit/"
export GIT_AUTHOR_NAME="github-actions[bot]" GIT_AUTHOR_EMAIL="41898282+github-actions[bot]@users.noreply.github.com"
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"
message="Merge pull request #$PR_NUMBER from ${PR_HEAD_LABEL/://}"

# One try: 0 published (or checked, in a dry run), 4 main moved meanwhile (try again).
attempt() {
	git reset -q --hard "$BASE_REF"
	if git merge-base --is-ancestor "$PR_REF" HEAD; then
		hold "The pull request is already part of main."
	fi
	git merge -q --no-ff --no-commit "$PR_REF" > /dev/null 2>&1 || true
	git rev-parse -q --verify MERGE_HEAD > /dev/null || hold "The pull request could not be merged into main."
	while IFS= read -r file; do
		case "$file" in
			plugins/index.json | plugins/phone/index.json) git checkout -q --ours -- "$file" ;;
			*)
				git merge --abort
				hold "\`$file\` conflicts with main. Bring your fork up to date with main and push again."
				;;
		esac
	done < <(git diff --name-only --diff-filter=U)
	# index.json is rebuilt from every plugin.json, so a conflict there is no conflict at all.
	node "$devkit/breezell-plugin.mjs" index plugins > /dev/null
	if ! report=$(node "$devkit/breezell-plugin.mjs" index plugins --check 2>&1); then
		git merge --abort
		hold "The market check failed:"$'\n\n```\n'"$report"$'\n```'
	fi
	git add plugins/index.json plugins/phone/index.json
	git commit -q -m "$message" -m "Published automatically: the market check passed."
	git --no-pager diff --stat HEAD^1 HEAD
	if [ -n "${DRY_RUN:-}" ]; then
		echo "DRY RUN: would push $(git rev-parse HEAD) to main"
		return 0
	fi
	git push -q origin HEAD:main || return 4
}

for try in 1 2 3 4 5; do
	if attempt; then
		git rev-parse HEAD > "$PUBLISHED_FILE"
		echo "PUBLISHED: ${!plugins[*]}"
		exit 0
	fi
	echo "main moved while publishing (try $try); trying again"
	sleep $((try * 3))
	git fetch -q origin main
done
echo "main kept moving; giving up for this run" >&2
exit 1
