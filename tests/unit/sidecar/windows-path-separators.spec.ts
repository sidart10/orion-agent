/**
 * Windows Path Separator Tests (Tier 1)
 *
 * Verifies that sidecar modules use path.basename(), path.delimiter, os.tmpdir()
 * instead of platform-specific split('/').pop(), hardcoded ':', and '/tmp'.
 *
 * These are static-analysis tests that read source files and check for
 * cross-platform path operations.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const SIDECAR = join(__dirname, '..', '..', '..', 'src-tauri', 'sidecar');

function readModule(relativePath: string): string {
  return readFileSync(join(SIDECAR, relativePath), 'utf-8');
}

// =============================================================================
// Fix 1: canvas/canvas-tools.mjs — split('/').pop() → path.basename()
// =============================================================================

describe('canvas-tools.mjs: cross-platform path basename', () => {
  it('does not use split("/").pop() for filename extraction', () => {
    const content = readModule('canvas/canvas-tools.mjs');
    // getCanvasMode should NOT use split('/').pop()
    expect(content).not.toMatch(/\.split\(['"]\/['"]\)\.pop\(\)/);
  });

  it('imports basename from path', () => {
    const content = readModule('canvas/canvas-tools.mjs');
    expect(content).toMatch(/import\s+\{[^}]*basename[^}]*\}\s+from\s+['"](?:node:)?path['"]/);
  });

  it('uses basename() in getCanvasMode', () => {
    const content = readModule('canvas/canvas-tools.mjs');
    // Should have basename(filePath) in the getCanvasMode function
    expect(content).toMatch(/basename\(filePath\)/);
  });
});

// =============================================================================
// Fix 2: hooks/project-detect-hook.mjs — split('/').pop() → path.basename()
// =============================================================================

describe('project-detect-hook.mjs: cross-platform path basename', () => {
  it('does not use split("/").pop() for slug extraction', () => {
    const content = readModule('hooks/project-detect-hook.mjs');
    expect(content).not.toMatch(/\.split\(['"]\/['"]\)\.pop\(\)/);
  });

  it('uses basename() for slug extraction', () => {
    const content = readModule('hooks/project-detect-hook.mjs');
    // Should use basename(projectDir) instead of projectDir.split('/').pop()
    expect(content).toMatch(/basename\(projectDir\)/);
  });
});

// =============================================================================
// Fix 3: hooks/para-context-hook.mjs — split('/') for slug → path.basename()
// =============================================================================

describe('para-context-hook.mjs: cross-platform slug extraction', () => {
  it('does not use split("/") for activeEntitySlug extraction', () => {
    const content = readModule('hooks/para-context-hook.mjs');
    // Should NOT have: activeProjectDir.split('/')
    expect(content).not.toMatch(/activeProjectDir\.split\(['"]\/['"]\)/);
  });

  it('uses basename() for slug extraction from project dir', () => {
    const content = readModule('hooks/para-context-hook.mjs');
    // Should use basename(resolvedProjectDir) or equivalent (was activeProjectDir before refactor)
    expect(content).toMatch(/basename\(resolvedProjectDir\)/);
  });
});

// =============================================================================
// Fix 4: observability/langfuse-helpers.mjs — split('/').pop() → path.basename()
// =============================================================================

describe('langfuse-helpers.mjs: cross-platform path basename', () => {
  it('does not use split("/").pop() for filename extraction', () => {
    const content = readModule('observability/langfuse-helpers.mjs');
    expect(content).not.toMatch(/\.split\(['"]\/['"]\)\.pop\(\)/);
  });

  it('imports basename from path', () => {
    const content = readModule('observability/langfuse-helpers.mjs');
    expect(content).toMatch(/import\s+\{[^}]*basename[^}]*\}\s+from\s+['"](?:node:)?path['"]/);
  });

  it('uses basename() for file name extraction in summary', () => {
    const content = readModule('observability/langfuse-helpers.mjs');
    // Should use basename(f) instead of f.split('/').pop()
    expect(content).toMatch(/basename\(f\)/);
  });
});

// =============================================================================
// Fix 5: memory/tools.mjs — split('/')[0] without normalizePath → normalize first
// =============================================================================

describe('memory/tools.mjs: no platform-specific path splitting', () => {
  it('does not use split("/") for path extraction anywhere', () => {
    const content = readModule('memory/tools.mjs');
    // emitTaskDataChanged was removed from tools.mjs — taskDataChanged
    // emission now lives in query/message-processor.mjs (Claude) and
    // engine/pi-tool-complete-side-effects.mjs (Pi). The cross-platform
    // invariant remains: the module must not split paths on '/'.
    expect(content).not.toMatch(/\.split\(['"]\/['"]\)/);
  });

  it('imports getOrionHome from lib/paths.mjs for vault path resolution', () => {
    const content = readModule('memory/tools.mjs');
    // tools.mjs still uses getOrionHome for PARA operations (via paraOps)
    expect(content).toMatch(/import\s+\{[^}]*getOrionHome[^}]*\}\s+from\s+['"][^'"]*lib\/paths\.mjs['"]/);
  });
});

// =============================================================================
// Fix 6: media/code-executor.mjs — REMOVED in Phase 6 (migrated to CLI)
// =============================================================================

// code-executor.mjs was deleted as part of the MCP-to-CLI migration.
// Media execution now uses the `orion media` CLI commands.

// =============================================================================
// Fix 7: plugins/plugin-registry.mjs — hardcoded '/tmp' → os.tmpdir()
// =============================================================================

describe('plugin-registry.mjs: cross-platform temp directory', () => {
  it('does not use hardcoded /tmp for temp directory', () => {
    const content = readModule('plugins/plugin-registry.mjs');
    // Should NOT have: _deps.join('/tmp', ...)
    expect(content).not.toMatch(/_deps\.join\(['"]\/tmp['"]/);
  });

  it('uses tmpdir() for temp directory', () => {
    const content = readModule('plugins/plugin-registry.mjs');
    // Should use os.tmpdir() or _deps.tmpdir()
    expect(content).toMatch(/tmpdir\(\)/);
  });
});
