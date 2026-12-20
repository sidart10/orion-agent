/**
 * Tests for scripts/claude/pr-tier.sh (#712): the review tier a pull request gets from its
 * changed files. The strictest tier of any file wins. `docs` skips the review, so the script
 * rates up when unsure: only docs/ and root-level Markdown are docs, and anything that configures
 * the agents, CI or the review is `gate` at any depth.
 */

import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import { writeFileSync, mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const SCRIPT = join(ROOT, 'scripts', 'claude', 'pr-tier.sh');

function tier(files: string[], env: Record<string, string> = {}) {
  const res = spawnSync('bash', [SCRIPT], {
    input: files.join('\n'),
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  expect(res.status).toBe(0);
  return res.stdout.trim();
}

describe('pr-tier.sh', () => {
  it('rates docs and Markdown as docs', () => {
    expect(tier(['docs/architecture/model-catalog.md', 'README.md', 'docs/img/a.png'])).toBe(
      'docs',
    );
  });

  it('rates ordinary app code as standard', () => {
    expect(tier(['src/components/ChatInput.tsx', 'tests/unit/foo.spec.ts'])).toBe('standard');
  });

  it('rates runtime prompts as standard even though they are Markdown', () => {
    expect(tier(['prompts/agents/butler/AGENTS.md'])).toBe('standard');
    expect(tier(['prompts/skills/x/SKILL.md', 'docs/a.md'])).toBe('standard');
  });

  it.each([
    'src/db/migrations/runner.ts',
    'orion-worker/src/routes/usage.ts',
    'src-tauri/sidecar/permissions/policy.mjs',
    'src-tauri/sidecar/engine/pi-sandbox/index.mjs',
    'src-tauri/src/credentials/mod.rs',
    'src-tauri/src/sync/ws.rs',
    'src-tauri/tauri.conf.json',
    'src-tauri/capabilities/default.json',
    'package.json',
    'src-tauri/sidecar/package-lock.json',
    'src-tauri/Cargo.lock',
  ])('rates %s as deep', (file) => {
    expect(tier([file])).toBe('deep');
  });

  it.each([
    '.github/workflows/claude-review.yml',
    '.claude/settings.json',
    'scripts/claude/pr-tier.sh',
    'scripts/cloud/session-start.sh',
    '.husky/pre-commit',
    '.lintstagedrc.json',
    '.gitmodules',
    '.mcp.json',
    'REVIEW.md',
    'AGENTS.md',
    'CLAUDE.md',
    'CLAUDE.local.md',
    // Nested instruction files and config load for any session that reads near them.
    'src/CLAUDE.md',
    'src-tauri/AGENTS.md',
    'docs/CLAUDE.md',
    'src/.claude/skills/x/SKILL.md',
    'packages/a/.mcp.json',
    // .claude/skills/* symlink into .agents/, so it is .claude/ content.
    '.agents/skills/prune-tests/SKILL.md',
    // Case variants: a macOS checkout treats these as the same file.
    'claude.md',
    '.GitHub/workflows/x.yml',
  ])('rates %s as gate', (file) => {
    expect(tier([file])).toBe('gate');
  });

  it('rates Markdown below the root as standard, never docs', () => {
    // Bundled into the app and copied at runtime, like prompts/.
    expect(tier(['src-tauri/sidecar/ccw/assets/skills/x/SKILL.md'])).toBe('standard');
    expect(tier(['Prompts/x.md'])).toBe('standard');
    expect(tier(['src/components/README.md'])).toBe('standard');
  });

  it("rates Orion's own runtime agent files as standard, not gate", () => {
    expect(tier(['prompts/agents/zoe/AGENTS.md'])).toBe('standard');
    expect(tier(['prompts/design-templates/AGENTS.md'])).toBe('standard');
    expect(tier(['src-tauri/sidecar/ccw/assets/claude-cli/CLAUDE.md'])).toBe('standard');
  });

  it('rates an instruction file elsewhere under prompts/ or the sidecar as gate', () => {
    // These would instruct the dev agents (and this reviewer), not Orion's runtime.
    expect(tier(['src-tauri/sidecar/CLAUDE.md'])).toBe('gate');
    expect(tier(['src-tauri/sidecar/query/AGENTS.md'])).toBe('gate');
    expect(tier(['prompts/CLAUDE.md'])).toBe('gate');
  });

  it('rates a bare .claude or .agents entry (a symlink) as gate', () => {
    expect(tier(['src/.claude'])).toBe('gate');
    expect(tier(['.agents'])).toBe('gate');
    expect(tier(['packages/a/.agents'])).toBe('gate');
  });

  it('rates only document file types under docs/ as docs', () => {
    expect(tier(['docs/design/mockups/chat.html', 'docs/img/a.png', 'docs/PRD.md'])).toBe('docs');
    expect(tier(['docs/notes/skills/x/SKILL.md'])).toBe('docs');
    expect(tier(['docs/x.ts'])).toBe('standard');
    expect(tier(['docs/design/mockups/app.js'])).toBe('standard');
    expect(tier(['docs/data.json'])).toBe('standard');
  });

  it.each([
    'evals/uv.lock',
    'scripts/tauri-signer/Cargo.toml',
    'scripts/tauri-signer/Cargo.lock',
    'skills-lock.json',
    'npm-shrinkwrap.json',
    'evals/langfuse/package.json',
    '.nvmrc',
    'orion-worker/.npmrc',
    'tools/requirements.txt',
    'evals/.python-version',
  ])('rates the install surface (%s) as deep', (file) => {
    expect(tier([file])).toBe('deep');
  });

  it('lets the strictest file decide, whatever the order', () => {
    expect(tier(['docs/a.md', 'src/x.ts', 'orion-worker/src/y.ts'])).toBe('deep');
    expect(tier(['REVIEW.md', 'orion-worker/src/y.ts', 'docs/a.md'])).toBe('gate');
    expect(tier(['orion-worker/src/y.ts', 'docs/a.md', '.github/CODEOWNERS'])).toBe('gate');
  });

  it('rates a CODEOWNERS path as deep: exact, directory and glob entries', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-tier-test-'));
    const codeowners = join(dir, 'CODEOWNERS');
    writeFileSync(
      codeowners,
      '# comment\n\n/src-tauri/src/sidecar/events.rs @someone\n/src/billing/ @someone\n*.proto @someone\n',
    );
    const env = { PR_TIER_CODEOWNERS: codeowners };
    expect(tier(['src-tauri/src/sidecar/events.rs'], env)).toBe('deep');
    expect(tier(['src/billing/plans/pro.ts'], env)).toBe('deep');
    expect(tier(['src/ipc/schema.proto'], env)).toBe('deep');
    expect(tier(['src-tauri/src/sidecar/manager.rs'], env)).toBe('standard');
    // An owned docs file is reviewed, and an owned gate file stays gate.
    writeFileSync(codeowners, '/docs/legal/ @someone\n/.github/ @someone\n');
    expect(tier(['docs/legal/terms.md'], env)).toBe('deep');
    expect(tier(['.github/workflows/x.yml'], env)).toBe('gate');
  });

  it('reads the real CODEOWNERS file by default', () => {
    expect(tier(['src-tauri/src/sidecar/events.rs'])).toBe('deep');
  });

  it('never rates an empty or blank change as docs', () => {
    expect(tier([])).toBe('standard');
    expect(tier(['', ''])).toBe('standard');
  });

  it('handles a last line with no trailing newline and paths with spaces', () => {
    expect(tier(['docs/a.md', 'src/my file.ts'])).toBe('standard');
  });
});
