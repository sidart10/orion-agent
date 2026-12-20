/**
 * OrionVideo - Tauri-aware Canvas video component
 *
 * Resolves local file paths via Tauri's asset protocol.
 * Click-to-play/pause toggle for inline video playback.
 */

'use client'

import { useRef, useCallback, useState } from 'react'
import { resolveMediaSrc } from '@/lib/canvas/media-url'
import { cn } from '@/lib/utils'

export function OrionVideo({
  src,
  controls,
  className,
}: {
  src: string
  controls?: boolean
  className?: string
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [error, setError] = useState(false)

  const handleClick = useCallback(() => {
    const el = videoRef.current
    if (!el) return
    if (el.paused) {
      el.play()
    } else {
      el.pause()
    }
  }, [])

  const handleError = useCallback(() => setError(true), [])

  if (error) {
    return (
      <div className="flex items-center justify-center border border-dashed border-orion-border bg-orion-surface p-6 text-sm text-orion-fg-muted">
        Video unavailable
      </div>
    )
  }

  return (
    <video
      ref={videoRef}
      src={resolveMediaSrc(src)}
      controls={controls !== false}
      className={cn('w-full cursor-pointer', className)}
      style={{ maxHeight: 'var(--canvas-video-max-h)' }}
      onClick={handleClick}
      onError={handleError}
    />
  )
}
