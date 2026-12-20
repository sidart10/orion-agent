/**
 * ShikiCodeBlock - Syntax-highlighted code block using singleton Shiki highlighter
 * Phase 4a: Shared component for both widget registry CodeBlock and CodePreview
 *
 * Uses getSingletonHighlighter from shiki for a shared highlighter instance
 * that avoids per-render WASM loads. Falls back to plain <pre><code> on error.
 */

'use client'

import { useState, useEffect } from 'react'
import { getSingletonHighlighter } from 'shiki'
import { logger } from '@/lib/logger'

const SUPPORTED_LANGS = [
  'typescript', 'javascript', 'python', 'rust', 'bash',
  'json', 'yaml', 'go', 'css', 'html', 'sql', 'toml',
  'tsx', 'jsx', 'ruby', 'swift', 'java', 'c', 'cpp', 'xml',
] as const

/**
 * Tokyo Night — vivid syntax colors (blues/purples/greens/oranges), with the
 * theme's navy editor chrome remapped to Orion near-black via
 * SHIKI_COLOR_REPLACEMENTS so code blocks sit flush on the app's dark surfaces
 * instead of floating as a washed-gray panel (Sid, 2026-06-09: "black and
 * colorful"). Shared by ALL code rendering (chat, canvas, studio) — change it
 * here and in no other place.
 */
const THEME = 'tokyo-night'
export const SHIKI_THEME = THEME

/** Theme-chrome → Orion remap, applied at highlight time (beats inline styles). */
export const SHIKI_COLOR_REPLACEMENTS: Record<string, string> = {
  '#1a1b26': '#0b0b0d', // editor background → near-black
}

/**
 * Get or create the singleton Shiki highlighter.
 * Subsequent calls return the same instance (shiki handles this internally).
 */
export function getShikiHighlighter() {
  return getSingletonHighlighter({
    themes: [THEME],
    langs: [...SUPPORTED_LANGS],
  })
}

interface ShikiCodeBlockProps {
  code: string
  language?: string
  className?: string
}

export default function ShikiCodeBlock({ code, language, className }: ShikiCodeBlockProps) {
  const [html, setHtml] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false

    async function highlight() {
      try {
        const highlighter = await getShikiHighlighter()
        if (cancelled) return

        const loadedLangs = highlighter.getLoadedLanguages()
        const lang = language && loadedLangs.includes(language) ? language : 'text'

        const result = highlighter.codeToHtml(code, {
          lang,
          theme: THEME,
          colorReplacements: SHIKI_COLOR_REPLACEMENTS,
          // Give the <pre> real padding + horizontal scroll. Inline on the
          // element (not the wrapper) because the block background lives on
          // the <pre> itself.
          transformers: [
            {
              pre(node) {
                const prev =
                  typeof node.properties.style === 'string'
                    ? node.properties.style
                    : ''
                node.properties.style = `${prev};padding:14px 16px;overflow-x:auto`
              },
            },
          ],
        })

        if (!cancelled) {
          setHtml(result)
        }
      } catch (err) {
        logger.error('ShikiCodeBlock: highlighting failed', err)
        if (!cancelled) {
          setHtml(null)
        }
      }
    }

    highlight()
    return () => {
      cancelled = true
    }
  }, [code, language])

  // Readable code density. A bare Shiki <pre> otherwise inherits the root
  // 16px (Sid 2026-06-09: "too big, hard to decipher"). font-size/line-height
  // INHERIT into the pre, so direct rules (e.g. `.prose pre` in chat) still
  // win where a consumer sizes code itself.
  const sizing: React.CSSProperties = { fontSize: 12, lineHeight: 1.65 }

  // Fallback: plain <pre><code> when loading or on error
  if (!html) {
    return (
      <div className={className} style={sizing}>
        <pre className="overflow-x-auto" style={{ padding: '14px 16px' }}>
          <code className={language ? `language-${language}` : undefined}>
            {code}
          </code>
        </pre>
      </div>
    )
  }

  return (
    <div
      className={className}
      style={sizing}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}
