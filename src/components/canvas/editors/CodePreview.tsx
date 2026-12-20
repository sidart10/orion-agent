/**
 * CodePreview - Read-only code viewer with syntax highlighting
 * Story 3.1: Code Preview with Syntax Highlighting
 *
 * Uses Shiki for syntax highlighting. Shows line numbers and
 * supports horizontal scrolling for long lines.
 */

'use client'

import { useState, useEffect, useRef } from 'react'
import { useNativeTextSelection } from '@/hooks/useNativeTextSelection'
import { getShikiHighlighter, SHIKI_THEME, SHIKI_COLOR_REPLACEMENTS } from '@/components/canvas/editors/ShikiCodeBlock'
import { logger } from '@/lib/logger'

interface CodePreviewProps {
  content: string
  language: string
}

export default function CodePreview({ content, language }: CodePreviewProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [html, setHtml] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useNativeTextSelection({ containerRef, sourceMode: 'code' })

  useEffect(() => {
    let cancelled = false

    async function highlight() {
      try {
        const highlighter = await getShikiHighlighter()
        if (cancelled) return

        const loadedLangs = highlighter.getLoadedLanguages()
        const lang = loadedLangs.includes(language) ? language : 'text'

        const result = highlighter.codeToHtml(content, {
          lang,
          theme: SHIKI_THEME,
          colorReplacements: SHIKI_COLOR_REPLACEMENTS,
        })
        if (!cancelled) {
          setHtml(result)
          setLoading(false)
        }
      } catch (err) {
        logger.error('CodePreview: Shiki highlighting failed', err)
        if (!cancelled) {
          setHtml(null)
          setLoading(false)
        }
      }
    }

    highlight()
    return () => {
      cancelled = true
    }
  }, [content, language])

  if (loading) {
    return (
      <div data-testid="code-preview" className="h-full overflow-auto p-4">
        <span>Loading...</span>
      </div>
    )
  }

  const lines = content.split('\n')

  return (
    <div ref={containerRef} data-testid="code-preview" className="h-full overflow-auto text-xs">
      <div className="flex">
        <div className="select-none pr-4 text-right text-orion-fg-muted text-xs leading-5">
          {lines.map((_, i) => (
            <div key={i}>{i + 1}</div>
          ))}
        </div>
        <div className="flex-1 min-w-0">
          {html ? (
            <pre dangerouslySetInnerHTML={{ __html: html }} />
          ) : (
            <pre><code>{content}</code></pre>
          )}
        </div>
      </div>
    </div>
  )
}
