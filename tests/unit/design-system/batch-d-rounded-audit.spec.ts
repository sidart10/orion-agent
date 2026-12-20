/**
 * Batch D: Rounded Corner Audit + Spinner Fix
 *
 * Tests that:
 * 1. The CSS spinner carve-out exists in design-system globals
 * 2. All affected components have rounded-* classes removed
 * 3. Spinners (animate-spin) still get rounded-full via CSS
 * 4. The ContextSidebar test no longer asserts on rounded-xl
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const PROJECT_ROOT = resolve(__dirname, '../../..');

// --- Part 1: CSS Spinner Carve-out ---

describe('Spinner CSS carve-out', () => {
  let dsGlobalsCss: string;

  beforeAll(() => {
    dsGlobalsCss = readFileSync(
      resolve(PROJECT_ROOT, 'design-system/styles/globals.css'),
      'utf-8'
    );
  });

  it('has .animate-spin rule with border-radius: 9999px !important', () => {
    // The carve-out must exist inside @layer base to allow spinners to be circular
    // despite the global border-radius: 0 !important rule
    expect(dsGlobalsCss).toMatch(/\.animate-spin\s*\{[^}]*border-radius:\s*9999px\s*!important/);
  });

  it('the carve-out is inside @layer base', () => {
    // Find all @layer base blocks and check if .animate-spin is inside one
    const layerBaseBlocks = dsGlobalsCss.match(/@layer\s+base\s*\{[\s\S]*?\n\}/g) || [];
    const hasSpinnerInLayer = layerBaseBlocks.some(block =>
      block.includes('.animate-spin') && block.includes('border-radius')
    );
    expect(hasSpinnerInLayer).toBe(true);
  });
});

// --- Part 2: No dead rounded-* classes in source files ---

describe('Dead rounded-* class removal', () => {
  // These are the files that should have NO rounded-* classes after cleanup
  // (except animate-spin spinners which are handled by CSS)
  const CLEANED_FILES: Array<{ path: string; allowSpinnerRoundedFull: boolean }> = [
    { path: 'src/components/auth/SignInScreen.tsx', allowSpinnerRoundedFull: true },
    { path: 'src/components/chat/PDFPreviewDialog.tsx', allowSpinnerRoundedFull: false },
    { path: 'src/components/chat/permission/PermissionBlock.tsx', allowSpinnerRoundedFull: false },
    { path: 'src/components/chat/permission/PermissionActions.tsx', allowSpinnerRoundedFull: false },
    { path: 'src/components/chat/permission/PermissionCollapsed.tsx', allowSpinnerRoundedFull: false },
    // ToolMemory.tsx was deleted in 6e9aa98d7 (permission Allow split-button)
    { path: 'src/components/chat/permission/DangerWarning.tsx', allowSpinnerRoundedFull: false },
    { path: 'src/components/chat/permission/FolderPermissionOption.tsx', allowSpinnerRoundedFull: false },
    { path: 'src/components/context/ContextSidebar.tsx', allowSpinnerRoundedFull: false },
    { path: 'src/components/chat/UserMessage.tsx', allowSpinnerRoundedFull: false },
    { path: 'src/components/canvas/UniversalSelectionToolbar.tsx', allowSpinnerRoundedFull: false },
  ];

  it.each(CLEANED_FILES)(
    '$path has no dead rounded-* classes',
    ({ path, allowSpinnerRoundedFull }) => {
      const filePath = resolve(PROJECT_ROOT, path);
      const content = readFileSync(filePath, 'utf-8');

      // Find all className strings and extract rounded-* usage
      // Match rounded-* in className strings (simple: find in file content)
      const lines = content.split('\n');
      const violations: string[] = [];

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        // Skip comments and imports
        if (line.trim().startsWith('//') || line.trim().startsWith('*') || line.trim().startsWith('import')) continue;

        // Look for rounded-* in className strings (but NOT in comments or variable names)
        const roundedMatches = line.match(/rounded-(?:sm|md|lg|xl|2xl|3xl|none)/g);
        if (roundedMatches) {
          violations.push(`Line ${i + 1}: ${roundedMatches.join(', ')} — ${line.trim().substring(0, 80)}`);
        }

        // Check for bare "rounded" used as a class (not as part of other words)
        // Match: 'rounded' or "rounded" or `rounded` in className context
        // But NOT: rounded-full, rounded-sm, etc (already caught above or allowed for spinners)
        if (/\brounded\b/.test(line) && !/rounded-/.test(line) && !line.trim().startsWith('//') && !line.trim().startsWith('*')) {
          // Check it's in a className-like context (has quotes around it or is in a template literal)
          if (/['"`].*\brounded\b/.test(line) || /className.*rounded/.test(line)) {
            violations.push(`Line ${i + 1}: bare "rounded" — ${line.trim().substring(0, 80)}`);
          }
        }

        // Check for rounded-full — only allowed on animate-spin elements
        if (/rounded-full/.test(line) && !line.trim().startsWith('//') && !line.trim().startsWith('*')) {
          if (allowSpinnerRoundedFull && /animate-spin/.test(line)) {
            // This is OK — spinner element
            continue;
          }
          violations.push(`Line ${i + 1}: rounded-full without animate-spin — ${line.trim().substring(0, 80)}`);
        }
      }

      expect(violations).toEqual([]);
    }
  );
});

// --- Part 3: Verify PermissionActions buttonBase has no rounded ---

describe('PermissionActions buttonBase string', () => {
  it('buttonBase does not contain rounded-lg', () => {
    const content = readFileSync(
      resolve(PROJECT_ROOT, 'src/components/chat/permission/PermissionActions.tsx'),
      'utf-8'
    );
    // The buttonBase template string should not have rounded-lg
    const buttonBaseLine = content.split('\n').find(l => l.includes('buttonBase'));
    expect(buttonBaseLine).toBeDefined();
    expect(buttonBaseLine).not.toContain('rounded-lg');
  });
});
