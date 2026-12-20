/**
 * lint-html-artifact-hook — thin-wrapper behavior.
 *
 * The linter itself is exhaustively covered by
 * tests/unit/sidecar/design-systems/lint-artifact.spec.ts (111 cases).
 * This suite proves only the PostToolUse wrapper: it fires on the canvas
 * html action, no-ops on everything else, returns the dual-engine
 * `hookSpecificOutput.additionalContext` shape, and never nags on
 * clean / P2-only output.
 *
 * Run as a child process to exercise the real stdin/stdout contract both
 * engines drive it with.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const HOOK = join(
  __dirname,
  '../../../../src-tauri/sidecar/hooks/lint-html-artifact-hook.mjs',
);

function runHook(payload: unknown): any {
  const res = spawnSync('node', [HOOK], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 10000,
  });
  expect(res.status).toBe(0);
  return JSON.parse(res.stdout || '{}');
}

describe('lint-html-artifact-hook', () => {
  it('surfaces an additionalContext reminder for a P0 artifact (canvas html action)', () => {
    const out = runHook({
      tool_name: 'mcp__canvas__canvas',
      tool_input: {
        action: 'html',
        html: '<div style="background: #6366f1">Hi</div>',
      },
    });
    const ctx = out?.hookSpecificOutput?.additionalContext;
    expect(out?.hookSpecificOutput?.hookEventName).toBe('PostToolUse');
    expect(ctx).toContain('<artifact-lint>');
    expect(ctx).toContain('ai-default-indigo');
  });

  it('no-ops on a different tool', () => {
    const out = runHook({
      tool_name: 'Write',
      tool_input: { file_path: '/x', content: '#6366f1' },
    });
    expect(out).toEqual({});
  });

  it('no-ops on a canvas action that is not html', () => {
    const out = runHook({
      tool_name: 'mcp__canvas__canvas',
      tool_input: { action: 'open_file', filePath: '/tmp/report.html' },
    });
    expect(out).toEqual({});
  });

  it('no-ops on a clean, well-tokenized artifact', () => {
    const out = runHook({
      tool_name: 'mcp__canvas__canvas',
      tool_input: {
        action: 'html',
        html: `
          <style>
            :root { --accent: #2f6feb; --font-display: Georgia, serif; }
            h1 { font-family: var(--font-display); }
            .cta { background: var(--accent); color: #fff; }
          </style>
          <section data-od-id="hero"><h1>Considered</h1></section>
        `,
      },
    });
    expect(out).toEqual({});
  });

  it('does not nag on a P2-only artifact (missing section anchor, otherwise clean)', () => {
    const out = runHook({
      tool_name: 'mcp__canvas__canvas',
      tool_input: {
        action: 'html',
        // A <section> without data-od-id is the only (P2) issue here.
        html: `
          <style>:root { --accent: #2f6feb; --font-display: Georgia, serif; }
            h1 { font-family: var(--font-display); }</style>
          <section><h1>No anchor</h1></section>
        `,
      },
    });
    expect(out).toEqual({});
  });

  it('no-ops gracefully on missing html', () => {
    const out = runHook({
      tool_name: 'mcp__canvas__canvas',
      tool_input: { action: 'html' },
    });
    expect(out).toEqual({});
  });

  it('accepts camelCase field names (Claude SDK surface)', () => {
    const out = runHook({
      toolName: 'mcp__canvas__canvas',
      toolInput: {
        action: 'html',
        html: '<h2>🚀 Faster</h2>',
      },
    });
    expect(out?.hookSpecificOutput?.additionalContext).toContain('emoji-icon');
  });
});
