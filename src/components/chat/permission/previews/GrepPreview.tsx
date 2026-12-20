/**
 * GrepPreview Component
 * Phase 2: Preview Components for Permission UI
 * Epic A2: Progressive Permission UI
 *
 * Displays a preview of a Grep search operation.
 */

'use client'

import { memo } from 'react'
import { Search } from 'lucide-react'

export interface GrepPreviewProps {
  /** The search pattern */
  pattern: string
  /** The path to search in */
  path?: string
  /** File type filter */
  fileType?: string
  /** Whether the search is case-sensitive */
  caseSensitive?: boolean
}

/**
 * GrepPreview - Search pattern preview
 *
 * Features:
 * - Search icon (always muted - safe operation)
 * - Pattern in monospace with code background
 * - Path context
 * - File type filter indicator
 * - Case sensitivity indicator
 */
export const GrepPreview = memo(function GrepPreview({
  pattern,
  path,
  fileType,
  caseSensitive,
}: GrepPreviewProps) {
  return (
    <div data-testid="grep-preview" className="flex items-start gap-3">
      {/* Icon container */}
      <div
        data-testid="icon-container"
        className="flex items-center justify-center w-8 h-8 rounded shrink-0 bg-orion-fg-muted/10"
      >
        <Search
          data-testid="search-icon"
          className="w-4 h-4 text-orion-fg-muted"
        />
      </div>

      {/* Content */}
      <div className="flex-1 min-w-0">
        <span className="text-sm text-orion-fg-muted">Search for</span>

        {/* Pattern display */}
        <div className="mt-1">
          <code
            data-testid="grep-pattern"
            className="px-2 py-1 font-mono text-sm bg-orion-fg-muted/10 rounded"
          >
            {pattern}
          </code>
        </div>

        {/* Context line */}
        <div className="mt-1 text-xs text-orion-fg-muted flex flex-wrap gap-x-2">
          <span>
            {path ? `in ${path}` : 'in current directory'}
          </span>
          {fileType && <span>in .{fileType} files</span>}
          {caseSensitive && <span>(case-sensitive)</span>}
        </div>
      </div>
    </div>
  )
})
