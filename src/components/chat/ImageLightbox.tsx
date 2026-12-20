'use client'

import { useEffect, useCallback } from 'react'
import { X } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { DURATION, EASE } from '@/lib/motion'

export interface ImageLightboxProps {
  src: string
  alt?: string
  isOpen: boolean
  onClose: () => void
}

export function ImageLightbox({ src, alt, isOpen, onClose }: ImageLightboxProps) {
  const reduce = useReducedMotion()
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose()
      }
    },
    [onClose]
  )

  useEffect(() => {
    if (isOpen) {
      document.addEventListener('keydown', handleKeyDown)
      return () => {
        document.removeEventListener('keydown', handleKeyDown)
      }
    }
  }, [isOpen, handleKeyDown])

  if (!isOpen) {
    return null
  }

  const transition = reduce ? { duration: 0 } : { duration: DURATION.entrance, ease: EASE.luxury }

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[100] flex items-center justify-center"
    >
      <motion.div
        data-testid="lightbox-backdrop"
        className="absolute inset-0 bg-black/90"
        onClick={onClose}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={transition}
      />
      <motion.div
        className="relative z-10 max-h-[90vh] max-w-[90vw]"
        initial={reduce ? false : { opacity: 0, scale: 0.98 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={transition}
      >
        <img
          src={src}
          alt={alt}
          className="max-h-[90vh] max-w-[90vw] object-contain"
        />
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute -top-4 -right-4 flex h-8 w-8 items-center justify-center rounded-dot bg-orion-bg-tertiary text-orion-fg hover:bg-orion-bg-tertiary/80"
        >
          <X className="h-5 w-5" />
        </button>
      </motion.div>
    </div>
  )
}
