/**
 * file-ignore — shared file/directory ignore rules for project-dir scans.
 *
 * Extracted from `useFileTree.ts` (F2) so the lazy folder tree (`useFileTree`)
 * and the bounded by-type scan (`useProjectFiles`) filter the SAME set and can
 * never drift apart. Pure, unit-tested. No behavior change vs the prior
 * module-private `shouldIgnore` in `useFileTree`.
 */

/**
 * Directories and files to filter out from any project scan.
 * These are typically large, generated, or system files.
 */
export const IGNORED_PATTERNS = [
  // Version control
  '.git',
  '.svn',
  '.hg',
  // Dependencies
  'node_modules',
  '.pnpm',
  'vendor',
  '.venv',
  '__pycache__',
  // Build outputs
  'dist',
  'build',
  '.next',
  '.turbo',
  'target',
  // IDE/Editor
  '.idea',
  '.vscode',
  // OS
  '.DS_Store',
  'Thumbs.db',
]

/**
 * Check if a name should be filtered out of a project scan.
 */
export function shouldIgnore(name: string | null): boolean {
  if (!name) return true
  if (IGNORED_PATTERNS.includes(name)) return true
  // Orion internal YAML: _meta.yaml, _index.yaml, _queue.yaml, tasks.yaml, etc.
  if (name.endsWith('.yaml') || name.endsWith('.yml')) return true
  // Orion internal config directory
  if (name === '.orion') return true
  return false
}
