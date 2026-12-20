/**
 * OrionImage - Tauri-aware Canvas image component
 *
 * Resolves local file paths via Tauri's asset protocol, falls back to base64,
 * and integrates with the lightbox preview system.
 *
 * Hover toolbar: appears on mouse hover with Send to Chat, Edit with AI,
 * Annotate, and Expand (lightbox) actions.
 */

'use client'

import React, {
  useState,
  useCallback,
  useRef,
  useEffect,
  type CSSProperties,
  type RefObject,
} from 'react'
import { invoke } from '@tauri-apps/api/core'
import { isRemoteOrData, resolveMediaSrc, stripToFilePath } from '@/lib/canvas/media-url'
import { useImagePreview } from './ImagePreviewContext'
import { ImageActionBar } from './ImageActionBar'
import { ImageWidgetAnnotationLayer } from '@/components/canvas/annotation/ImageWidgetAnnotationLayer'
import { useCanvasStore } from '@/stores/canvasStore'
import { cn } from '@/lib/utils'

async function loadFileAsDataUrl(path: string): Promise<string | null> {
  try {
    return await invoke<string>('read_file_base64', { path: stripToFilePath(path) })
  } catch {
    return null
  }
}

export function useResolvedImage(src: string) {
  const [state, setState] = useState<{
    url: string
    loading: boolean
    error: boolean
    triedFallback: boolean
  }>(() => ({
    url: resolveMediaSrc(src),
    loading: false,
    error: false,
    triedFallback: false,
  }))

  // Cancel token for in-flight fallback loads — prevents stale data from
  // an earlier src overwriting the current image after a rapid switch.
  const fallbackAbortRef = useRef<{ cancelled: boolean } | null>(null)

  // Reset state when src changes. The useState initializer only runs on mount;
  // this effect handles subsequent src changes (component re-renders, not
  // re-mounts, when switching images via file tree).
  useEffect(() => {
    if (fallbackAbortRef.current) fallbackAbortRef.current.cancelled = true
    setState({
      url: resolveMediaSrc(src),
      loading: false,
      error: false,
      triedFallback: false,
    })
  }, [src])

  const onImgError = useCallback(() => {
    setState((prev) => {
      if (prev.triedFallback || isRemoteOrData(src)) {
        return { ...prev, error: true }
      }
      const token = { cancelled: false }
      fallbackAbortRef.current = token
      loadFileAsDataUrl(src).then((dataUrl) => {
        if (token.cancelled) return
        if (dataUrl) {
          setState({ url: dataUrl, loading: false, error: false, triedFallback: true })
        } else {
          setState((p) => ({ ...p, loading: false, error: true, triedFallback: true }))
        }
      })
      return { ...prev, loading: true, triedFallback: true }
    })
  }, [src])

  return state.error
    ? { url: '', loading: false, error: true, onImgError }
    : { url: state.url, loading: state.loading, error: false, onImgError }
}

export interface OrionImageProps {
  src: string
  alt?: string
  className?: string
  imageClassName?: string
  imageStyle?: CSSProperties
  imageRef?: RefObject<HTMLImageElement | null>
  showActionBar?: boolean
  /** @deprecated T4 visual annotation replaces marquee image selection. */
  selectionMode?: boolean
  /** @deprecated T4 visual annotation replaces marquee image selection. */
  onRegionSelect?: () => void
}

export function OrionImage({
  src,
  alt,
  className,
  imageClassName,
  imageStyle,
  imageRef: externalImageRef,
  showActionBar = true,
}: OrionImageProps) {
  const { url, loading, error, onImgError } = useResolvedImage(src)
  const [loaded, setLoaded] = useState(false)
  const { showImage } = useImagePreview()
  const internalImgRef = useRef<HTMLImageElement>(null)
  const imgRef = externalImageRef ?? internalImgRef
  const visualAnnotation = useCanvasStore((s) => s.visualAnnotation)
  const enterVisualAnnotationMode = useCanvasStore((s) => s.enterVisualAnnotationMode)

  // Reset loaded state when src changes so the skeleton reappears
  // while the new image loads (matches useResolvedImage reset).
  useEffect(() => { setLoaded(false) }, [src])

  const imageAnnotationActive =
    visualAnnotation.status === 'active' &&
    visualAnnotation.surface.kind === 'image'

  const enterImageAnnotation = useCallback(
    (intent: 'stage' | 'send') => {
      enterVisualAnnotationMode({ intent, markKind: 'box' })
    },
    [enterVisualAnnotationMode],
  )

  if (error) {
    return (
      <div className="flex items-center justify-center border border-orion-border bg-orion-surface p-4 text-canvas-body text-orion-fg-muted">
        Failed to load image
      </div>
    )
  }

  const showHoverToolbar =
    showActionBar && loaded && !loading && !imageAnnotationActive

  return (
    <div className={cn('group relative inline-block overflow-hidden', className)}>
      {(!loaded || loading) && (
        <div className="absolute inset-0 animate-pulse bg-orion-surface" />
      )}
      <img
        ref={imgRef}
        src={url}
        alt={alt ?? ''}
        className={cn(
          'block max-w-full object-contain transition-all duration-500',
          imageAnnotationActive ? 'cursor-crosshair select-none' : 'cursor-pointer',
          imageClassName,
        )}
        style={{ maxHeight: 'var(--canvas-image-max-h)', ...imageStyle }}
        onClick={imageAnnotationActive ? undefined : () => showImage(src)}
        onError={onImgError}
        onLoad={() => setLoaded(true)}
      />
      <ImageWidgetAnnotationLayer imageRef={imgRef} imagePath={src} />

      {/* Hover toolbar — appears on mouse hover, positioned at top-right */}
      {showHoverToolbar && (
        <ImageActionBar
          src={src}
          onExpand={() => showImage(url)}
          onAnnotate={() => enterImageAnnotation('stage')}
          onEditWithAI={() => enterImageAnnotation('send')}
          className="absolute top-2 right-2"
        />
      )}
    </div>
  )
}
