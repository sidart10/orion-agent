/**
 * @module file-io
 * @description Low-level file system operations for reading and writing canvas files
 * through Tauri's filesystem plugin. Enforces file size limits and format detection.
 * The file on disk is always the source of truth.
 *
 * Responsibilities:
 * - Read text-based files with 5MB size limit enforcement
 * - Map file extensions to editor formats (text, markdown, html)
 * - Write file content to disk via Tauri plugin-fs
 * - Provide FileReadResult with content and detected format
 *
 * Used by: canvas/index.ts (re-exported for canvasStore and MCP tools)
 */

import { readTextFile, writeTextFile, stat } from '@tauri-apps/plugin-fs'
import { getExtension } from './file-router'
import type { EditorFormat } from '@/components/canvas/editors/TiptapEditor'

/**
 * Convert asset:// protocol URLs back to raw filesystem paths.
 * Generated HTML artifacts can contain asset:// URLs
 * (copied from rendered <img> tags) instead of raw paths.
 * Tauri IPC commands like read_file_base64 expect filesystem paths.
 */
export function stripAssetUrl(path: string): string {
  if (!path.startsWith('asset://')) return path
  try {
    const url = new URL(path)
    const decoded = decodeURIComponent(url.pathname)
    // URL spec prepends '/' to pathname. When the original path was percent-encoded
    // (e.g. %2FUsers%2F...), decoding produces '//Users/...' — strip the extra leading slash.
    if (decoded.startsWith('//')) return decoded.slice(1)
    return decoded
  } catch {
    return path
  }
}

/** Check if a path is an in-memory buffer (no backing file on disk) */
function isBufferPath(filePath: string): boolean {
  return filePath.startsWith('buffer://')
}

export interface FileReadResult {
  content: string
  format: EditorFormat
}

/** Map extension to editor format */
function extensionToFormat(extension: string): EditorFormat {
  switch (extension) {
    case 'md':
      return 'markdown'
    case 'html':
    case 'htm':
      return 'html'
    default:
      return 'text'
  }
}

const MAX_FILE_SIZE = 5 * 1024 * 1024 // 5MB

/** Read a file and determine its format from extension */
export async function readCanvasFile(absolutePath: string): Promise<FileReadResult> {
  if (isBufferPath(absolutePath)) {
    return { content: '', format: 'text' }
  }
  const metadata = await stat(absolutePath)
  if (metadata.size > MAX_FILE_SIZE) {
    throw new Error(
      `File too large (${(metadata.size / (1024 * 1024)).toFixed(1)} MB). Maximum size: 5 MB`
    )
  }
  const content = await readTextFile(absolutePath)
  const fileName = absolutePath.split('/').pop() ?? ''
  const extension = getExtension(fileName)
  const format = extensionToFormat(extension)

  return { content, format }
}

/** Write content back to file */
export async function writeCanvasFile(absolutePath: string, content: string): Promise<void> {
  if (isBufferPath(absolutePath)) return
  await writeTextFile(absolutePath, content)
}
