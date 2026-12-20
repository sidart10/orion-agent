'use client'

import { useEffect } from 'react'

export interface ProjectSwitchConfirmDialogProps {
  /** Name of the project being switched to (null = removing from project) */
  targetProjectName: string | null
  /** Called when user confirms the switch */
  onConfirm: () => void
  /** Called when user cancels */
  onCancel: () => void
}

/**
 * Centered confirmation modal for a mid-conversation project switch.
 * 480px surface shell, 12px radius, 32px padding, Cardo title (a question),
 * Inter body, ghost Cancel + one gold primary action. Esc / overlay-click
 * cancels.
 */
export function ProjectSwitchConfirmDialog({
  targetProjectName,
  onConfirm,
  onCancel,
}: ProjectSwitchConfirmDialogProps) {
  const isUnlinking = targetProjectName === null

  // Esc cancels (alertdialog convention).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  return (
    <div
      data-testid="project-switch-confirm-dialog"
      role="alertdialog"
      aria-modal="true"
      aria-label={isUnlinking ? 'Remove from project' : 'Switch project'}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel()
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
    >
      <div
        style={{ boxShadow: '0 24px 80px rgba(0,0,0,0.5)' }}
        className="w-[480px] max-w-full bg-orion-surface border border-orion-border rounded-card p-8"
      >
        <h3 className="font-serif text-[22px] leading-tight text-orion-fg mb-2.5">
          {isUnlinking ? 'Remove from this project?' : `Switch to ${targetProjectName}?`}
        </h3>
        <p className="text-[13px] leading-[1.65] text-orion-fg-muted mb-6">
          {isUnlinking
            ? 'Unlinking starts a fresh Claude session. Your chat history is preserved.'
            : 'Starts a fresh Claude session scoped to this project. Your chat history is preserved.'}
        </p>
        <div className="flex justify-end items-center gap-2">
          <button
            type="button"
            onClick={onCancel}
            data-testid="dialog-cancel"
            className="px-4 py-2.5 text-[13px] font-medium text-orion-fg-muted hover:text-orion-fg transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            autoFocus
            data-testid="dialog-confirm"
            className="px-6 py-2.5 text-[13px] font-medium text-[#1A1A1A] bg-orion-gold rounded-card hover:opacity-[0.88] transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orion-gold focus-visible:ring-offset-2 focus-visible:ring-offset-orion-surface"
          >
            Confirm
          </button>
        </div>
      </div>
    </div>
  )
}
