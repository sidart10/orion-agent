/**
 * ImagePreviewContext
 *
 * Allows any widget component (ImageGrid, Image) to request an image preview
 * that renders at the canvas preview level — contained within the canvas panel.
 */

'use client'

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { X, ChevronLeft, ChevronRight } from 'lucide-react'
import { resolveMediaSrc } from '@/lib/canvas/media-url'
import { ImageActionBar } from './ImageActionBar'

interface ImagePreviewState {
  /** Show a single image */
  showImage: (src: string) => void
  /** Show a gallery with navigation, starting at the given index */
  showGallery: (images: Array<{ src: string; alt?: string }>, startIndex: number) => void
}

const ImagePreviewContext = createContext<ImagePreviewState | null>(null)

export function useImagePreview(): ImagePreviewState {
  const ctx = useContext(ImagePreviewContext)
  if (!ctx) {
    // Fallback no-op when outside provider (e.g. in tests)
    return {
      showImage: () => {},
      showGallery: () => {},
    }
  }
  return ctx
}

export function ImagePreviewProvider({ children }: { children: React.ReactNode }) {
  const [preview, setPreview] = useState<{
    images: Array<{ src: string; alt?: string }>
    currentIndex: number
  } | null>(null)

  const showImage = useCallback((src: string) => {
    setPreview({ images: [{ src }], currentIndex: 0 })
  }, [])

  const showGallery = useCallback(
    (images: Array<{ src: string; alt?: string }>, startIndex: number) => {
      setPreview({ images, currentIndex: startIndex })
    },
    [],
  )

  const close = useCallback(() => {
    setPreview(null)
  }, [])

  const goNext = useCallback(() => {
    setPreview((prev) => {
      if (!prev || prev.images.length <= 1) return prev
      return { ...prev, currentIndex: (prev.currentIndex + 1) % prev.images.length }
    })
  }, [])

  const goPrev = useCallback(() => {
    setPreview((prev) => {
      if (!prev || prev.images.length <= 1) return prev
      return {
        ...prev,
        currentIndex: (prev.currentIndex - 1 + prev.images.length) % prev.images.length,
      }
    })
  }, [])

  // Keyboard navigation
  useEffect(() => {
    if (!preview) return
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
      else if (e.key === 'ArrowRight') goNext()
      else if (e.key === 'ArrowLeft') goPrev()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [preview, close, goNext, goPrev])

  const current = preview?.images[preview.currentIndex]
  const hasMultiple = preview && preview.images.length > 1

  return (
    <ImagePreviewContext.Provider value={{ showImage, showGallery }}>
      {children}

      {/* Lightbox overlay — absolute to the canvas preview root (which has position: relative) */}
      {preview && current && (
        <div
          className="absolute inset-0 z-50 flex items-center justify-center bg-black/85"
          onClick={close}
          data-testid="image-preview-overlay"
        >
          {/* Close button */}
          <button
            className="absolute right-3 top-3 rounded-full bg-white/10 p-2 text-white/80 transition-colors hover:bg-white/20 hover:text-white"
            onClick={(e) => { e.stopPropagation(); close() }}
            aria-label="Close preview"
          >
            <X className="h-5 w-5" />
          </button>

          {/* Counter */}
          {hasMultiple && (
            <div className="absolute left-1/2 top-3 -translate-x-1/2 rounded-full bg-white/10 px-3 py-1 text-xs text-white/80">
              {preview.currentIndex + 1} / {preview.images.length}
            </div>
          )}

          {/* Prev button */}
          {hasMultiple && (
            <button
              className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full bg-white/10 p-2 text-white/80 transition-colors hover:bg-white/20 hover:text-white"
              onClick={(e) => {
                e.stopPropagation()
                goPrev()
              }}
              aria-label="Previous image"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
          )}

          {/* Image */}
          <div className="relative" onClick={(e) => e.stopPropagation()}>
            <img
              src={resolveMediaSrc(current.src)}
              alt={current.alt ?? ''}
              className="max-h-[85vh] max-w-[90vw] rounded-lg object-contain"
            />
          </div>

          {/* Action bar — persistent (always visible) at bottom center */}
          <div
            className="absolute bottom-4 left-1/2 -translate-x-1/2"
            onClick={(e) => e.stopPropagation()}
          >
            <ImageActionBar
              src={current.src}
              persistent
            />
          </div>

          {/* Next button */}
          {hasMultiple && (
            <button
              className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full bg-white/10 p-2 text-white/80 transition-colors hover:bg-white/20 hover:text-white"
              onClick={(e) => {
                e.stopPropagation()
                goNext()
              }}
              aria-label="Next image"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          )}
        </div>
      )}
    </ImagePreviewContext.Provider>
  )
}
