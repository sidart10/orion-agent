/**
 * BashPreview Component
 * Phase 2: Preview Components for Permission UI
 * Epic A2: Progressive Permission UI
 *
 * Displays a preview of a Bash command with danger highlighting.
 */

'use client'

import { memo, useMemo } from 'react'
import { Terminal } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface BashPreviewProps {
  /** The command to execute */
  command: string
  /** Working directory for the command */
  workingDir?: string
  /** Whether the command is dangerous */
  isDangerous: boolean
  /** List of detected danger patterns */
  dangerPatterns?: string[]
}

/**
 * Maps danger patterns to test IDs for highlighting
 */
function patternToTestId(pattern: string): string {
  if (pattern.includes('rm -rf')) return 'rm-rf'
  if (pattern.includes('sudo')) return 'sudo'
  if (pattern.includes('git reset')) return 'git-reset'
  if (pattern.includes('git push --force')) return 'git-push-force'
  if (pattern.includes('git clean')) return 'git-clean'
  return pattern.replace(/[^a-zA-Z0-9]/g, '-')
}

/**
 * Highlights danger patterns in the command text
 */
function highlightPatterns(
  command: string,
  patterns: string[]
): React.ReactNode {
  if (!patterns || patterns.length === 0) {
    return command
  }

  // Sort patterns by length (longest first) to avoid partial matches
  const sortedPatterns = [...patterns].sort((a, b) => b.length - a.length)

  // Create regex that matches any pattern
  const regexPattern = sortedPatterns
    .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')
  const regex = new RegExp(`(${regexPattern})`, 'g')

  const parts = command.split(regex)

  return parts.map((part, index) => {
    const matchedPattern = patterns.find((p) => part.includes(p))
    if (matchedPattern) {
      return (
        <span
          key={index}
          data-testid={`danger-highlight-${patternToTestId(matchedPattern)}`}
          className="text-orion-error font-semibold"
        >
          {part}
        </span>
      )
    }
    return part
  })
}

/**
 * BashPreview - Terminal command preview with danger highlighting
 *
 * Features:
 * - Terminal icon with danger-based coloring
 * - Command in dark code block with monospace font
 * - Working directory display
 * - Danger pattern highlighting
 * - Detected patterns list
 */
export const BashPreview = memo(function BashPreview({
  command,
  workingDir,
  isDangerous,
  dangerPatterns,
}: BashPreviewProps) {
  const highlightedCommand = useMemo(() => {
    return highlightPatterns(command, dangerPatterns || [])
  }, [command, dangerPatterns])

  return (
    <div data-testid="bash-preview" className="flex flex-col gap-2">
      <div className="flex items-start gap-3">
        {/* Icon container */}
        <div
          data-testid="icon-container"
          className={cn(
            'flex items-center justify-center w-8 h-8 rounded shrink-0',
            isDangerous ? 'bg-orion-error/10' : 'bg-orion-fg-muted/10'
          )}
        >
          <Terminal
            data-testid="terminal-icon"
            className={cn(
              'w-4 h-4',
              isDangerous ? 'text-orion-error' : 'text-orion-fg-muted'
            )}
          />
        </div>

        {/* Content */}
        <div className="flex-1 min-w-0">
          <span className="text-sm text-orion-fg-muted">Execute command</span>

          {/* Command block */}
          <div
            data-testid="bash-command-block"
            className="mt-1 px-3 py-2 bg-orion-fg text-orion-bg font-mono text-sm rounded overflow-x-auto whitespace-pre"
          >
            {highlightedCommand}
          </div>

          {/* Working directory */}
          {workingDir && (
            <div
              data-testid="working-directory"
              className="mt-1 text-xs text-orion-fg-muted truncate"
            >
              in {workingDir}
            </div>
          )}
        </div>
      </div>

      {/* Detected patterns list */}
      {dangerPatterns && dangerPatterns.length > 0 && (
        <div
          data-testid="detected-patterns"
          className="text-xs text-orion-error ml-11"
        >
          Detected: {dangerPatterns.join(', ')}
        </div>
      )}
    </div>
  )
})
