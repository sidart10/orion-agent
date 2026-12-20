/**
 * LazyMessageAttachments (Phase 1.6.4)
 *
 * Wraps MessageAttachments with IntersectionObserver so that images
 * in replayed conversations are only rendered when scrolled into view.
 * Uses rootMargin for 200px pre-loading buffer.
 */

'use client'

import { useRef, useState, useEffect } from 'react'
import type { ContentBlockParam } from '@/lib/sdk/content-blocks'
import { MessageAttachments } from './MessageAttachments'

export interface LazyMessageAttachmentsProps {
  contentBlocks: ContentBlockParam[]
  filenames?: string[]
}

export function LazyMessageAttachments({ contentBlocks, filenames }: LazyMessageAttachmentsProps) {
  const sentinelRef = useRef<HTMLDivElement>(null)
  const [isVisible, setIsVisible] = useState(false)

  useEffect(() => {
    const el = sentinelRef.current
    if (!el) return

    // If IntersectionObserver is unavailable (SSR, old env), render eagerly
    if (typeof IntersectionObserver === 'undefined') {
      setIsVisible(true)
      return
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setIsVisible(true)
          observer.disconnect()
        }
      },
      { rootMargin: '200px' }
    )

    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return (
    <div ref={sentinelRef} data-testid="lazy-attachments">
      {isVisible ? (
        <MessageAttachments contentBlocks={contentBlocks} filenames={filenames} />
      ) : (
        <div
          data-testid="attachment-placeholder"
          className="mt-2 h-24 rounded-10 bg-orion-bg-tertiary animate-pulse"
        />
      )}
    </div>
  )
}
