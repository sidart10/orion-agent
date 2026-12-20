/**
 * WebPreview Component
 * Phase 2: Preview Components for Permission UI
 * Epic A2: Progressive Permission UI
 *
 * Displays a preview of web operations (WebFetch, WebSearch).
 */

'use client'

import { memo, useMemo } from 'react'
import { Globe, Search } from 'lucide-react'

export interface WebPreviewProps {
  /** The web operation type */
  toolName: 'WebFetch' | 'WebSearch'
  /** URL to fetch (for WebFetch) */
  url?: string
  /** Search query (for WebSearch) */
  query?: string
}

/**
 * Extracts domain from a URL
 */
function extractDomain(url: string): string {
  try {
    const urlObj = new URL(url)
    return urlObj.hostname
  } catch {
    // If URL parsing fails, try to extract domain manually
    const match = url.match(/^(?:https?:\/\/)?([^/]+)/i)
    return match?.[1] || url
  }
}

/**
 * Extracts the path portion of a URL
 */
function extractPath(url: string): string {
  try {
    const urlObj = new URL(url)
    return urlObj.pathname + urlObj.search
  } catch {
    const match = url.match(/^(?:https?:\/\/)?[^/]+(.*)/i)
    return match?.[1] || ''
  }
}

/**
 * WebPreview - Web operation preview
 *
 * Features:
 * - Globe icon for WebFetch, Search icon for WebSearch
 * - URL as clickable link with target="_blank"
 * - Domain highlighting
 * - URL truncation for long URLs
 * - Muted styling (safe operation)
 */
export const WebPreview = memo(function WebPreview({
  toolName,
  url,
  query,
}: WebPreviewProps) {
  const isSearch = toolName === 'WebSearch'
  const Icon = isSearch ? Search : Globe

  const domain = useMemo(() => {
    if (!url) return ''
    return extractDomain(url)
  }, [url])

  const path = useMemo(() => {
    if (!url) return ''
    return extractPath(url)
  }, [url])

  const label = isSearch ? 'Search web for' : 'Fetch content from'

  return (
    <div data-testid="web-preview" className="flex items-start gap-3">
      {/* Icon container */}
      <div
        data-testid="icon-container"
        className="flex items-center justify-center w-8 h-8 rounded shrink-0 bg-orion-fg-muted/10"
      >
        <Icon
          data-testid={isSearch ? 'search-icon' : 'globe-icon'}
          className="w-4 h-4 text-orion-fg-muted"
        />
      </div>

      {/* Content */}
      <div className="flex-1 min-w-0">
        <span className="text-sm text-orion-fg-muted">{label}</span>

        {/* URL/Query display */}
        <div className="mt-1">
          {isSearch && query ? (
            <span className="text-sm text-orion-fg">{query}</span>
          ) : url ? (
            <div data-testid="web-url-display" className="truncate">
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm text-orion-fg hover:underline"
              >
                <span data-testid="url-domain" className="font-medium">
                  {domain}
                </span>
                <span className="text-orion-fg-muted">{path}</span>
              </a>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
})
