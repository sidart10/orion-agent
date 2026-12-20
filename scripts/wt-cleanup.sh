#!/usr/bin/env bash
# wt-cleanup.sh — tear down a feature worktree + branch AFTER its PR has landed.
#
# Why this exists: squash-merge (Orion's default) makes a merged branch look
# "unmerged" to `git branch --merged` because the squash commit is not an
# ancestor of the original branch. So merged branches + their worktrees + their
# leftover `tauri:dev` servers pile up forever. This script is the teardown
# ritual: run it the moment a PR merges.
#
# The merged check is SQUASH-SAFE: a branch is "merged" iff every file it
# changed since its merge-base with origin/main is byte-identical in origin/main
# (see branch_fully_landed below), NOT whether it's an ancestor. Refuses to
# delete anything that still has unique content unless you pass --force.
#
# Usage:
#   scripts/wt-cleanup.sh <branch>            # safe: only if its changes are all in origin/main
#   scripts/wt-cleanup.sh <branch> --force    # delete even if it still differs
#   scripts/wt-cleanup.sh --sweep             # list every local branch whose
#                                             # changes are all in origin/main (zombies)
set -euo pipefail

git fetch -p origin --quiet 2>/dev/null || true

branch_fully_landed() {
  # Squash-AND-behind safe: a branch is "landed" iff every file it CHANGED
  # (since its merge-base with origin/main) is byte-identical in origin/main.
  # Plain `git diff origin/main..<b>` is WRONG — it is also non-empty when the
  # branch is merely BEHIND main (lacks newer main commits), which falsely
  # refuses a fully-landed branch. Scope the comparison to the branch's own
  # touched files so newer main-only commits don't trip the check.
  local b="$1"
  local base; base=$(git merge-base origin/main "$b" 2>/dev/null) || return 1
  local files; files=$(git diff --name-only "$base..$b" 2>/dev/null)
  [ -z "$files" ] && return 0   # branch introduced no changes
  [ -z "$(git diff origin/main "$b" -- $files 2>/dev/null)" ]
}

if [ "${1:-}" = "--sweep" ]; then
  echo "Branches whose tree already == origin/main (safe to wt-cleanup):"
  for b in $(git for-each-ref --format='%(refname:short)' refs/heads/); do
    [ "$b" = "main" ] && continue
    if branch_fully_landed "$b"; then echo "  ZOMBIE: $b"; fi
  done
  exit 0
fi

branch="${1:?usage: wt-cleanup.sh <branch> [--force] | --sweep}"
force="${2:-}"

if ! git show-ref --verify --quiet "refs/heads/$branch"; then
  echo "No local branch '$branch'." >&2; exit 1
fi
if [ "$branch" = "main" ]; then
  echo "Refusing to delete main." >&2; exit 1
fi

if ! branch_fully_landed "$branch" && [ "$force" != "--force" ]; then
  echo "REFUSING: '$branch' still has content not in origin/main." >&2
  echo "  Land its PR first, or pass --force (and archive it: git tag archive/\$(date +%F)/$branch $branch)." >&2
  exit 1
fi

# Remove the worktree that holds this branch, if any.
wt=$(git worktree list --porcelain | awk -v b="refs/heads/$branch" '
  /^worktree /{p=$2} /^branch /{ if ($2==b) print p }')
if [ -n "$wt" ]; then
  echo "Removing worktree: $wt"
  git worktree remove "$wt" || git worktree remove --force "$wt"
fi

echo "Deleting branch: $branch"
git branch -D "$branch"
git worktree prune
echo "Done. Remaining worktrees:"
git worktree list
