/**
 * Windows Path Migration Tests (Phase 0.1)
 *
 * Verifies that sidecar modules use getOrionHome() + path.join()
 * instead of string concatenation with hardcoded forward slashes
 * for ~/Orion/ paths.
 *
 * These tests confirm that the migration to cross-platform path utilities
 * was completed correctly across all 12 target files.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const SIDECAR = join(__dirname, '..', '..', '..', 'src-tauri', 'sidecar');

/**
 * Read file contents for static analysis.
 */
function readModule(relativePath: string): string {
  return readFileSync(join(SIDECAR, relativePath), 'utf-8');
}

// =============================================================================
// Test: All target files import from lib/paths.mjs
// =============================================================================

describe('Windows path migration: imports', () => {
  const FILES_NEEDING_GETORIONHOME = [
    'para-sync-handler.mjs',
    'canvas/canvas-tools.mjs',
    'memory/tools.mjs',
    'hooks/inbox-confirmer-hook.mjs',
    'hooks/morning-trigger-hook.mjs',
    'hooks/project-detect-hook.mjs',
    'plugins/constants.mjs',
    // media/output-resolver.mjs removed in Phase 6 (migrated to CLI)
    // cron/memory-indexer.mjs + cron/para-reconciler.mjs removed in
    // WFS-remove-ambient-background-services-2026-05-27 IMPL-005 (ambient modules deleted)
    'scripts/butler/lib/para.mjs',
  ];

  for (const file of FILES_NEEDING_GETORIONHOME) {
    it(`${file} imports getOrionHome or requireVaultRoot from lib/paths.mjs`, () => {
      const content = readModule(file);
      // Should import getOrionHome or requireVaultRoot from a relative path to lib/paths.mjs
      expect(content).toMatch(/import\s+\{[^}]*(getOrionHome|requireVaultRoot)[^}]*\}\s+from\s+['"][^'"]*lib\/paths\.mjs['"]/);
    });
  }
});

// =============================================================================
// Test: No hardcoded ~/Orion/ string concatenation in filesystem paths
// =============================================================================

