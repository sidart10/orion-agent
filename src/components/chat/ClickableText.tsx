/**
 * Custom <p> renderer for react-markdown that detects file paths in plain text
 * and makes them clickable. When paragraph text contains a detected file path,
 * it wraps each path in a clickable <span> element that opens the file in the
 * canvas panel.
 *
 * Used by: AgentMessage (via ReactMarkdown components prop)
 */

'use client'

import React, { type ComponentPropsWithoutRef, useMemo, useCallback } from 'react'
import { isFilePath } from '@/lib/chat/file-path-detection'
import { resolveFilePath } from '@/lib/chat/resolve-file-path'
import { useCanvasStore } from '@/stores/canvasStore'
import { getCanvasModeForFile } from '@/lib/canvas'
import type { CanvasMode } from '@/stores/canvasStore'
import { logger } from '@/lib/logger'

interface ClickableTextProps extends ComponentPropsWithoutRef<'p'> {
  projectDir?: string | null
}

interface ClickablePathSpanProps {
  rawPath: string
  projectDir: string | null
  openFile: (path: string, mode: CanvasMode) => void
}

function ClickablePathSpan({ rawPath, projectDir, openFile }: ClickablePathSpanProps) {
  const handleClick = useCallback(() => {
    const resolved = resolveFilePath(rawPath, projectDir)
    const fileName = resolved.split('/').pop() ?? ''
    const mode = getCanvasModeForFile(fileName)

    if (mode) {
      openFile(resolved, mode)
    } else {
      logger.debug(`[ClickableText] Skipping binary format: ${resolved}`)
    }
  }, [rawPath, projectDir, openFile])

  return (
    <span
      className="cursor-pointer underline decoration-orion-gold/40 decoration-1 underline-offset-2 hover:decoration-orion-gold hover:text-orion-gold transition-colors text-[0.9em]"
      onClick={handleClick}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter') handleClick()
      }}
      title={`Open ${rawPath} in canvas`}
    >
      {rawPath}
    </span>
  )
}

/**
 * Process a single text string, splitting it into segments of plain text
 * and clickable file path spans.
 */
function processTextContent(
  text: string,
  projectDir: string | null,
  openFile: (path: string, mode: CanvasMode) => void,
): React.ReactNode[] {
  const segments: React.ReactNode[] = []
  let lastIndex = 0
  let matchIndex = 0

  // New regex instance per call — avoids shared /g state race condition
  // with React Strict Mode double-invoke and concurrent rendering.
  const regex =
    /(?:^|\s)((?:\.\.?\/|~\/|\/)?(?:[^\s:*?"<>|()]+\/)+[^\s:*?"<>|(),]+\.[a-zA-Z0-9]{1,10})(?=[\s.,;:!?)}\]]|$)/g

  let match: RegExpExecArray | null
  while ((match = regex.exec(text)) !== null) {
    const candidate = match[1]

    // Reject if the candidate is preceded by http:// or https://
    // Check the text before the match to see if it contains a URL scheme
    const beforeMatch = text.slice(0, match.index + match[0].indexOf(candidate))
    if (/https?:\/\/[^\s]*$/.test(beforeMatch)) {
      continue
    }

    if (!isFilePath(candidate, 'plain-text')) {
      continue
    }

    // Calculate where the candidate actually starts in the full string
    const candidateStart = match.index + match[0].indexOf(candidate)

    // Add any text before this match
    if (candidateStart > lastIndex) {
      segments.push(text.slice(lastIndex, candidateStart))
    }

    // Add the clickable path span
    segments.push(
      <ClickablePathSpan
        key={`path-${matchIndex}`}
        rawPath={candidate}
        projectDir={projectDir}
        openFile={openFile}
      />
    )

    lastIndex = candidateStart + candidate.length
    matchIndex++
  }

  // Add any remaining text after the last match
  if (lastIndex < text.length) {
    segments.push(text.slice(lastIndex))
  }

  // Guard: if regex matched but all candidates failed validation,
  // segments may be empty — return original text to avoid silent loss.
  if (segments.length === 0) {
    return [text]
  }

  return segments
}

export function ClickableText({ children, projectDir, ...props }: ClickableTextProps) {
  const openFile = useCanvasStore((s) => s.openFile)

  const processedChildren = useMemo(() => {
    const childArray = React.Children.toArray(children)

    const processed = childArray.map((child) => {
      // Only process string children; pass React elements through unchanged
      if (typeof child === 'string') {
        const segments = processTextContent(child, projectDir ?? null, openFile)
        // If no paths found, return the original string
        if (segments.length === 1 && typeof segments[0] === 'string') {
          return child
        }
        return segments
      }
      return child
    })

    // Check if anything was actually changed
    const hasChanges = processed.some((item, i) => item !== childArray[i])
    return hasChanges ? processed : childArray
  }, [children, projectDir, openFile])

  return <p {...props}>{processedChildren}</p>
}
