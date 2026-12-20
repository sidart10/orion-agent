'use client'

/**
 * MultiReadGroupV3 — collapsed multi-read row (S4)
 *
 * Renders a `CollapsedToolGroupItem` (≥5 consecutive same-tool calls folded by
 * `collapseMultiReads`) as a single parent row + expandable child list. Each
 * child row is a drill-in to the canonical per-tool detail via `ToolItemV3`.
 *
 * Constraints:
 * - Tokens only (orion-*); status dots = bg-orion-success / bg-orion-error.
 * - NO_LINES: the mockup's 1px left inset rule is a decorative hairline — OMITTED.
 *   Nested children are indented with whitespace (pl-*) instead.
 * - "N lines" has no runtime source: DERIVE-OR-OMIT (result.split('\n')), never fabricate.
 * - Motion via motion/react + DURATION/EASE; useReducedMotion is mandatory.
 * - Rows are structural → radius 0 (no rounded-*; Tailwind v4 strips plain .rounded-*).
 */

import { useState } from 'react'
import { motion, AnimatePresence, useReducedMotion, DURATION, EASE } from '@/lib/motion'
import { cn } from '@/lib/utils'
import { formatToolNameForDisplay } from '@/lib/tool-naming'
import type { ToolItem } from '../activity-types'
import type { CollapsedToolGroupItem } from '@/lib/activity-stream/multi-read-collapse'
import { ToolItemV3 } from './ToolItemV3'

const PREVIEW_COUNT = 5

export interface MultiReadGroupV3Props {
  group: CollapsedToolGroupItem
}

/** Count unit by tool: Grep searches, everything else reads files. */
function unitLabel(toolName: string): string {
  return toolName === 'Grep' ? 'searches' : 'files'
}

/** Derive a display path for a child row from its tool input. */
function childPath(child: ToolItem): string {
  const raw = (child.rawInput ?? undefined) as Record<string, unknown> | undefined
  const candidate =
    (raw?.file_path as string | undefined) ??
    (raw?.pattern as string | undefined) ??
    (raw?.path as string | undefined) ??
    (typeof child.args === 'string' ? child.args : undefined)
  return candidate && candidate.length > 0 ? candidate : child.name
}

/**
 * Derive "N lines" from the child's result. DERIVE-OR-OMIT (never fabricate):
 * - errored child  → '—' (the mockup's "unavailable" rendering)
 * - string result  → split('\n').length
 * - otherwise      → null (omit the lines span entirely)
 */
function childLines(child: ToolItem): string | null {
  if (child.isError || child.status === 'error') return '—' // em-dash
  if (typeof child.result === 'string' && child.result.length > 0) {
    return `${child.result.split('\n').length} lines`
  }
  return null
}

/** Format elapsed time as "N.Ns" (single decimal) when available. */
function formatDuration(child: ToolItem): string | null {
  if (child.elapsedSeconds != null) {
    return `${child.elapsedSeconds.toFixed(1)}s`
  }
  if (child.completedAt != null && child.startedAt != null) {
    const ms = child.completedAt - child.startedAt
    return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`
  }
  return null
}

function groupDuration(group: CollapsedToolGroupItem): string | null {
  const seconds = group.totalElapsedSeconds ?? group.elapsedSeconds
  if (seconds != null && seconds > 0) {
    return `${seconds.toFixed(1)}s`
  }
  if (group.completedAt != null && group.startedAt != null) {
    const ms = group.completedAt - group.startedAt
    if (ms > 0) return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`
  }
  return null
}

/** A single drill-in child row + its inline ToolItemV3 detail when opened. */
function ChildRow({ child }: { child: ToolItem }) {
  const [drilled, setDrilled] = useState(false)
  const isErrored = !!child.isError || child.status === 'error'
  const path = childPath(child)
  const lines = childLines(child)
  const dur = formatDuration(child)
  const resultStr =
    typeof child.result === 'object'
      ? JSON.stringify(child.result)
      : (child.result as string | undefined)

  return (
    <div>
      <button
        type="button"
        onClick={() => setDrilled((d) => !d)}
        className={cn(
          'group flex items-center gap-3 h-7 w-full pl-3.5 pr-2.5 text-left',
          'cursor-pointer transition-colors hover:bg-orion-gold/[0.04]',
        )}
        data-testid="multi-read-child"
      >
        {/* path */}
        <span
          className={cn(
            'flex-1 min-w-0 truncate text-[12px]',
            isErrored
              ? 'text-orion-error'
              : 'text-orion-fg-muted group-hover:text-orion-fg',
          )}
        >
          {path}
        </span>

        {/* lines (derive-or-omit) */}
        {lines !== null && (
          <span
            className={cn(
              'shrink-0 min-w-[70px] text-right text-[11px] tabular-nums',
              isErrored ? 'text-orion-error opacity-70' : 'text-orion-fg-subtle',
            )}
            data-testid="multi-read-child-lines"
          >
            {lines}
          </span>
        )}

        {/* duration */}
        {dur !== null && (
          <span
            className={cn(
              'shrink-0 min-w-[36px] text-right text-[11px] tabular-nums',
              isErrored ? 'text-orion-error opacity-70' : 'text-orion-fg-subtle',
            )}
          >
            {dur}
          </span>
        )}

        {/* drill-in arrow */}
        <span
          aria-hidden="true"
          className={cn(
            'shrink-0 w-3.5 text-center text-[12px] leading-none',
            'text-orion-fg-faint transition-transform group-hover:translate-x-0.5',
            'group-hover:text-orion-fg-muted',
          )}
        >
          &rarr;
        </span>
      </button>

      {/* Drill-in: the canonical per-tool detail renderer */}
      {drilled && (
        <div className="pl-3.5" data-testid="multi-read-child-detail">
          <ToolItemV3
            name={child.name}
            args={child.args}
            rawInput={child.rawInput}
            result={resultStr}
            status={child.status}
            isError={child.isError}
            startedAt={child.startedAt}
            durationMs={
              child.completedAt != null && child.startedAt != null
                ? child.completedAt - child.startedAt
                : undefined
            }
            elapsedSeconds={child.elapsedSeconds}
          />
        </div>
      )}
    </div>
  )
}

