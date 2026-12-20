/**
 * ContextSection Component (Redesigned)
 * Shows skills, commands, agents, web tools, and MCP servers.
 *
 * Phase 2 scope: Commands only (from commandStore). Other subsections
 * are hidden until their data sources are wired.
 *
 * Future subsections (hidden when empty):
 * - Skills: from slash command registry in DB
 * - Agents: from activity stream subagent tracking
 * - Web: from MCP config
 * - MCP: from .mcp.json
 */

import { cn } from '@/lib/utils'
import { COMMAND_REGISTRY } from '@/lib/slash-commands/generated-registry'

export interface ContextSectionProps {
  /** Session ID (for future per-session context) */
  sessionId?: string
  /** Optional CSS class */
  className?: string
}

const commandNames = COMMAND_REGISTRY.map((c) => c.name)

export function ContextSection({ sessionId: _sessionId, className }: ContextSectionProps) {
  const hasCommands = commandNames.length > 0

  return (
    <div className={cn('p-4', className)}>
      <h4 className="text-orion-xs font-bold text-orion-fg-muted uppercase tracking-[0.15em]">
        Context
      </h4>

      {/* Commands subsection — from COMMAND_REGISTRY (static, build-time generated) */}
      {hasCommands ? (
        <div data-testid="context-commands-section" className="mt-3">
          <h5 className="text-orion-2xs font-bold text-orion-fg-muted uppercase tracking-widest mb-2">
            Commands
          </h5>
          <div className="flex flex-wrap gap-1">
            {commandNames.map((cmd) => (
              <span
                key={cmd}
                data-testid={`context-command-${cmd}`}
                className="text-orion-xs text-orion-fg-muted px-1.5 py-0.5 bg-orion-surface"
              >
                {cmd}
              </span>
            ))}
          </div>
        </div>
      ) : (
        <p className="text-orion-2xs text-orion-fg-muted mt-2">No tools connected</p>
      )}
    </div>
  )
}
