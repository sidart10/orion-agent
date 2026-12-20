/**
 * scripts/claude/guard-git-push.sh — the PreToolUse hook that limits agent pushes to claude/*
 * branches (replaces the `Bash(git push:*)` ask rule; see docs/agents/guardrails.md).
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const HOOK = resolve(__dirname, '../../../scripts/claude/guard-git-push.sh');

function run(command: string): number {
  const r = spawnSync('bash', [HOOK], {
    input: JSON.stringify({ tool_input: { command } }),
    encoding: 'utf8',
  });
  return r.status ?? -1;
}

describe('guard-git-push hook', () => {
  it.each([
    'git push -u origin claude/issue-1-x',
    'git push -q -u origin claude/issue-1-x',
    'git push origin claude/issue-1-x',
    'git push origin HEAD:claude/issue-1-x',
    'git push origin HEAD:refs/heads/claude/issue-1-x',
    'git -C /tmp/wt push origin claude/ok',
    'git add . && git commit -F /tmp/msg.txt && git push origin claude/a',
    "git commit -m 'fix the thing' && git push -u origin claude/a",
    // Redirections are not refs (the hook blocked its own author's `… 2>&1 | tail -1`).
    'git push origin claude/a 2>&1',
    'git push -u origin claude/a 2>&1 | tail -1',
    'git push origin claude/a > /tmp/out.log 2>&1',
    'git push origin claude/a >/dev/null',
    'git push --set-upstream origin claude/a',
    // Review on #711: other git subcommands named push are not pushes.
    'git stash push -- src/a.ts',
    'git stash push -m wip && git status',
    'git --no-pager stash push',
    // A heredoc body that is only text may mention a push.
    'git commit -F - <<EOF\nnever push to main\nEOF',
    'cat <<EOF > /tmp/msg.txt\nwe push to claude/x\nEOF',
    'git push --quiet --dry-run origin claude/a',
    'git status && git log --oneline -1',
    'echo pushing',
  ])('allows %s', (cmd) => {
    expect(run(cmd)).toBe(0);
  });

  it.each([
    'git push origin claude/x:main',
    'git push origin claude/x +HEAD:main',
    'git push origin +claude/x',
    'git push origin claude/x --force',
    'git push origin claude/x -f',
    'git push -uf origin claude/x',
    'git push origin claude/x --force-with-lease',
    'git push origin claude/x --force-with-lease=claude/x:abc',
    'git push origin claude/x:feature',
    'git push origin :claude/x',
    'git push origin claude/x --delete',
    'git push origin --all',
    'git push --mirror origin',
    'git push',
    'git push origin',
    'git push origin main',
    'git push origin HEAD',
    'git -C /tmp push origin main',
    'bash -c "git push origin main"',
    'git status; git push origin main',
    // Review on #711: quoted refspecs used to be deleted before validation.
    'git push origin claude/x "feature"',
    "git push origin claude/x ':release'",
    "git push origin claude/x '+HEAD:release'",
    // …and the fail-closed count merged several pushes on one line into one match.
    'git push origin claude/a && bash -c "git push origin feature"',
    'git commit -m "never git push origin main" && git push origin claude/a',
    'git push origin claude/a; git push origin claude/b:main',
    // Review on #711: tokens are checked as literal text, but the shell expands them first.
    'git push origin claude/x${IFS}+feature',
    'git push origin claude/x${IFS}--delete${IFS}feature',
    'git push origin $BRANCH',
    'git push origin claude/$BRANCH',
    'git push origin claude/{a,b}:main',
    'git push origin claude/*',
    'git push origin claude/x~1',
    'git push origin claude/x\\ --force',
    // …and tags can leave through config or --follow-tags (release.yml triggers on v* tags).
    // A redirection doesn't excuse a missing or wrong destination.
    'git push origin 2>&1',
    'git push origin main 2>&1',
    'git push origin claude/a main > /tmp/out.log',
    'git push --follow-tags origin claude/x',
    // Review on #711: git accepts any unique prefix of a long option.
    'git push --tag origin claude/x',
    'git push --follow origin claude/x',
    'git push --force-w origin claude/x',
    'git push --del origin claude/x',
    'git push --pru origin claude/x',
    'git push --rep=https://other-host/x.git origin claude/x',
    'git push --no-such-flag origin claude/x',
    'git push -4 origin claude/x',
    // …config can come in through the environment,
    'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=push.followTags GIT_CONFIG_VALUE_0=true git push origin claude/x',
    'export GIT_CONFIG_COUNT=1; git push origin claude/x',
    'env GIT_SSH_COMMAND=/tmp/x git push origin claude/x',
    // …and the remote was never checked.
    'git push https://other-host/x.git claude/x',
    'git push upstream claude/x',
    'git push -u fork claude/x',
    // …and the word push split by quotes or a backslash.
    // …a heredoc fed to an interpreter runs its body,
    "bash <<'EOF'\ngit push origin main --force\nEOF",
    'sh <<EOF\ngit push origin v9.9.9\nEOF',
    "cat x | bash -s <<'EOF'\ngit push origin main\nEOF",
    // …a stash push doesn't vouch for a real push on the same line,
    'git stash push && git push origin main',
    // …a single & (background) separates commands too,
    'git status & git push origin v9.9.9',
    'git status & git push origin main --force',
    // …and a wrapper before git can add destinations the hook never sees.
    'echo v9.9.9 | xargs git push origin claude/x',
    'xargs git push origin claude/x < /tmp/refs',
    'time git push origin claude/x',
    'sudo git push origin claude/x',
    // …and a global option with a separate value can hide the subcommand.
    'git --super-prefix x push origin main',
    'git --list-cmds foo push origin main',
    'git --exec-path /tmp push origin main',
    "git pu''sh origin main --force",
    'git pu""sh origin main',
    'git p\\ush origin main',
    'git -c push.followTags=true push origin claude/x',
    'git -cpush.followTags=true push origin claude/x',
    'git --config-env=push.followTags=X push origin claude/x',
    // Command and process substitution splice their output into the push when bash runs it.
    'git push origin claude/x`echo;echo v9.9.9`',
    'git push origin claude/x$(echo;echo +HEAD:main)',
    'git push origin claude/x <(echo main)',
    // A heredoc piped into an interpreter runs its body too.
    'cat <<EOF | bash\ngit push origin main\nEOF',
  ])('blocks %s', (cmd) => {
    expect(run(cmd)).toBe(2);
  });
});
