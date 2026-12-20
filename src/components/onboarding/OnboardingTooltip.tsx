/**
 * OnboardingTooltip — Floating contextual hint for onboarding.
 *
 * Dark-surface tooltip with gold left-border accent.
 * Positioned by parent via relative/absolute CSS.
 * Conditionally rendered based on `visible` prop.
 */

'use client'

import { X } from 'lucide-react'

interface OnboardingTooltipProps {
  text: string
  visible: boolean
  onDismiss: () => void
}

export function OnboardingTooltip({ text, visible, onDismiss }: OnboardingTooltipProps) {
  if (!visible) return null

  return (
    <div className="bg-orion-surface border-l-2 border-orion-gold px-3 py-2 animate-fade-in flex items-center gap-2">
      <span className="text-[13px] text-orion-fg font-sans flex-1">
        {text}
      </span>
      <button
        type="button"
        aria-label="Dismiss tooltip"
        onClick={onDismiss}
        className="text-orion-fg-subtle hover:text-orion-fg-muted transition-colors shrink-0"
      >
        <X className="w-3 h-3" />
      </button>
    </div>
  )
}
