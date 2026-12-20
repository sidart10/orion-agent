/**
 * GenericToolPreview Component
 * Phase 2: Preview Components for Permission UI
 * Epic A2: Progressive Permission UI
 *
 * Displays a preview for any tool using JSON data rendering.
 */

'use client'

import { memo, useState, useMemo } from 'react'
import { Wrench } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface GenericToolPreviewProps {
  /** The tool name */
  toolName: string
  /** The input data */
  input: unknown
  /** Whether the tool is dangerous */
  isDangerous?: boolean
}

interface JsonDataRendererProps {
  data: unknown
  isDangerous?: boolean
  truncated?: boolean
  maxKeys?: number
}

const MAX_KEYS = 8

/**
 * Counts total keys in an object (including nested)
 */
function countKeys(obj: unknown): number {
  if (obj === null || obj === undefined) return 0
  if (typeof obj !== 'object') return 0
  if (Array.isArray(obj)) {
    return obj.reduce((sum, item) => sum + countKeys(item), obj.length)
  }
  const keys = Object.keys(obj)
  return keys.reduce((sum, key) => sum + 1 + countKeys((obj as Record<string, unknown>)[key]), 0)
}

/**
 * Checks if an object has nested objects (depth > 1)
 */
function hasNestedObjects(obj: unknown, depth = 0): boolean {
  if (obj === null || obj === undefined) return false
  if (typeof obj !== 'object') return false
  if (Array.isArray(obj)) {
    return obj.some((item) => hasNestedObjects(item, depth))
  }
  if (depth > 0) return true // Found nesting
  const values = Object.values(obj)
  return values.some((val) => hasNestedObjects(val, depth + 1))
}

/**
 * Truncates an object to a maximum number of keys
 */
function truncateObject(obj: Record<string, unknown>, maxKeys: number): Record<string, unknown> {
  const keys = Object.keys(obj)
  if (keys.length <= maxKeys) return obj
  const truncated: Record<string, unknown> = {}
  for (let i = 0; i < maxKeys; i++) {
    truncated[keys[i]] = obj[keys[i]]
  }
  return truncated
}

/**
 * JsonDataRenderer - Renders JSON data in a readable format
 */
function JsonDataRenderer({
  data,
  isDangerous = false,
  truncated = false,
  maxKeys = MAX_KEYS,
}: JsonDataRendererProps) {
  const dataStr = useMemo(() => {
    if (data === null || data === undefined) return null
    if (typeof data === 'string') return data
    if (typeof data === 'number' || typeof data === 'boolean') return String(data)
    if (Array.isArray(data)) {
      return JSON.stringify(data, null, 2)
    }
    if (typeof data === 'object') {
      const obj = data as Record<string, unknown>
      const keyCount = countKeys(obj)
      const shouldTruncate = keyCount > maxKeys * 2 // Account for nesting
      const displayObj = shouldTruncate ? truncateObject(obj, maxKeys) : obj
      return JSON.stringify(displayObj, null, 2)
    }
    return String(data)
  }, [data, maxKeys])

  const keyCount = useMemo(() => countKeys(data), [data])
  const hasNesting = useMemo(() => hasNestedObjects(data), [data])
  // Consider truncated if: explicitly set, many keys, or has nested objects with enough keys
  const isTruncated = truncated || keyCount > MAX_KEYS || (hasNesting && keyCount > MAX_KEYS / 2)

  if (data === null || data === undefined) {
    return null
  }

  return (
    <pre
      data-testid="json-data-renderer"
      data-dangerous={isDangerous ? 'true' : 'false'}
      data-truncated={isTruncated ? 'true' : 'false'}
      className={cn(
        'font-mono text-[11px] leading-relaxed p-3 rounded-lg overflow-x-auto whitespace-pre-wrap max-h-[200px] overflow-y-auto',
        isDangerous ? 'bg-orion-error/5 border border-orion-error/10' : 'bg-orion-fg-muted/5 border border-orion-border/30'
      )}
    >
      {dataStr}
    </pre>
  )
}

/**
 * GenericToolPreview - Generic tool preview with JSON input display
 *
 * Features:
 * - Wrench icon with danger-based coloring
 * - "Use {toolName}" label
 * - JsonDataRenderer for input display
 * - Handles null/undefined gracefully
 * - Truncation with "Show more" button
 */
export const GenericToolPreview = memo(function GenericToolPreview({
  toolName,
  input,
  isDangerous = false,
}: GenericToolPreviewProps) {
  const [expanded, setExpanded] = useState(false)

  const hasInput = input !== null && input !== undefined
  const keyCount = useMemo(() => countKeys(input), [input])
  const hasNesting = useMemo(() => hasNestedObjects(input), [input])
  // Show truncation controls for large or nested objects
  const needsTruncation = keyCount > MAX_KEYS || (hasNesting && keyCount > MAX_KEYS / 2)

  return (
    <div data-testid="generic-tool-preview" className="flex flex-col gap-2">
      <div className="flex items-start gap-3">
        {/* Icon container */}
        <div
          data-testid="icon-container"
          className={cn(
            'flex items-center justify-center w-7 h-7 rounded-lg shrink-0',
            isDangerous ? 'bg-orion-error/10' : 'bg-orion-fg-muted/8'
          )}
        >
          <Wrench
            data-testid="wrench-icon"
            className={cn(
              'w-3.5 h-3.5',
              isDangerous ? 'text-orion-error' : 'text-orion-fg-muted'
            )}
          />
        </div>

        {/* Content */}
        <div className="flex-1 min-w-0">
          <span className="text-sm text-orion-fg">
            Use <span className="font-medium">{toolName}</span>
          </span>

          {/* Input display */}
          <div className="mt-2">
            {hasInput ? (
              <JsonDataRenderer
                data={input}
                isDangerous={isDangerous}
                truncated={needsTruncation && !expanded}
                maxKeys={expanded ? 1000 : MAX_KEYS}
              />
            ) : (
              <div
                data-testid="no-input-state"
                className="text-xs text-orion-fg-muted"
              >
                No input
              </div>
            )}
          </div>

          {/* Show more/less button */}
          {needsTruncation && (
            <button
              type="button"
              onClick={() => setExpanded(!expanded)}
              className="mt-1.5 text-[11px] text-orion-fg-muted hover:text-orion-fg transition-colors"
            >
              {expanded ? 'Show less' : 'Show more'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
})