describe('Windows path migration: no hardcoded path concatenation', () => {
  it('para-sync-handler.mjs does not use template literal for orionBase', () => {
    const content = readModule('para-sync-handler.mjs');
    // Should NOT have: `${home}/Orion/`
    expect(content).not.toMatch(/`\$\{home\}\/Orion\/`/);
    expect(content).not.toMatch(/`\$\{home\}\/Orion`/);
  });

  it('canvas/canvas-tools.mjs does not use process.env.HOME + /Orion/', () => {
    const content = readModule('canvas/canvas-tools.mjs');
    // Should NOT have: process.env.HOME ... '/Orion/'
    expect(content).not.toMatch(/process\.env\.HOME.*['"]\/Orion\//);
  });

  it('memory/tools.mjs does not use process.env.HOME for Orion path construction', () => {
    const content = readModule('memory/tools.mjs');
    // In the emitTaskSync function, should not build orion paths with process.env.HOME
    expect(content).not.toMatch(/const\s+home\s*=\s*process\.env\.HOME/);
    expect(content).not.toMatch(/`\$\{home\}\/Orion\/`/);
  });

  it('hooks/inbox-confirmer-hook.mjs uses normalizePath or getOrionHome', () => {
    const content = readModule('hooks/inbox-confirmer-hook.mjs');
    // Should import normalizePath for cross-platform path containment
    expect(content).toMatch(/normalizePath/);
  });

  it('scripts/butler/lib/para.mjs uses getOrionHome() for ORION_DIR', () => {
    const content = readModule('scripts/butler/lib/para.mjs');
    // Should NOT have: join(homedir(), 'Orion')
    expect(content).not.toMatch(/join\(homedir\(\),\s*['"]Orion['"]\)/);
  });

  // media/output-resolver.mjs removed in Phase 6 (migrated to CLI)

  it('plugins/constants.mjs uses getOrionHome() not join(homedir(), "Orion"...)', () => {
    const content = readModule('plugins/constants.mjs');
    // Should NOT have: join(homedir(), 'Orion', ...)
    expect(content).not.toMatch(/join\(homedir\(\),\s*['"]Orion['"]/);
  });
});

// =============================================================================
// Test: Verify getOrionHome() is used for path construction
// =============================================================================

describe('Windows path migration: getOrionHome() usage', () => {
  it('para-sync-handler.mjs uses getOrionHome() in detectParaPath', () => {
    const content = readModule('para-sync-handler.mjs');
    expect(content).toMatch(/getOrionHome\(\)/);
  });

  it('canvas/canvas-tools.mjs uses getOrionHome() for validation', () => {
    const content = readModule('canvas/canvas-tools.mjs');
    expect(content).toMatch(/getOrionHome\(\)/);
  });

  it('memory/tools.mjs uses getOrionHome() in emitTaskSync', () => {
    const content = readModule('memory/tools.mjs');
    // Should call getOrionHome() somewhere in the module
    expect(content).toMatch(/getOrionHome\(\)/);
  });

  it('hooks/morning-trigger-hook.mjs uses getOrionHome() for ORION_DIR', () => {
    const content = readModule('hooks/morning-trigger-hook.mjs');
    expect(content).toMatch(/getOrionHome\(\)/);
  });

  it('hooks/project-detect-hook.mjs uses getOrionHome() for PROJECTS_DIR', () => {
    const content = readModule('hooks/project-detect-hook.mjs');
    expect(content).toMatch(/getOrionHome\(\)/);
  });

  // cron/memory-indexer.mjs + cron/para-reconciler.mjs removed in WFS-remove-ambient-background-services-2026-05-27 IMPL-005

  it('scripts/butler/lib/para.mjs uses getOrionHome()', () => {
    const content = readModule('scripts/butler/lib/para.mjs');
    expect(content).toMatch(/getOrionHome\(\)/);
  });

  // media/output-resolver.mjs removed in Phase 6 (migrated to CLI)

  it('plugins/constants.mjs uses getOrionHome()', () => {
    const content = readModule('plugins/constants.mjs');
    expect(content).toMatch(/getOrionHome\(\)/);
  });
});

// =============================================================================
// Test: User-facing display strings preserved (~/Orion/ in prompts)
// =============================================================================

describe('Windows path migration: display strings preserved', () => {
  it('canvas/canvas-tools.mjs preserves ~/Orion/ in tool descriptions', () => {
    const content = readModule('canvas/canvas-tools.mjs');
    // Tool descriptions should still reference ~/Orion/ for user display
    expect(content).toMatch(/~\/Orion\//);
  });

  it('memory/tools.mjs resolves vault paths via getOrionHome (no hardcoded display paths)', () => {
    const content = readModule('memory/tools.mjs');
    // The old select_project/create_task descriptions hardcoded
    // ~/Orion/Projects/; post vault-per-uid migration the descriptions no
    // longer embed a literal path — vault resolution goes through getOrionHome.
    expect(content).toMatch(/getOrionHome/);
    expect(content).not.toMatch(/~\/Orion\/Projects\//);
  });

});

// =============================================================================
// Test: lib/paths.mjs exists and exports correctly
// =============================================================================

describe('lib/paths.mjs shared utility', () => {
  it('exports getOrionHome, normalizePath, isWithinOrion', () => {
    const content = readModule('lib/paths.mjs');
    expect(content).toMatch(/export function getOrionHome/);
    expect(content).toMatch(/export function normalizePath/);
    expect(content).toMatch(/export function isWithinOrion/);
  });

  it('getOrionHome uses path.join not string concatenation', () => {
    const content = readModule('lib/paths.mjs');
    expect(content).toMatch(/join\(homedir\(\),\s*['"]Orion['"]\)/);
    // Should NOT have string concat like homedir() + '/Orion'
    expect(content).not.toMatch(/homedir\(\)\s*\+\s*['"]\/Orion/);
  });
});
