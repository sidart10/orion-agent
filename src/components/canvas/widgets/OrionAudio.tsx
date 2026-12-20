/**
 * OrionAudio - Tauri-aware Canvas audio player
 *
 * Resolves local file paths via Tauri's asset protocol.
 * Styled audio player with waveform-inspired visual, track title, and playback controls.
 */

'use client'

import { useRef, useCallback, useState, useEffect } from 'react'
import { resolveMediaSrc } from '@/lib/canvas/media-url'
import { cn } from '@/lib/utils'

export function OrionAudio({
  src,
  controls,
  title,
  className,
}: {
  src: string
  controls?: boolean
  title?: string
  className?: string
}) {
  const audioRef = useRef<HTMLAudioElement>(null)
  const [error, setError] = useState(false)
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)

  const displayTitle = title ?? src.split('/').pop() ?? 'Audio'

  const handleError = useCallback(() => setError(true), [])

  const togglePlayPause = useCallback(() => {
    const el = audioRef.current
    if (!el) return
    if (el.paused) {
      el.play()
    } else {
      el.pause()
    }
  }, [])

  const handleTimeUpdate = useCallback(() => {
    const el = audioRef.current
    if (el) setCurrentTime(el.currentTime)
  }, [])

  const handleLoadedMetadata = useCallback(() => {
    const el = audioRef.current
    if (el) setDuration(el.duration)
  }, [])

  const handlePlay = useCallback(() => setIsPlaying(true), [])
  const handlePause = useCallback(() => setIsPlaying(false), [])
  const handleEnded = useCallback(() => {
    setIsPlaying(false)
    setCurrentTime(0)
  }, [])

  const handleSeek = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const el = audioRef.current
    if (!el || !duration) return
    const rect = e.currentTarget.getBoundingClientRect()
    const fraction = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    el.currentTime = fraction * duration
  }, [duration])

  // Clean up on unmount
  useEffect(() => {
    return () => {
      const el = audioRef.current
      if (el) {
        el.pause()
      }
    }
  }, [])

  if (error) {
    return (
      <div className="flex items-center justify-center border border-dashed border-orion-border bg-orion-surface p-6 text-sm text-orion-fg-muted">
        Audio unavailable
      </div>
    )
  }

  const progress = duration > 0 ? (currentTime / duration) * 100 : 0

  return (
    <div className={cn('flex flex-col gap-3 border border-orion-border bg-orion-surface p-5', className)}>
      {/* Hidden native audio element */}
      <audio
        ref={audioRef}
        src={resolveMediaSrc(src)}
        controls={false}
        onTimeUpdate={handleTimeUpdate}
        onLoadedMetadata={handleLoadedMetadata}
        onPlay={handlePlay}
        onPause={handlePause}
        onEnded={handleEnded}
        onError={handleError}
      />

      {/* Track title */}
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center bg-orion-gold/20">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="text-orion-gold">
            <path
              d="M13 2v9a3 3 0 1 1-2-2.83V4L6 5.5v7a3 3 0 1 1-2-2.83V3l9-1z"
              fill="currentColor"
            />
          </svg>
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-orion-fg">{displayTitle}</p>
          <p className="text-xs text-orion-fg-muted">
            {formatTime(currentTime)} / {formatTime(duration)}
          </p>
        </div>
      </div>

      {/* Progress bar (clickable to seek) */}
      <div
        className="group relative h-2 cursor-pointer bg-orion-bg-tertiary"
        onClick={handleSeek}
      >
        <div
          className="absolute inset-y-0 left-0 bg-orion-gold transition-[width] duration-100"
          style={{ width: `${progress}%` }}
        />
        {/* Seek indicator on hover */}
        <div
          className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 bg-orion-gold opacity-0 transition-opacity group-hover:opacity-100"
          style={{ left: `${progress}%` }}
        />
      </div>

      {/* Playback controls */}
      {controls !== false && (
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={togglePlayPause}
            className="flex h-9 w-9 items-center justify-center bg-orion-gold text-[#1A1A1A] transition-colors hover:bg-orion-gold/80"
            aria-label={isPlaying ? 'Pause' : 'Play'}
          >
            {isPlaying ? (
              <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor">
                <rect x="2" y="1" width="4" height="12" />
                <rect x="8" y="1" width="4" height="12" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor">
                <path d="M3 1v12l10-6z" />
              </svg>
            )}
          </button>

          {/* Waveform decoration (static visual) */}
          <div className="flex flex-1 items-center gap-px">
            {Array.from({ length: 40 }, (_, i) => {
              const barProgress = (i / 40) * 100
              const isPast = barProgress < progress
              // Pseudo-random heights for waveform look (deterministic from index)
              const height = 4 + ((i * 7 + 3) % 16)
              return (
                <div
                  key={i}
                  className={`flex-1 transition-colors duration-150 ${
                    isPast ? 'bg-orion-gold' : 'bg-orion-bg-tertiary'
                  }`}
                  style={{ height: `${height}px` }}
                />
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

function formatTime(seconds: number): string {
  if (!seconds || !isFinite(seconds)) return '0:00'
  const mins = Math.floor(seconds / 60)
  const secs = Math.floor(seconds % 60)
  return `${mins}:${secs.toString().padStart(2, '0')}`
}