/**
 * MultiReadGroupV3 — parent row + expandable child list.
 */
export function MultiReadGroupV3({ group }: MultiReadGroupV3Props) {
  const [open, setOpen] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const reduce = useReducedMotion()

  const children = group.children
  const visibleChildren = showAll ? children : children.slice(0, PREVIEW_COUNT)
  const remaining = children.length - PREVIEW_COUNT

  const toolLabel = formatToolNameForDisplay(group.toolName)
  const previewPath = children.length > 0 ? childPath(children[0]) : ''
  const dur = groupDuration(group)
  const isErrored = !!group.hasErrors

  const childList = (
    <>
      {visibleChildren.map((child) => (
        <ChildRow key={child.id} child={child} />
      ))}
      {!showAll && remaining > 0 && (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="flex items-center gap-2.5 h-7 w-full pl-3.5 pr-2.5 text-left text-[11px] text-orion-fg-subtle transition-colors hover:text-orion-fg-muted"
          data-testid="multi-read-show-more"
        >
          <span className="tabular-nums">{remaining} more</span>
          <span className="text-orion-fg-faint">show</span>
        </button>
      )}
    </>
  )

  return (
    <div className="w-full overflow-hidden" data-testid="multi-read-group">
      {/* Parent head row */}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2.5 w-full px-2.5 py-1.5 text-left cursor-pointer select-none transition-colors hover:bg-orion-gold/[0.04]"
        data-testid="multi-read-head"
        aria-expanded={open}
      >
        {/* chevron */}
        <motion.span
          aria-hidden="true"
          className="shrink-0 w-2.5 text-center text-[8px] leading-none text-orion-fg-faint"
          initial={false}
          animate={{ rotate: open ? 90 : 0 }}
          transition={reduce ? { duration: 0 } : { duration: DURATION.state, ease: EASE.luxury }}
        >
          &#9654;
        </motion.span>

        {/* tool name */}
        <span className="shrink-0 text-[12px] font-medium text-orion-fg">
          {toolLabel}
        </span>

        {/* count */}
        <span
          className="shrink-0 -ml-1 text-[12px] text-orion-fg-muted tabular-nums"
          data-testid="multi-read-count"
        >
          {group.groupSize} {unitLabel(group.toolName)}
        </span>

        {/* preview: first path + "+N" */}
        <span
          className="flex-1 min-w-0 ml-1 truncate text-[11.5px] text-orion-fg-subtle"
          data-testid="multi-read-preview"
        >
          {previewPath}
          {group.groupSize > 1 && (
            <span className="pl-1 text-orion-fg-faint">+ {group.groupSize - 1}</span>
          )}
        </span>

        {/* meta: duration + status dot */}
        <span className="flex items-center gap-2.5 shrink-0">
          {dur !== null && (
            <span className="text-[10.5px] text-orion-fg-subtle tabular-nums">{dur}</span>
          )}
          <span
            className={cn(
              'w-1.5 h-1.5 shrink-0',
              isErrored ? 'bg-orion-error' : 'bg-orion-success',
            )}
            data-testid="multi-read-dot"
          />
        </span>
      </button>

      {/* Expanded child list */}
      {reduce ? (
        open && <div className="pl-5 pt-1 pb-2.5">{childList}</div>
      ) : (
        <AnimatePresence initial={false}>
          {open && (
            <motion.div
              key="multi-read-body"
              className="overflow-hidden"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{
                duration: DURATION.entrance,
                ease: EASE.luxury,
              }}
            >
              <div className="pl-5 pt-1 pb-2.5">{childList}</div>
            </motion.div>
          )}
        </AnimatePresence>
      )}
    </div>
  )
}

export default MultiReadGroupV3
