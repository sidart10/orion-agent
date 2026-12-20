/**
 * Prompt loader engine-aware filtering (IMPL-020; mechanism updated 5.1)
 *
 * Verifies that `loadSystemPromptParts(dir, { engine: 'pi' })` excludes
 * `08-tools.md` (Claude-SDK-only file documenting mcp__canvas/services/terminal),
 * while default behavior and `engine: 'claude'` include it.
 *
 * 5.1: the per-engine exclusion is now driven by each file's `engines:`
 * frontmatter header (parsed by the loader), NOT the old PI_SKIPPED_SYSTEM_FILES
 * filename Set — so the 08-tools fixture carries `engines: claude`. A file with
 * NO `engines:` header loads on BOTH engines.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  loadSystemPromptParts,
  loadFullSystemPrompt,
  clearCache,
} from '../../../src-tauri/sidecar/prompts/loader.mjs';

function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'orion-loader-test-'));
  const sys = join(dir, 'system');
  mkdirSync(sys, { recursive: true });
  writeFileSync(join(sys, '01-soul.md'), 'SOUL_BODY');
  writeFileSync(join(sys, '02-action.md'), 'ACTION_BODY');
  writeFileSync(join(sys, '03-para.md'), 'PARA_BODY');
  writeFileSync(join(sys, '04-memory.md'), 'MEMORY_BODY');
  // 5.1: `engines: claude` is what makes this file Pi-skipped now (was the
  // PI_SKIPPED_SYSTEM_FILES filename Set). Body is unchanged; frontmatter is
  // stripped by the loader.
  writeFileSync(
    join(sys, '08-tools.md'),
    "<!--\nname: 'Tools'\nengines: claude\nlayer: tools\n-->\nTOOLS_BODY_CLAUDE_ONLY",
  );
  return dir;
}

describe('loadSystemPromptParts engine filtering (IMPL-020)', () => {
  let dir: string;

  beforeEach(() => {
    clearCache();
    dir = makeFixture();
  });

  it('includes 08-tools.md by default (no engine)', () => {
    const out = loadSystemPromptParts(dir);
    expect(out).toContain('SOUL_BODY');
    expect(out).toContain('TOOLS_BODY_CLAUDE_ONLY');
  });

  it("includes 08-tools.md when engine: 'claude'", () => {
    const out = loadSystemPromptParts(dir, { engine: 'claude' });
    expect(out).toContain('TOOLS_BODY_CLAUDE_ONLY');
  });

  it("excludes 08-tools.md when engine: 'pi'", () => {
    const out = loadSystemPromptParts(dir, { engine: 'pi' });
    expect(out).toContain('SOUL_BODY');
    expect(out).toContain('ACTION_BODY');
    expect(out).toContain('PARA_BODY');
    expect(out).toContain('MEMORY_BODY');
    expect(out).not.toContain('TOOLS_BODY_CLAUDE_ONLY');
  });

  it("loadFullSystemPrompt with engine: 'pi' also excludes 08-tools.md", () => {
    const out = loadFullSystemPrompt(dir, { engine: 'pi' });
    expect(out).not.toContain('TOOLS_BODY_CLAUDE_ONLY');
  });

  it('uses separate cache entries for pi vs default (no cross-contamination)', () => {
    const piOut = loadSystemPromptParts(dir, { engine: 'pi' });
    const allOut = loadSystemPromptParts(dir);
    expect(piOut).not.toContain('TOOLS_BODY_CLAUDE_ONLY');
    expect(allOut).toContain('TOOLS_BODY_CLAUDE_ONLY');
  });

  // M3 (2026-06-29): getDefaultSystemPrompt/getToolsOnlySystemPrompt now pass
  // engine:'claude'. This is a no-op today (no pi-only files), but the invariant
  // we lock is: the Pi full prompt is exactly the Claude full prompt MINUS the
  // claude-only file(s). If anyone adds a pi-only file later, this test catches
  // a divergence that breaks the "Pi ⊂ Claude + claude-only" contract.
  it('parity: Pi full prompt == Claude full prompt minus the claude-only file (M3)', () => {
    const claude = loadFullSystemPrompt(dir, { engine: 'claude' });
    const pi = loadFullSystemPrompt(dir, { engine: 'pi' });

    // Claude carries the claude-only body; Pi does not.
    expect(claude).toContain('TOOLS_BODY_CLAUDE_ONLY');
    expect(pi).not.toContain('TOOLS_BODY_CLAUDE_ONLY');

    // Pi ⊂ Claude: every part Pi emits, Claude also emits.
    for (const part of pi.split('\n\n')) {
      expect(claude).toContain(part);
    }

    // The ONLY difference is the claude-only file: strip it from Claude and
    // normalize blank runs → the Pi prompt.
    const claudeMinus = claude
      .replace('TOOLS_BODY_CLAUDE_ONLY', '')
      .replace(/\n{2,}/g, '\n')
      .trim();
    const piNorm = pi.replace(/\n{2,}/g, '\n').trim();
    expect(claudeMinus).toBe(piNorm);
  });

  afterEach(() => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  });
});
