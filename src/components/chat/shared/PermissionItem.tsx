/**
 * PermissionItem Component
 * Plan B Cleanup: Extracted from ActivityStream V2 for shared use
 *
 * Inline permission request block in the timeline.
 * Design: Monochrome with gold accents per Orion design system.
 * No colorful semantic colors (green/red/blue) - uses orion-fg, orion-border, orion-gold only.
 */

'use client'

import { memo } from 'react'
import { ShieldAlert, Terminal, Check, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Card } from '@/components/ui/card'
import type { DangerLevel, PermissionResolution, PermissionResponse } from '../activity-types'

export interface PermissionItemProps {
  requestId: string
  toolName: string
  input: unknown
  dangerLevel: DangerLevel
  resolution?: PermissionResolution
  onRespond: (response: PermissionResponse) => void
}

/**
 * Format tool input for display.
 * Handles common input patterns.
 */
function formatInput(input: unknown): string {
  if (input === undefined || input === null) {
    return ''
  }

  if (typeof input === 'string') {
    return input
  }

  // Handle common patterns
  if (typeof input === 'object') {
    const obj = input as Record<string, unknown>

    // Bash command
    if (typeof obj.command === 'string') {
      return obj.command
    }
    // File path
    if (typeof obj.path === 'string') {
      return obj.path
    }
    // File content (Write tool)
    if (typeof obj.content === 'string') {
      const content = obj.content as string
      return content.length > 80 ? content.slice(0, 77) + '...' : content
    }
    // URL
    if (typeof obj.url === 'string') {
      return obj.url
    }
  }

  // Fallback to JSON
  try {
    const json = JSON.stringify(input)
    return json.length > 100 ? json.slice(0, 97) + '...' : json
  } catch {
    return '[complex input]'
  }
}

/**
 * PermissionItem - Inline permission request in timeline
 *
 * Design System Colors:
 * - orion-fg: Primary text
 * - orion-fg-muted: Secondary text
 * - orion-border: Borders
 * - orion-gold: Primary action (Allow)
 * - orion-surface: Backgrounds
 *
 * No green/red/blue - monochrome only!
 */
export const PermissionItem = memo(function PermissionItem({
  requestId,
  toolName,
  input,
  dangerLevel,
  resolution,
  onRespond,
}: PermissionItemProps) {
  // Resolved state - minimal one-liner, no colors
  if (resolution) {
    return (
      <div
        className="flex items-center gap-2 ml-7 py-2 text-orion-xs text-orion-fg-muted"
        data-testid="permission-item-resolved"
      >
        {resolution.decision === 'allow' ? (
          <Check className="w-3 h-3" />
        ) : (
          <X className="w-3 h-3" />
        )}
        <span className="uppercase tracking-[0.1em]">
          {resolution.decision === 'allow' ? 'Allowed' : 'Denied'}
        </span>
        <span>—</span>
        <span>{toolName}</span>
      </div>
    )
  }

  // Danger level affects only the icon emphasis, not colors
  const isHighDanger = dangerLevel === 'high'

  return (
    <Card
      variant="default"
      className="p-4 ml-7 bg-orion-surface"
      data-testid="permission-item"
    >
      <div className="flex items-start gap-4">
        {/* Icon */}
        <div className="flex flex-col items-center">
          <ShieldAlert
            className={cn(
              "w-5 h-5",
              isHighDanger ? "text-orion-error" : "text-orion-fg-muted"
            )}
          />
          <div className="w-px h-2 bg-orion-border mt-2" />
        </div>

        <div className="flex-1">
          {/* Header */}
          <h4 className="text-orion-sm font-bold text-orion-fg uppercase tracking-[0.15em] mb-1">
            Permission Required
          </h4>
          <p className="text-orion-sm text-orion-fg-muted mb-4">
            Allow Orion to execute {toolName}?
          </p>

          {/* Tool input preview */}
          <div className="bg-orion-bg border border-orion-border-subtle p-3 mb-4">
            <div className="flex items-center gap-2 mb-2">
              <Terminal className="w-3 h-3 text-orion-fg-muted" />
              <span className="text-orion-2xs font-bold text-orion-fg-muted uppercase tracking-[0.15em]">
                {toolName}
              </span>
            </div>
            <code className="text-orion-sm font-mono text-orion-fg block break-all whitespace-pre-wrap">
              {formatInput(input)}
            </code>
          </div>

          {/* Action buttons - Gold primary, neutral secondary */}
          <div className="flex items-center gap-3 flex-wrap">
            {/* Primary: Allow Action */}
            <button
              onClick={() => onRespond({ requestId, decision: 'allow', persistence: 'once' })}
              className="h-9 px-5 bg-orion-gold text-[#1A1A1A] text-orion-xs font-bold uppercase tracking-[0.15em] hover:bg-orion-gold-bright transition-colors"
              data-testid="permission-allow-btn"
            >
              Allow once
            </button>

            {/* Tertiary: Deny */}
            <button
              onClick={() => onRespond({ requestId, decision: 'deny', persistence: 'once' })}
              className="h-9 px-5 text-orion-fg-muted text-orion-xs font-bold uppercase tracking-[0.15em] hover:text-orion-fg transition-colors"
              data-testid="permission-deny-btn"
            >
              Deny
            </button>
          </div>
        </div>
      </div>
    </Card>
  )
})
