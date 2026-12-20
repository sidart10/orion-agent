/**
 * DangerWarning Component
 * Phase 3: Memory & State
 * Epic A2: Progressive Permission UI
 *
 * Displays a warning banner for dangerous tool operations.
 */

import { AlertTriangle } from 'lucide-react'
import { Card } from '@/components/ui/card'

export interface DangerWarningProps {
  message?: string
  dangerPatterns?: string[]
}

export function DangerWarning({
  message,
  dangerPatterns,
}: DangerWarningProps) {
  const displayMessage = message ?? 'This action may have irreversible consequences'

  return (
    <Card
      variant="danger"
      role="alert"
      className="p-3 text-orion-sm flex items-start gap-2.5"
    >
      <div className="flex items-center justify-center w-6 h-6 bg-orion-error/10 shrink-0">
        <AlertTriangle
          data-testid="danger-warning-icon"
          className="text-orion-error h-3.5 w-3.5"
        />
      </div>
      <div className="flex flex-col gap-0.5 pt-0.5">
        <span className="text-orion-fg">{displayMessage}</span>
        {dangerPatterns && dangerPatterns.length > 0 && (
          <span className="text-orion-error/70 text-xs">
            Detected: {dangerPatterns.join(', ')}
          </span>
        )}
      </div>
    </Card>
  )
}
