/**
 * Detects file paths in inline code spans and plain text for clickable linking.
 * Used by ClickableCode and ClickableText components in AgentMessage.
 *
 * Multi-strategy detection:
 * 1. Paths with extensions (absolute, tilde, relative — requires at least one `/`)
 * 2. Well-known extension-less files (Dockerfile, .gitignore, etc.)
 * 3. Single filenames with known code extensions (inline-code only)
 * 4. Absolute paths without extensions (/usr/local/bin/node)
 */

/** Detection context controls how strict matching is */
export type DetectionContext = 'inline-code' | 'plain-text'

/** Well-known extension-less files that should be clickable */
const WELL_KNOWN_FILES = new Set([
  'Dockerfile', 'Makefile', 'Vagrantfile', 'Procfile', 'Gemfile',
  'Rakefile', 'Brewfile', 'Justfile', 'Taskfile',
  '.gitignore', '.gitattributes', '.gitmodules',
  '.dockerignore', '.eslintignore', '.prettierignore',
  '.env', '.env.local', '.env.production', '.env.development',
  '.editorconfig', '.npmrc', '.nvmrc', '.yarnrc',
  'LICENSE', 'CHANGELOG', 'README', 'CONTRIBUTING',
  'CLAUDE.md', '_meta.yaml',
])

/** Known code/config extensions for single-filename detection (inline-code only) */
const KNOWN_CODE_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs',
  'json', 'jsonc', 'json5',
  'md', 'mdx',
  'yaml', 'yml', 'toml',
  'rs', 'py', 'go', 'rb', 'java', 'swift', 'c', 'cpp', 'h',
  'css', 'scss', 'less',
  'html', 'htm', 'xml', 'svg',
  'sh', 'bash', 'zsh',
  'sql', 'graphql', 'gql',
  'env', 'ini', 'cfg', 'conf',
  'txt', 'log', 'csv',
  'lock', 'prisma', 'proto',
])

/** Known extensions for plain-text path validation (subset — must be unambiguous) */
const KNOWN_PLAIN_TEXT_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs',
  'json', 'md', 'yaml', 'yml', 'toml',
  'rs', 'py', 'go', 'rb', 'java', 'swift', 'c', 'cpp', 'h',
  'css', 'scss', 'html', 'htm', 'xml',
  'sh', 'bash', 'sql',
  'txt', 'log', 'csv',
  'prisma', 'proto', 'graphql',
])

/**
 * Prefixed paths with extensions (/, ~/, ./, ../).
 * The prefix itself signals "this is a path", so directory segments are optional.
 * Matches: /file.ext, ~/file.ext, ./file.ext, /dir/file.ext, ~/dir/file.ext
 */
const PREFIXED_PATH_NO_SPACES = /^(\.\.?\/|~\/|\/)[^\s:*?"<>|]*\.[a-zA-Z0-9]{1,10}$/
const PREFIXED_PATH_SPACES = /^(\.\.?\/|~\/|\/)[^:*?"<>|]*\.[a-zA-Z0-9]{1,10}$/

/**
 * Unprefixed relative paths with extensions.
 * Requires at least one `/` to distinguish from bare words like `console.log`.
 * Matches: src/file.ext, lib/foo/bar.ts — NOT error.message, v1.2.3
 */
const RELATIVE_PATH_NO_SPACES = /^([^\s:*?"<>|]+\/)+[^\s:*?"<>|]+\.[a-zA-Z0-9]{1,10}$/
const RELATIVE_PATH_SPACES = /^([^:*?"<>|]+\/)+[^:*?"<>|]+\.[a-zA-Z0-9]{1,10}$/

/**
 * Absolute/tilde paths that may lack extensions.
 * Matches: /usr/local/bin/node, ~/bin/script
 * Requires / or ~/ prefix (stricter because no extension to confirm "file-ness").
 */
const ABS_PATH_NO_EXT = /^(\/|~\/)[^\s:*?"<>|]+$/

/**
 * Test if a string looks like a file path that should be clickable.
 *
 * @param text - The string to test
 * @param context - Detection context: 'inline-code' (permissive) or 'plain-text' (strict)
 */
export function isFilePath(text: string, context: DetectionContext = 'inline-code'): boolean {
  if (!text || text.length < 3) return false
  const trimmed = text.trim()

  // Reject obvious non-paths
  if (trimmed.includes('(') || trimmed.includes(')')) return false  // function calls
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) return false  // URLs
  if (trimmed.includes(' -')) return false  // commands with flags

  const prefixedRegex = context === 'inline-code' ? PREFIXED_PATH_SPACES : PREFIXED_PATH_NO_SPACES
  const relativeRegex = context === 'inline-code' ? RELATIVE_PATH_SPACES : RELATIVE_PATH_NO_SPACES

  // Strategy 1: Prefixed path with extension (/, ~/, ./, ../)
  // Strategy 2: Unprefixed relative path with extension (requires at least one /)
  if (prefixedRegex.test(trimmed) || relativeRegex.test(trimmed)) {
    if (context === 'plain-text') {
      // Extra strictness for plain text: extension must be known
      const ext = trimmed.split('.').pop()?.toLowerCase() ?? ''
      if (!KNOWN_PLAIN_TEXT_EXTENSIONS.has(ext)) return false
      // Require at least 2 path segments (a/b.ts OK, but very short segments suspect)
      const segments = trimmed.replace(/^\.\.?\//, '').split('/')
      if (segments.length < 2) return false
    }
    return true
  }

  // Strategy 3: Well-known extension-less file (bare name or with path prefix)
  const fileName = trimmed.split('/').pop() || ''
  if (WELL_KNOWN_FILES.has(fileName)) return true

  // Strategy 4 (inline-code only): Single filename with known code extension
  // Covers: package.json, tsconfig.json, vitest.config.ts
  if (context === 'inline-code') {
    const ext = trimmed.split('.').pop()?.toLowerCase() ?? ''
    if (ext && KNOWN_CODE_EXTENSIONS.has(ext) && !trimmed.includes(' ') && !trimmed.includes('/')) {
      // Must have at least one dot and look like a filename (not just "ts" or "json")
      if (trimmed.includes('.') && trimmed.length > ext.length + 1) return true
    }
  }

  // Strategy 5: Absolute path without extension (/usr/local/bin/node)
  if (ABS_PATH_NO_EXT.test(trimmed) && !trimmed.endsWith('/') && trimmed.split('/').length > 2) return true

  return false
}

/**
 * Test if a file path is relative (needs project context to resolve).
 */
export function isRelativePath(text: string): boolean {
  const trimmed = text.trim()
  return !trimmed.startsWith('/') && !trimmed.startsWith('~/')
}
