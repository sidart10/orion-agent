'use client'

import { useEffect, useRef, useCallback } from 'react'
import { Button } from '@/components/ui/button'

export interface AttachmentSwitchDialogProps {
  /** Number of unsent attachments */
  attachmentCount: number
  /** Called when user confirms (discard attachments) */
  onConfirm: () => void
  /** Called when user cancels (stay on current conversation) */
  onCancel: () => void
}

/**
 * Confirmation dialog shown when switching conversations with unsent attachments.
 * Phase 10.5: Error recovery — conversation switch protection.
 */
export function AttachmentSwitchDialog({ attachmentCount, onConfirm, onCancel }: AttachmentSwitchDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null)

  // Focus trap: focus the dialog card when it mounts
  useEffect(() => {
    dialogRef.current?.focus()
  }, [])

  // Escape key dismisses dialog
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      onCancel()
    }
  }, [onCancel])

  // Backdrop click dismisses dialog
  const handleBackdropClick = useCallback((e: React.MouseEvent) => {
    if (e.target === e.currentTarget) {
      onCancel()
    }
  }, [onCancel])

  return (
    <div
      data-testid="attachment-switch-dialog"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="attachment-dialog-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
      onClick={handleBackdropClick}
      onKeyDown={handleKeyDown}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="border border-orion-border bg-orion-surface p-6 shadow-lg max-w-sm outline-hidden"
      >
        <h3 id="attachment-dialog-title" className="text-orion-fg font-medium mb-2">Unsent Attachments</h3>
        <p className="text-orion-fg-muted text-orion-sm mb-4">
          You have {attachmentCount} unsent attachment{attachmentCount > 1 ? 's' : ''}.
          Switching conversations will discard {attachmentCount > 1 ? 'them' : 'it'}.
        </p>
        <div className="flex gap-2 justify-end">
          <Button
            variant="secondary"
            size="sm"
            onClick={onCancel}
            data-testid="dialog-cancel"
          >
            Stay
          </Button>
          <Button
            variant="destructive"
            size="sm"
            onClick={onConfirm}
            data-testid="dialog-confirm"
          >
            Discard & Switch
          </Button>
        </div>
      </div>
    </div>
  )
}
