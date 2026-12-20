/**
 * @module file-router
 * @description Maps file extensions to appropriate canvas editor modes and
 * provides utility functions for extension parsing and syntax highlighting.
 * Acts as the central routing logic for determining how files should be displayed.
 *
 * Responsibilities:
 * - Map file extensions to CanvasMode (document, plaintext, code, spreadsheet, etc.)
 * - Determine if files are editable or read-only in canvas
 * - Convert extensions to Shiki language identifiers for syntax highlighting
 * - Provide fallback mode for unsupported file types
 *
 * Used by: CanvasPanel, useCanvasDropZone, file-io.ts, spreadsheet-io.ts, canvas/index.ts
 */

import type { CanvasMode } from '@/types/canvas'
import {
  AUDIO_EXTENSIONS,
  DIRECT_OPEN_EXTENSIONS,
  IMAGE_EXTENSIONS,
  VIDEO_EXTENSIONS,
} from './constants'

/** Map of file extension -> canvas mode */
const EXTENSION_MAP: Record<string, CanvasMode> = {
  // Rich text documents (Tiptap editor)
  md: 'document',

  // HTML pages (sandboxed iframe preview)
  html: 'htmlpreview',
  htm: 'htmlpreview',

  // Plain text (Tiptap in plain mode)
  txt: 'plaintext',
  log: 'plaintext',

  // Code files (Shiki syntax highlighting)
  js: 'code',
  jsx: 'code',
  ts: 'code',
  tsx: 'code',
  py: 'code',
  rs: 'code',
  go: 'code',
  json: 'code',
  toml: 'code',
  css: 'code',
  sh: 'code',
  bash: 'code',
  zsh: 'code',
  sql: 'code',
  c: 'code',
  cpp: 'code',
  h: 'code',
  java: 'code',
  rb: 'code',
  swift: 'code',
  xml: 'code',
  env: 'code',
  ini: 'code',
  cfg: 'code',
  dockerfile: 'code',

  // YAML files (routed to code mode, highlighted as yaml by Shiki)
  yaml: 'code',
  yml: 'code',

  // PDF files (read-only viewer)
  pdf: 'pdf',

  // CSV/TSV (text-based tabular data — rendered as table)
  csv: 'spreadsheet',
  tsv: 'spreadsheet',

  // XLSX (binary spreadsheet — parsed by ExcelJS, rendered as table)
  xlsx: 'spreadsheet',

  // Presentations (client-side PPTX parsing with slide navigation)
  pptx: 'presentation',
}

for (const ext of IMAGE_EXTENSIONS) {
  EXTENSION_MAP[ext] = 'image'
}

for (const ext of VIDEO_EXTENSIONS) {
  EXTENSION_MAP[ext] = 'video'
}

for (const ext of AUDIO_EXTENSIONS) {
  EXTENSION_MAP[ext] = 'audio'
}

// DIRECT_OPEN_EXTENSIONS moved to constants.ts; re-exported for backward compatibility
export { DIRECT_OPEN_EXTENSIONS }

/** Check if a file extension is editable in the canvas */
export function isCanvasEditable(extension: string): boolean {
  return extension.toLowerCase() in EXTENSION_MAP
}

/** Get the canvas mode for a file extension, or null if unsupported */
export function getCanvasMode(extension: string): CanvasMode | null {
  return EXTENSION_MAP[extension.toLowerCase()] ?? null
}

/**
 * Get the canvas mode for a file extension.
 * - Known extensions → their mapped mode
 * - Binary document formats → null (open in system app)
 * - Unknown text-like extensions → 'fallback' (show metadata in canvas)
 */
export function getCanvasModeOrFallback(extension: string): CanvasMode | null {
  const ext = extension.toLowerCase()
  if (ext in EXTENSION_MAP) return EXTENSION_MAP[ext]
  if (DIRECT_OPEN_EXTENSIONS.has(ext)) return null
  return 'fallback'
}

/** Map of file extension -> Shiki language ID (for extensions that differ from the language name) */
const SHIKI_LANG_MAP: Record<string, string> = {
  rs: 'rust',
  py: 'python',
  ts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  jsx: 'jsx',
  sh: 'bash',
  rb: 'ruby',
  yml: 'yaml',
  csv: 'csv',
  tsv: 'csv',
}

/** Map a file extension to a Shiki language ID. Returns the extension itself if no mapping exists. */
export function extensionToShikiLang(extension: string): string {
  const ext = extension.toLowerCase()
  return SHIKI_LANG_MAP[ext] ?? ext
}

/**
 * Map of well-known filenames (with no extension, or dotfiles) to canvas modes.
 * Checked before extension-based lookup in getCanvasModeForFile().
 */
const FILENAME_MODE_MAP: Record<string, CanvasMode> = {
  // Build / task runner files (no extension)
  'Dockerfile': 'code',
  'Makefile': 'code',
  'Vagrantfile': 'code',
  'Procfile': 'code',
  'Gemfile': 'code',
  'Rakefile': 'code',
  'Brewfile': 'code',
  'Justfile': 'code',
  'Taskfile': 'code',

  // Git dotfiles
  '.gitignore': 'code',
  '.gitattributes': 'code',
  '.gitmodules': 'code',

  // Ignore-pattern dotfiles
  '.dockerignore': 'code',
  '.eslintignore': 'code',
  '.prettierignore': 'code',

  // Config dotfiles
  '.editorconfig': 'code',
  '.npmrc': 'code',
  '.nvmrc': 'code',
  '.yarnrc': 'code',

  // Environment files
  '.env': 'code',
  '.env.local': 'code',
  '.env.production': 'code',
  '.env.development': 'code',

  // Non-code extension-less files
  'LICENSE': 'plaintext',
  'CHANGELOG': 'document',
  'README': 'document',
  'CONTRIBUTING': 'document',
}

/**
 * Resolve the canvas mode for a file by name.
 * 1. Try filename-based lookup (extension-less files and dotfiles)
 * 2. Fall back to extension-based lookup via getCanvasModeOrFallback()
 */
export function getCanvasModeForFile(fileName: string): CanvasMode | null {
  if (fileName in FILENAME_MODE_MAP) return FILENAME_MODE_MAP[fileName]
  const ext = getExtension(fileName)
  return getCanvasModeOrFallback(ext)
}

/** Extract lowercase extension (no dot) from a file name */
export function getExtension(fileName: string): string {
  const parts = fileName.split('.')
  return parts.length > 1 ? parts[parts.length - 1].toLowerCase() : ''
}
