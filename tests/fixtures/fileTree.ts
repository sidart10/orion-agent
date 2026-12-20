/**
 * Mock DirEntry Data Fixtures
 * Right Sidebar Phase 2: Hooks
 *
 * Mock data for Tauri fs plugin testing.
 * Used by: useFileTree.spec.ts
 */

import type { DirEntry } from '@tauri-apps/plugin-fs';

// =============================================================================
// Standard Directory Entries
// =============================================================================

/**
 * Standard directory entries for testing - typical project structure
 */
export const mockRootEntries: DirEntry[] = [
  { name: 'src', isDirectory: true, isFile: false, isSymlink: false },
  { name: 'tests', isDirectory: true, isFile: false, isSymlink: false },
  { name: 'package.json', isDirectory: false, isFile: true, isSymlink: false },
  { name: 'README.md', isDirectory: false, isFile: true, isSymlink: false },
  { name: 'tsconfig.json', isDirectory: false, isFile: true, isSymlink: false },
];

/**
 * Entries with items that should be filtered out
 */
export const mockEntriesWithIgnored: DirEntry[] = [
  { name: 'src', isDirectory: true, isFile: false, isSymlink: false },
  { name: 'node_modules', isDirectory: true, isFile: false, isSymlink: false },
  { name: '.git', isDirectory: true, isFile: false, isSymlink: false },
  { name: '.next', isDirectory: true, isFile: false, isSymlink: false },
  { name: 'dist', isDirectory: true, isFile: false, isSymlink: false },
  { name: 'package.json', isDirectory: false, isFile: true, isSymlink: false },
];

/**
 * Children of src directory
 */
export const mockSrcChildren: DirEntry[] = [
  { name: 'components', isDirectory: true, isFile: false, isSymlink: false },
  { name: 'hooks', isDirectory: true, isFile: false, isSymlink: false },
  { name: 'lib', isDirectory: true, isFile: false, isSymlink: false },
  { name: 'index.ts', isDirectory: false, isFile: true, isSymlink: false },
];

/**
 * Empty directory
 */
export const mockEmptyEntries: DirEntry[] = [];

/**
 * Entries with dotfiles that should NOT be filtered
 */
export const mockEntriesWithDotfiles: DirEntry[] = [
  { name: '.env', isDirectory: false, isFile: true, isSymlink: false },
  { name: '.gitignore', isDirectory: false, isFile: true, isSymlink: false },
  { name: '.eslintrc.js', isDirectory: false, isFile: true, isSymlink: false },
  { name: 'src', isDirectory: true, isFile: false, isSymlink: false },
];

/**
 * All ignored patterns for comprehensive testing
 */
export const mockEntriesAllIgnored: DirEntry[] = [
  { name: 'node_modules', isDirectory: true, isFile: false, isSymlink: false },
  { name: '.git', isDirectory: true, isFile: false, isSymlink: false },
  { name: '.next', isDirectory: true, isFile: false, isSymlink: false },
  { name: 'dist', isDirectory: true, isFile: false, isSymlink: false },
  { name: 'build', isDirectory: true, isFile: false, isSymlink: false },
  { name: '.turbo', isDirectory: true, isFile: false, isSymlink: false },
  { name: '__pycache__', isDirectory: true, isFile: false, isSymlink: false },
  { name: '.venv', isDirectory: true, isFile: false, isSymlink: false },
  { name: 'target', isDirectory: true, isFile: false, isSymlink: false },
  { name: '.idea', isDirectory: true, isFile: false, isSymlink: false },
  { name: '.vscode', isDirectory: true, isFile: false, isSymlink: false },
  { name: '.DS_Store', isDirectory: false, isFile: true, isSymlink: false },
  { name: '_meta.yaml', isDirectory: false, isFile: true, isSymlink: false },
];

/**
 * Mixed entries with ignored and valid items
 */
export const mockMixedEntries: DirEntry[] = [
  { name: 'src', isDirectory: true, isFile: false, isSymlink: false },
  { name: 'node_modules', isDirectory: true, isFile: false, isSymlink: false },
  { name: 'README.md', isDirectory: false, isFile: true, isSymlink: false },
  { name: '.git', isDirectory: true, isFile: false, isSymlink: false },
  { name: 'package.json', isDirectory: false, isFile: true, isSymlink: false },
];

/**
 * Entries with null name (edge case)
 */
export const mockEntriesWithNullName: DirEntry[] = [
  { name: '' as unknown as string, isDirectory: true, isFile: false, isSymlink: false },
  { name: 'valid', isDirectory: true, isFile: false, isSymlink: false },
];

/**
 * Deep nested children for src/components
 */
export const mockComponentsChildren: DirEntry[] = [
  { name: 'ui', isDirectory: true, isFile: false, isSymlink: false },
  { name: 'layout', isDirectory: true, isFile: false, isSymlink: false },
  { name: 'Button.tsx', isDirectory: false, isFile: true, isSymlink: false },
];

/**
 * Children with ignored folders inside
 */
export const mockSrcChildrenWithIgnored: DirEntry[] = [
  { name: 'components', isDirectory: true, isFile: false, isSymlink: false },
  { name: 'node_modules', isDirectory: true, isFile: false, isSymlink: false },
  { name: 'hooks', isDirectory: true, isFile: false, isSymlink: false },
];

// =============================================================================
// Factory Functions
// =============================================================================

/**
 * Creates a directory entry
 */
export function createDirEntry(name: string, isDirectory: boolean = false): DirEntry {
  return {
    name,
    isDirectory,
    isFile: !isDirectory,
    isSymlink: false,
  };
}

/**
 * Creates a folder entry
 */
export function createFolderEntry(name: string): DirEntry {
  return createDirEntry(name, true);
}

/**
 * Creates a file entry
 */
export function createFileEntry(name: string): DirEntry {
  return createDirEntry(name, false);
}

// =============================================================================
// Test Path Constants
// =============================================================================

export const TEST_PATHS = {
  validProject: 'Orion/projects/website-redesign',
  validProject2: 'Orion/projects/mobile-app',
  nonexistent: 'Orion/projects/nonexistent',
  empty: '',
} as const;
