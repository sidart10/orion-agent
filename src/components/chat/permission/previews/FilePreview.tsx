/**
 * FilePreview Component
 * Phase 2: Preview Components for Permission UI
 * Epic A2: Progressive Permission UI
 *
 * Displays a preview of file operations (Read, Write, Edit).
 */

'use client'

import { memo, useMemo } from 'react'
import { FileText } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface FilePreviewProps {
  /** The file operation type */
  toolName: 'Read' | 'Write' | 'Edit'
  /** The file path */
  filePath: string
  /** Input data for the operation */
  input: {
    content?: string
    old_string?: string
    new_string?: string
  }
  /** Whether the operation is on a sensitive file */
  isDangerous?: boolean
}

const MAX_PREVIEW_LENGTH = 200
const MAX_PATH_LENGTH = 50

/**
 * Truncates content with a "more chars" indicator
 */
function truncateContent(content: string, maxLength: number): { text: string; remaining: number } {
  if (content.length <= maxLength) {
    return { text: content, remaining: 0 }
  }
  return {
    text: content.slice(0, maxLength),
    remaining: content.length - maxLength,
  }
}

/**
 * Splits a file path into directory and filename
 */
function splitPath(filePath: string): { directory: string; filename: string } {
  const lastSlash = filePath.lastIndexOf('/')
  if (lastSlash === -1) {
    return { directory: '', filename: filePath }
  }
  return {
    directory: filePath.slice(0, lastSlash + 1),
    filename: filePath.slice(lastSlash + 1),
  }
}

/**
 * Truncates a long path from the left with ellipsis
 */
function truncatePath(path: string, maxLength: number): string {
  if (path.length <= maxLength) {
    return path
  }
  const { directory, filename } = splitPath(path)
  const availableForDir = maxLength - filename.length - 4 // 4 for ".../"`
  if (availableForDir <= 0) {
    return `.../${filename}`
  }
  // Take the last part of the directory
  const truncatedDir = directory.slice(-availableForDir)
  return `.../${truncatedDir}${filename}`
}

/**
 * Counts lines in content
 */
function countLines(content: string): number {
  return content.split('\n').length
}

/**
 * FilePreview - File operation preview
 *
 * Features:
 * - File icon with danger-based coloring
 * - Operation type label (Read/Write/Edit)
 * - Path with highlighted filename
 * - Edit diff preview (old -> new)
 * - Write content preview with truncation
 * - Sensitive file warning
 */
export const FilePreview = memo(function FilePreview({
  toolName,
  filePath,
  input,
  isDangerous = false,
}: FilePreviewProps) {
  const { directory, filename } = useMemo(() => splitPath(filePath), [filePath])
  const truncatedPath = useMemo(
    () => truncatePath(filePath, MAX_PATH_LENGTH),
    [filePath]
  )
  const needsTruncation = filePath.length > MAX_PATH_LENGTH

  const operationLabel = useMemo(() => {
    switch (toolName) {
      case 'Read':
        return 'Read file'
      case 'Write':
        return 'Write file'
      case 'Edit':
        return 'Edit file'
      default:
        return 'File operation'
    }
  }, [toolName])

  // For Edit operations
  const oldStringTruncated = useMemo(() => {
    if (!input.old_string) return null
    return truncateContent(input.old_string, MAX_PREVIEW_LENGTH)
  }, [input.old_string])

  const newStringTruncated = useMemo(() => {
    if (!input.new_string) return null
    return truncateContent(input.new_string, MAX_PREVIEW_LENGTH)
  }, [input.new_string])

  // For Write operations
  const contentTruncated = useMemo(() => {
    if (!input.content) return null
    return truncateContent(input.content, MAX_PREVIEW_LENGTH)
  }, [input.content])

  const lineCount = useMemo(() => {
    if (!input.content) return 0
    return countLines(input.content)
  }, [input.content])

  const showMoreChars =
    (oldStringTruncated?.remaining ?? 0) > 0 ||
    (newStringTruncated?.remaining ?? 0) > 0 ||
    (contentTruncated?.remaining ?? 0) > 0

  return (
    <div data-testid="file-preview" className="flex flex-col gap-2">
      <div className="flex items-start gap-3">
        {/* Icon container */}
        <div
          data-testid="icon-container"
          className={cn(
            'flex items-center justify-center w-8 h-8 rounded shrink-0',
            isDangerous ? 'bg-orion-error/10' : 'bg-orion-fg-muted/10'
          )}
        >
          <FileText
            data-testid="file-icon"
            className={cn(
              'w-4 h-4',
              isDangerous ? 'text-orion-error' : 'text-orion-fg-muted'
            )}
          />
        </div>

        {/* Content */}
        <div className="flex-1 min-w-0">
          <span className="text-sm text-orion-fg-muted">{operationLabel}</span>

          {/* File path display */}
          <div data-testid="file-path-display" className="mt-1 text-sm">
            {needsTruncation ? (
              <>
                <span className="text-orion-fg-muted">...</span>
                <span
                  data-testid="file-directory"
                  className="text-orion-fg-muted"
                >
                  {truncatedPath.slice(3, truncatedPath.lastIndexOf('/') + 1)}
                </span>
                <span data-testid="file-name" className="font-semibold text-orion-fg">
                  {filename}
                </span>
              </>
            ) : (
              <>
                <span
                  data-testid="file-directory"
                  className="text-orion-fg-muted"
                >
                  {directory}
                </span>
                <span data-testid="file-name" className="font-semibold text-orion-fg">
                  {filename}
                </span>
              </>
            )}
          </div>

          {/* Edit diff preview */}
          {toolName === 'Edit' && input.old_string && input.new_string && (
            <div
              data-testid="edit-diff-preview"
              className="mt-2 px-3 py-2 bg-orion-fg-muted/5 rounded font-mono text-xs space-y-1"
            >
              <div
                data-testid="edit-old-string"
                className="line-through text-orion-error"
              >
                {oldStringTruncated?.text}
              </div>
              <div
                data-testid="edit-new-string"
                className="text-orion-success"
              >
                {newStringTruncated?.text}
              </div>
            </div>
          )}

          {/* Write content preview */}
          {toolName === 'Write' && input.content && (
            <div className="mt-2">
              <div
                data-testid="write-content-preview"
                className="px-3 py-2 bg-orion-fg-muted/5 rounded font-mono text-xs"
              >
                {contentTruncated?.text}
              </div>
              {lineCount > 10 && (
                <div className="mt-1 text-xs text-orion-fg-muted">
                  ~{lineCount} lines
                </div>
              )}
            </div>
          )}

          {/* Truncation indicator */}
          {showMoreChars && (
            <div className="mt-1 text-xs text-orion-fg-muted">
              {(oldStringTruncated?.remaining ?? 0) +
                (newStringTruncated?.remaining ?? 0) +
                (contentTruncated?.remaining ?? 0)}{' '}
              more chars
            </div>
          )}
        </div>
      </div>

      {/* Sensitive file warning */}
      {isDangerous && (
        <div
          data-testid="sensitive-file-warning"
          className="ml-11 text-xs text-orion-error"
        >
          Warning: This is a sensitive file
        </div>
      )}
    </div>
  )
})
