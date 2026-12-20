'use client'

/**
 * IconifyIcon Component - External Brand Logos
 *
 * Wrapper around @iconify/react for external tool brand logos
 * used in Activity Stream V3 (Slack, Gmail, GitHub, etc).
 *
 * NOTE: This is SEPARATE from Icon.tsx which wraps LucideIcon.
 * - Icon.tsx -> Lucide icons (internal app icons)
 * - IconifyIcon.tsx -> Iconify icons (external brand logos)
 *
 * @example
 * // Slack brand logo
 * <IconifyIcon icon="logos:slack-icon" />
 *
 * @example
 * // Gmail with custom size
 * <IconifyIcon icon="logos:google-gmail" width={20} height={20} />
 *
 * @example
 * // GitHub with custom className
 * <IconifyIcon icon="logos:github-icon" className="opacity-80" />
 */

import { Icon as IconifyIconBase } from '@iconify/react'
import { cn } from '@/lib/utils'

export interface IconifyIconProps {
  /** Iconify icon name (e.g., 'logos:slack-icon') */
  icon: string
  /** CSS class for styling */
  className?: string
  /** Width in pixels or CSS value */
  width?: string | number
  /** Height in pixels or CSS value */
  height?: string | number
}

/**
 * IconifyIcon - wrapper around @iconify/react
 * Used for external tool brand logos in Activity Stream V3
 */
export function IconifyIcon({ icon, className, width, height }: IconifyIconProps) {
  return (
    <IconifyIconBase
      icon={icon}
      className={cn('inline-block', className)}
      width={width}
      height={height}
      aria-hidden="true"
    />
  )
}
