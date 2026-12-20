/**
 * Tests for loadEntityClaudeMd() from para-context-hook.mjs
 *
 * Covers:
 * 1. Returns content when CLAUDE.md exists
 * 2. Returns null for missing file
 * 3. Returns null for empty/whitespace-only file
 * 4. Truncates at 1500 chars with clean line break
 * 5. Returns null for non-existent directory
 * 6. Short content returned as-is (no truncation)
 */

import { describe, it, expect, afterEach } from 'vitest';
import { mkdirSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

describe('loadEntityClaudeMd', () => {
  const tmpBase = join(tmpdir(), `entity-ctx-test-${process.pid}`);

  afterEach(() => {
    try { rmSync(tmpBase, { recursive: true, force: true }); } catch { /* ok */ }
  });

  // 1. Returns content when CLAUDE.md exists
  it('returns content when CLAUDE.md exists', async () => {
    const entityDir = join(tmpBase, 'my-project');
    mkdirSync(entityDir, { recursive: true });
    writeFileSync(join(entityDir, 'CLAUDE.md'), '# My Project\n\nThis is context.');

    const mod = await import('../../../src-tauri/sidecar/hooks/para-context-hook.mjs');
    const result = mod.loadEntityClaudeMd(entityDir);
    expect(result).toBe('# My Project\n\nThis is context.');
  });

  // 2. Returns null for missing file
  it('returns null for missing CLAUDE.md', async () => {
    const entityDir = join(tmpBase, 'no-claude');
    mkdirSync(entityDir, { recursive: true });

    const mod = await import('../../../src-tauri/sidecar/hooks/para-context-hook.mjs');
    const result = mod.loadEntityClaudeMd(entityDir);
    expect(result).toBeNull();
  });

  // 3. Returns null for empty file
  it('returns null for empty CLAUDE.md', async () => {
    const entityDir = join(tmpBase, 'empty');
    mkdirSync(entityDir, { recursive: true });
    writeFileSync(join(entityDir, 'CLAUDE.md'), '   \n  \n  ');

    const mod = await import('../../../src-tauri/sidecar/hooks/para-context-hook.mjs');
    const result = mod.loadEntityClaudeMd(entityDir);
    expect(result).toBeNull();
  });

  // 4. Truncates at 1500 chars with clean line break
  it('truncates at 1500 chars with clean line break', async () => {
    const entityDir = join(tmpBase, 'long');
    mkdirSync(entityDir, { recursive: true });
    // Create content with known line breaks
    const lines: string[] = [];
    for (let i = 0; i < 100; i++) {
      lines.push(`Line ${i}: ${'x'.repeat(20)}`);
    }
    const content = lines.join('\n'); // Well over 1500 chars
    writeFileSync(join(entityDir, 'CLAUDE.md'), content);

    const mod = await import('../../../src-tauri/sidecar/hooks/para-context-hook.mjs');
    const result = mod.loadEntityClaudeMd(entityDir);
    expect(result).not.toBeNull();
    expect(result!.endsWith('\n...')).toBe(true);
    // The content before \n... should be <= 1500 chars
    const beforeEllipsis = result!.replace(/\n\.\.\.$/, '');
    expect(beforeEllipsis.length).toBeLessThanOrEqual(1500);
  });

  // 5. Returns null for non-existent directory
  it('returns null for non-existent directory', async () => {
    const mod = await import('../../../src-tauri/sidecar/hooks/para-context-hook.mjs');
    const result = mod.loadEntityClaudeMd('/tmp/__does_not_exist_entity__');
    expect(result).toBeNull();
  });

  // 6. Content under 1500 chars returned as-is (no truncation)
  it('returns short content as-is without truncation', async () => {
    const entityDir = join(tmpBase, 'short');
    mkdirSync(entityDir, { recursive: true });
    const content = '## Notes\n\nKeep this exactly as is.';
    writeFileSync(join(entityDir, 'CLAUDE.md'), content);

    const mod = await import('../../../src-tauri/sidecar/hooks/para-context-hook.mjs');
    const result = mod.loadEntityClaudeMd(entityDir);
    expect(result).toBe(content);
  });
});
