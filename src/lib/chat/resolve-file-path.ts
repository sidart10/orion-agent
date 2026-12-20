/**
 * Resolves file paths to absolute, using project context for relative paths.
 * Used by ClickableCode and ClickableText to resolve paths before opening.
 */

import { getHomeDir, getOrionRoot, isPathServiceReady } from '@/lib/path-service'
import { isRelativePath } from './file-path-detection'

const VAULT_ROOT_SEGMENTS = new Set(['Projects', 'Areas', 'Resources', 'Archive', 'Inbox'])

function isVaultRootRelativePath(path: string): boolean {
  const firstSegment = path.split('/')[0]
  return VAULT_ROOT_SEGMENTS.has(firstSegment)
}

/**
 * Resolve a file path to absolute, using project context for relative paths.
 *
 * Resolution order:
 * 1. Tilde paths (~/) → expand to home directory
 * 2. Already absolute (/) → passthrough
 * 3. Vault-root-relative PARA paths → prepend active vault root
 * 4. Other relative paths → prepend projectDir if available
 * 5. No project context → return as-is (graceful degradation)
 *
 * @param rawPath - The path as written in the message
 * @param projectDir - Absolute path to the active project directory (or null)
 * @returns Absolute path, or the original path if no resolution is possible
 */
export function resolveFilePath(rawPath: string, projectDir: string | null): string {
  const trimmed = rawPath.trim()

  // Tilde paths: ~/foo -> /Users/example/foo
  if (trimmed.startsWith('~/') && isPathServiceReady()) {
    return `${getHomeDir()}/${trimmed.slice(2)}`
  }

  // Already absolute
  if (trimmed.startsWith('/')) {
    return trimmed
  }

  // Vault-root-relative PARA paths emitted in chat (e.g. Projects/foo/page.html)
  // must not be joined to the active project directory. The canvas store also
  // resolves vault-relative paths, but doing it here keeps click handling honest.
  if (isVaultRootRelativePath(trimmed)) {
    if (isPathServiceReady()) {
      return `${getOrionRoot()}/${trimmed}`
    }
    return trimmed
  }

  // Project-relative path: needs project context
  if (isRelativePath(trimmed) && projectDir) {
    // Strip ./ prefix if present
    const relative = trimmed.startsWith('./') ? trimmed.slice(2) : trimmed
    return `${projectDir}/${relative}`
  }

  // No project context — return as-is (will gracefully fail to open)
  return trimmed
}
