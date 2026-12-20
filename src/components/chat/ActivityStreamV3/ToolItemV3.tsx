'use client';

/**
 * ToolItemV3 Component
 *
 * Tool display with shimmer animation when running,
 * and expandable detail view for Request/Response.
 */

import { memo, useState } from 'react';
import { logger } from '@/lib/logger';
import { cn } from '@/lib/utils';
import { IconifyIcon } from '@/components/ui/IconifyIcon';
import { useElapsedTime } from '@/hooks/useElapsedTime';
// Plan B Cleanup: Import from shared activity-types
import type { ToolStatus } from '../activity-types';
import { formatToolNameForDisplay } from '@/lib/tool-naming';
import { getAgentDisplayName } from './utils/agent-display';
import { getToolLogo, CLI_TOOL_LOGOS, ORION_CLI_GROUPS } from './utils/toolLogos';
import { Spinner } from './Spinner';
import { ToolDetailV3 } from './ToolDetailV3';

// Gold 1ch blink beam shown while a skill is running — mirrors ThinkingItemV3;
// reduced-motion-gated by the global CSS reset.
const SKILL_BEAM_CLASS =
  'inline-block w-[1ch] h-[1em] bg-orion-gold ml-0.5 align-text-bottom shrink-0';
const SKILL_BEAM_STYLE: React.CSSProperties = {
  animation: 'blink-cursor 1s steps(1, end) infinite',
};

/**
 * Extract skill name + args text from a Skill tool invocation.
 *
 * Reads the full `rawInput` OBJECT first (it carries `{ skill, args }`) — this
 * avoids the 100-char truncation of the `args` summary string, which silently
 * dropped the skill name for any invocation whose JSON exceeded 100 chars.
 * Falls back to parsing the `args` string only when `rawInput` is absent.
 */
