/**
 * Custom <code> renderer for react-markdown that makes file paths
 * clickable. When a backtick code span contains a detected file path,
 * renders it as a clickable element that opens the file in the canvas panel.
 *
 * Used by: AgentMessage (via ReactMarkdown components prop)
 */

'use client'

import { type ComponentPropsWithoutRef, useCallback } from 'react'
import { isFilePath } from '@/lib/chat/file-path-detection'
import { resolveFilePath } from '@/lib/chat/resolve-file-path'
import { useCanvasStore } from '@/stores/canvasStore'
import { getCanvasModeForFile } from '@/lib/canvas'
import { logger } from '@/lib/logger'

interface ClickableCodeProps extends ComponentPropsWithoutRef<'code'> {
  projectDir?: string | null
}

export function ClickableCode({ children, className, projectDir, ...props }: ClickableCodeProps) {
  const openFile = useCanvasStore((s) => s.openFile)

  // Fenced code blocks have className="language-xxx" -- pass through unchanged
  const isInline = !className

  // Extract text content from children
  const text =
    typeof children === 'string'
      ? children
      : Array.isArray(children) &&
          children.length === 1 &&
          typeof children[0] === 'string'
        ? children[0]
        : null

  const isClickable = isInline && text !== null && isFilePath(text, 'inline-code')

  const handleClick = useCallback(() => {
    if (!text) return
    const path = resolveFilePath(text.trim(), projectDir ?? null)

    const fileName = path.split('/').pop() ?? ''
    const mode = getCanvasModeForFile(fileName)

    if (mode) {
      openFile(path, mode)
    } else {
      logger.debug(`[ClickableCode] Skipping binary format: ${path}`)
    }
  }, [text, openFile, projectDir])

  if (isClickable) {
    return (
      <code
        {...props}
        className="cursor-pointer underline decoration-orion-gold/40 decoration-1 underline-offset-2 hover:decoration-orion-gold hover:text-orion-gold transition-colors"
        onClick={handleClick}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter') handleClick()
        }}
        title={`Open ${text} in canvas`}
      >
        {children}
      </code>
    )
  }

  // Non-clickable code span -- render with default styling
  return (
    <code {...props} className={className}>
      {children}
    </code>
  )
}