function extractSkillInfo(
  rawInput?: unknown,
  args?: string | Record<string, unknown>,
): { name: string | null; argsText: string } {
  let obj: Record<string, unknown> | null =
    rawInput && typeof rawInput === 'object' ? (rawInput as Record<string, unknown>) : null;
  if (!obj && args) {
    try {
      const parsed = typeof args === 'string' ? JSON.parse(args) : args;
      obj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch {
      logger.warn('[ToolItemV3] Failed to parse Skill args');
      obj = null;
    }
  }
  if (!obj) return { name: null, argsText: '' };
  const name =
    (typeof obj.skill === 'string' && obj.skill) ||
    (typeof obj.name === 'string' && obj.name) ||
    null;
  const argsText = typeof obj.args === 'string' ? obj.args : '';
  return { name, argsText };
}

/**
 * WS-D — render Pi-engine tool results with parity to Claude. The Pi path emits
 * `result` as `{ content: [{ type, text }], details }` (pi-session toolComplete),
 * while Claude emits a flat string. Unwrap the Pi shape to its joined text so the
 * UI shows the actual output instead of a stringified `{"content":[...]}` blob.
 * Falls back to JSON for unknown object shapes; an empty `{}` (the
 * `event.result ?? {}` fallback) renders as empty, NOT the literal "{}".
 */
function unwrapToolResult(result: unknown): string {
  if (result == null) return '';
  if (typeof result === 'string') return result;
  if (typeof result === 'object') {
    const obj = result as Record<string, unknown>;
    const content = obj.content;
    if (Array.isArray(content)) {
      // Honest empty render if content joins to '' — never fall through to "{}".
      return content
        .map((c) => {
          if (c && typeof c === 'object') {
            const block = c as { type?: string; text?: string };
            if (block.type === 'text' && typeof block.text === 'string') return block.text;
            return block.type ? `[${block.type}]` : '';
          }
          return typeof c === 'string' ? c : '';
        })
        .join('\n');
    }
    if (Object.keys(obj).length === 0) return '';
    try {
      return JSON.stringify(result);
    } catch {
      return String(result);
    }
  }
  return String(result);
}

/**
 * Extract agent type from Task tool input for display.
 * Returns capitalized agent name, e.g., "Oracle", "Scribe".
 */
function extractAgentType(rawInput: unknown): string | null {
  if (!rawInput || typeof rawInput !== 'object') return null;
  const input = rawInput as Record<string, unknown>;
  const agentType = input.subagent_type;
  if (typeof agentType === 'string' && agentType.length > 0) {
    return getAgentDisplayName(agentType);
  }
  return null;
}

export interface ToolItemV3Props {
  name: string;
  args?: string; // Request JSON
  rawInput?: unknown; // Full tool input (for extracting subagent_type etc.)
  result?: string; // Response JSON
  status: ToolStatus;
  isError?: boolean;
  startedAt?: number;
  durationMs?: number;
  /** Server-reported elapsed time in seconds (from SDK tool_progress events) */
  elapsedSeconds?: number;
  /** Tool-use id (item.id) — enables the "Open in canvas" drill-in (FE-W2-06 C.1). */
  toolId?: string;
  className?: string;
}

/**
 * ToolItemV3 - Tool row with expandable detail
 *
 * - Running: shimmer text animation, spinner
 * - Complete: checkmark, muted text
 * - Error: X icon, error styling
 * - Click to expand Request/Response view
 */
export const ToolItemV3 = memo(function ToolItemV3({
  name,
  args,
  rawInput,
  result,
  status,
  isError,
  startedAt,
  durationMs,
  elapsedSeconds,
  className,
}: ToolItemV3Props) {
  const [isExpanded, setIsExpanded] = useState(false);
  const isRunning = status === 'running' || status === 'pending';
  const isInterrupted = status === 'interrupted';
  const elapsedMs = useElapsedTime(startedAt, isRunning);
  // Prefer server-reported elapsed time, fall back to client-side timer
  const effectiveElapsedMs = elapsedSeconds != null ? elapsedSeconds * 1000 : elapsedMs;
  const isSkillTool = name === 'Skill';
  const isTaskTool = name === 'Task' || name === 'Agent';
  const { name: skillName, argsText: skillArgsText } = isSkillTool
    ? extractSkillInfo(rawInput, args)
    : { name: null as string | null, argsText: '' };
  const agentType = isTaskTool ? extractAgentType(rawInput) : null;
  // Detect orion media Bash commands for friendly display (Phase 5)
  const isOrionMediaCmd =
    name === 'Bash' && typeof args === 'string' && args.includes('orion media');
  const mediaLabel = isOrionMediaCmd
    ? (() => {
        const promptMatch = (args as string).match(/--prompt\s+"([^"]+)"/);
        if (promptMatch) return `Media \u2014 ${promptMatch[1].slice(0, 60)}`;
        const subMatch = (args as string).match(/orion\s+media\s+(\w+\s+\w+)/);
        return subMatch ? `Media \u2014 ${subMatch[1]}` : 'Media Generation';
      })()
    : undefined;
  // Detect CLI delegation commands (orion cli or ccw cli)
  const isCliCmd =
    name === 'Bash' &&
    typeof args === 'string' &&
    (args.includes('orion cli') || args.includes('ccw cli'));
  const cliTool = isCliCmd
    ? (args as string).match(/--tool\s+(\w+)/)?.[1]?.toLowerCase()
    : undefined;
  const cliLabel = cliTool
    ? `CLI \u2014 ${cliTool.charAt(0).toUpperCase() + cliTool.slice(1)}`
    : isCliCmd
      ? 'CLI'
      : undefined;
  const cliLogoIcon = cliTool ? (CLI_TOOL_LOGOS[cliTool] ?? null) : null;
  // Detect orion <group> commands (para, cron, session, knowledge)
  const orionGroupMatch =
    !isOrionMediaCmd && !isCliCmd && name === 'Bash' && typeof args === 'string'
      ? (args as string).match(/orion\s+(\w+)\s+([\w-]+)/)
      : null;
  const orionGroup = orionGroupMatch ? ORION_CLI_GROUPS[orionGroupMatch[1]] : undefined;
  const orionLabel = orionGroup
    ? `${orionGroup.label} \u2014 ${orionGroupMatch![2].replace(/-/g, ' ')}`
    : undefined;
  const orionLogoIcon = orionGroup?.icon ?? null;
  // ToolSearch (Claude SDK deferred-tool discovery) \u2014 often the only visible
  // evidence the model is engaging MCP/connected tools, so render it with a
  // friendly label + the query instead of the raw "ToolSearch" name.
  const toolSearchQuery =
    name === 'ToolSearch' ? (rawInput as { query?: string } | undefined)?.query : undefined;
  const toolSearchLabel =
    name === 'ToolSearch'
      ? toolSearchQuery
        ? `Tool Search \u2014 ${String(toolSearchQuery).slice(0, 60)}`
        : 'Tool Search'
      : undefined;
  const displayName = skillName
    ? `Skill: ${skillName}`
    : agentType
      ? `Agent: ${agentType}`
      : mediaLabel
        ? mediaLabel
        : cliLabel
          ? cliLabel
          : orionLabel
            ? orionLabel
            : toolSearchLabel
              ? toolSearchLabel
              : formatToolNameForDisplay(name);
  const logoIcon = cliLogoIcon || orionLogoIcon || getToolLogo(name);
  const hasDetail = args || result; // Can expand if we have request or response

  // WS-D: unwrap Pi-engine tool results ({content:[{type,text}]}) to readable
  // text, with Claude-string parity and an honest-empty fallback.
  const resultStr = unwrapToolResult(result);

  // Active text gets shimmer, interrupted gets warning tint
  const textClass = isRunning
    ? 'text-shimmer'
    : isInterrupted
      ? 'text-orion-warning'
      : 'text-orion-fg-muted';

  // Skills render as a clean inline line matching the Thinking rows: a 7px
  // chevron + muted "Skill" label + middot + name. NO status checkmark, NO dot,
  // NO box. Gold only briefly while running (like Thinking goes gold while
  // streaming). Expands to the clean args when there are any; an arg-less skill
  // is a single de-emphasized line. The skill's actual work shows as the
  // sibling thinking/tool items in the same turn group.
  if (isSkillTool) {
    const skillExpandable = Boolean(skillArgsText);
    const labelClass = isRunning
      ? 'text-orion-gold'
      : isError
        ? 'text-orion-error'
        : 'text-orion-fg-subtle';
    return (
      <div
        className={cn('py-0.5', className)}
        data-testid="tool-item-v3"
        data-tool-name={name}
        data-tool-status={isError ? 'error' : status}
      >
        <button
          type="button"
          onClick={() => skillExpandable && setIsExpanded((v) => !v)}
          disabled={!skillExpandable}
          className="flex items-center gap-1.5 w-full text-left"
          data-testid="tool-item-button"
        >
          <span
            aria-hidden="true"
            data-testid="skill-chevron"
            className={cn(
              'text-[7px] text-orion-fg-faint transition-transform duration-150',
              isExpanded && 'rotate-90',
              !skillExpandable && 'opacity-0',
            )}
          >
            ▶
          </span>
          <span
            className={cn('text-[13px] font-medium shrink-0', labelClass)}
            data-testid="skill-label"
          >
            Skill
          </span>
          {skillName && (
            <>
              <span aria-hidden="true" className="text-orion-fg-faint text-[10px]">
                ·
              </span>
              <span className="text-[13px] text-orion-fg-subtle truncate max-w-[280px]">
                {skillName}
              </span>
            </>
          )}
          {skillArgsText && !isExpanded && (
            <span className="text-orion-xs text-orion-fg-faint truncate max-w-[180px]">
              {skillArgsText.length > 40 ? skillArgsText.slice(0, 40) + '…' : skillArgsText}
            </span>
          )}
          {isRunning && (
            <span aria-hidden="true" className={SKILL_BEAM_CLASS} style={SKILL_BEAM_STYLE} />
          )}
        </button>
        {isExpanded && skillArgsText && (
          <div
            className="pl-[17px] mt-1 text-[12.5px] leading-relaxed text-orion-fg-subtle break-words"
            data-testid="skill-args-detail"
          >
            {skillArgsText}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={cn('tool-row', isExpanded && 'expanded', className)}
      data-testid="tool-item-v3"
      // Raw tool name + status, for end-to-end tests (scripts/e2e) to wait on.
      data-tool-name={name}
      data-tool-status={isError ? 'error' : status}
    >
      {/* Clickable row */}
      <button
        type="button"
        onClick={() => hasDetail && setIsExpanded(!isExpanded)}
        className={cn(
          'flex items-center gap-2 py-1 w-full text-left',
          hasDetail && 'cursor-pointer hover:bg-orion-gold/5',
        )}
        disabled={!hasDetail}
        data-testid="tool-item-button"
      >
        {/* Status indicator — spinner while running; ✗/↻ only for error/interrupted.
            No success checkmark: a completed tool needs no glyph (it's the default). */}
        {isRunning && <Spinner size="md" />}
        {isError && (
          <span
            className="w-3 flex justify-center text-[11px] leading-none text-orion-error"
            data-testid="error-icon"
            aria-hidden="true"
          >
            ✗
          </span>
        )}
        {isInterrupted && (
          <span
            className="w-3 flex justify-center text-[11px] leading-none text-orion-warning"
            data-testid="interrupted-icon"
            aria-hidden="true"
          >
            ↻
          </span>
        )}

        {/* Tool icon — only when the tool has a real logo. No single-letter
            fallback: a bare initial before the name reads as noise. */}
        {logoIcon && <IconifyIcon icon={logoIcon} className="text-orion-md" />}

        {/* Tool name — 13px, matches the thinking label. The raw args are NOT
            previewed on the collapsed row (technical slugs read as noise); the
            full input/output lives in the expand. */}
        <span className={cn('text-[13px]', textClass)}>{displayName}</span>

        {/* Duration: live elapsed while running, final duration when complete */}
        {(durationMs !== undefined || (isRunning && effectiveElapsedMs > 0)) && (
          <span
            className={cn(
              'ml-auto text-orion-2xs tabular-nums',
              isRunning ? 'text-orion-fg-muted' : 'text-orion-fg-faint',
            )}
            data-testid="tool-duration"
          >
            {isRunning
              ? `${(effectiveElapsedMs / 1000).toFixed(1)}s`
              : durationMs !== undefined
                ? durationMs < 1000
                  ? `${durationMs}ms`
                  : `${(durationMs / 1000).toFixed(1)}s`
                : null}
          </span>
        )}

        {/* Expand chevron — 7px ▶, rotates open */}
        {hasDetail && (
          <span
            className={cn(
              'text-[7px] text-orion-fg-faint transition-transform duration-150',
              isExpanded && 'rotate-90',
            )}
            aria-hidden="true"
            data-testid="expand-chevron"
          >
            ▶
          </span>
        )}
      </button>

      {/* Expandable detail view — Input / Output / Elapsed (27px indent) */}
      {isExpanded && hasDetail && (
        <div className="mt-2 mb-2 ml-[27px]">
          <ToolDetailV3
            request={args}
            response={resultStr}
            elapsedMs={durationMs ?? (effectiveElapsedMs > 0 ? effectiveElapsedMs : undefined)}
          />
          {/* WS-C: the "Open in canvas" tool drill-in (FE-W2-06) was removed —
              it appeared on every settled tool (read/grep/web-search/…) as noise
              and did not earn its visual weight. Tool results render inline in
              ToolDetailV3 above. */}
        </div>
      )}
    </div>
  );
});
