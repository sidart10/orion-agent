'use client';

/**
 * ActivityStreamV3 - Claude Code-style inline activity
 *
 * Features:
 * - No container box - activity flows inline with messages
 * - Shimmer animation on text while working
 * - Gold dot pulses while active
 * - Two-level collapse: Summary collapses all, individual tools expand for detail
 * - Present to past tense transformation
 * - Grouped summaries ("Read 3 files")
 * - External tool brand logos
 * - Subagent prominence with gold styling and token count
 * - TodoWrite indicator with sidebar link
 * - Hook execution display
 * - Dark themed Request/Response code blocks
 */

import { useMemo, memo, useState } from 'react';
import { cn } from '@/lib/utils';
import { FEATURES } from '@/lib/feature-flags';
// Text items are now rendered by AgentMessage via segmentation (not in ActivityStreamV3)
import type {
  ActivityItem,
  ToolItem,
  SubagentItem,
  DelegationItem,
  PermissionItem as PermissionActivityItem,
  QuestionItem,
} from '../activity-types';
import type { ActivityStreamV3Props } from './types';
import { PermissionItem } from '../shared/PermissionItem';
import { ToolItemV3 } from './ToolItemV3';
import { SubagentItemV3 } from './SubagentItemV3';
import { DelegationResultV3 } from './DelegationResultV3';
import { HookItemV3 } from './HookItemV3';
import { TodoWriteItem } from './TodoWriteItem';
import { ThinkingItemV3 } from './ThinkingItemV3';
import { QuestionItemV3 } from './QuestionItemV3';
import { CompletionStatsV3 } from './CompletionStatsV3';
import { MultiReadGroupV3 } from './MultiReadGroupV3';
import { isInternalTool } from '@/lib/tool-naming';
import { IconifyIcon } from '@/components/ui/IconifyIcon';
import { coalesceThinkingItems } from '@/lib/activity-stream/coalesce-thinking';
import {
  collapseMultiReads,
  type CollapsedToolGroupItem,
} from '@/lib/activity-stream/multi-read-collapse';
import { generateSummary, formatDuration } from './utils/summaryText';
import { getToolLogo } from './utils/toolLogos';

function hasMatchingSubagent(tool: ToolItem, items: ActivityItem[]): boolean {
  if (tool.name !== 'Task' && tool.name !== 'Agent' && tool.name !== 'spawn_subagent') {
    return false;
  }
  return items.some((item) => item.type === 'subagent' && item.id === `subagent_${tool.id}`);
}

function shouldHideTool(tool: ToolItem, items: ActivityItem[]): boolean {
  if (tool.parentSubagentId) return true;
  if (tool.name.toLowerCase() === 'mcp' || isInternalTool(tool.name)) return true;
  if (hasMatchingSubagent(tool, items)) return true;
  if (tool.name === 'AskUserQuestion' && tool.isError) return true;
  if (tool.name.startsWith('mcp__canvas__')) return true;
  if (tool.name === '__pi_retry__' || tool.name === '__pi_compaction__') return true;
  return false;
}

function isActivityItem(item: ActivityItem): boolean {
  if (item.type === 'text') return false;
  return true;
}

function isRenderableItem(item: ActivityItem, items: ActivityItem[]): boolean {
  if (!isActivityItem(item)) return false;
  if (item.type === 'permission' && FEATURES.ENABLE_FLOATING_PERMISSIONS) return false;
  if (item.type === 'tool') return !shouldHideTool(item as ToolItem, items);
  return true;
}

function shouldShowHiddenActivitySummary(item: ActivityItem, items: ActivityItem[]): boolean {
  if (!isActivityItem(item)) return false;
  if (item.type === 'permission' && FEATURES.ENABLE_FLOATING_PERMISSIONS) return false;
  if (item.type !== 'tool') return true;

  const tool = item as ToolItem;
  if (tool.name.startsWith('mcp__canvas__')) return false;
  if (tool.parentSubagentId) return false;
  if (hasMatchingSubagent(tool, items)) return false;
  return true;
}

function lowerFirst(value: string): string {
  return value.length > 0 ? value[0].toLowerCase() + value.slice(1) : value;
}

function buildSummary(
  items: ActivityItem[],
  isActive: boolean,
  hasHiddenSummaryActivity: boolean,
): string {
  if (items.length === 0 && hasHiddenSummaryActivity) {
    return isActive ? 'Working...' : 'Activity';
  }

  const toolSummary = generateSummary(items);
  const hasThinking = items.some((item) => item.type === 'thinking');

  if (hasThinking && toolSummary === 'Processing...') {
    return isActive ? 'Thinking...' : 'Thought';
  }
  if (hasThinking) {
    return `${isActive ? 'Thinking' : 'Thought'}, ${lowerFirst(toolSummary)}`;
  }
  return toolSummary;
}

function getTotalDurationMs(items: ActivityItem[]): number | undefined {
  let minStart = Infinity;
  let maxEnd = 0;
  let fallbackDuration = 0;

  for (const item of items) {
    if (item.type === 'delegation') {
      fallbackDuration += item.durationMs ?? 0;
      continue;
    }
    if (item.type !== 'tool' && item.type !== 'subagent') {
      continue;
    }
    if (item.startedAt) minStart = Math.min(minStart, item.startedAt);
    if (item.completedAt) maxEnd = Math.max(maxEnd, item.completedAt);
  }

  const total = maxEnd > minStart ? maxEnd - minStart : 0;
  return total > 0 ? total : fallbackDuration > 0 ? fallbackDuration : undefined;
}

function getExternalLogos(items: ActivityItem[]): string[] {
  const logos: string[] = [];
  for (const item of items) {
    if (item.type !== 'tool') continue;
    const logo = getToolLogo(item.name);
    if (logo && !logos.includes(logo)) {
      logos.push(logo);
    }
  }
  return logos;
}

function hasActiveItem(items: ActivityItem[]): boolean {
  return items.some((item) => {
    if (item.type === 'tool') return item.status === 'running' || item.status === 'pending';
    if (item.type === 'thinking') return item.isStreaming;
    if (item.type === 'subagent') return item.status === 'running';
    if (item.type === 'delegation') return item.status === 'running';
    return false;
  });
}

function hasErrorItem(items: ActivityItem[]): boolean {
  return items.some((item) => {
    if (item.type === 'tool') return !!item.isError || item.status === 'error';
    if (item.type === 'subagent') return item.status === 'error';
    if (item.type === 'delegation') return item.status === 'failed';
    if (item.type === 'hook') return !item.success;
    return false;
  });
}

function hasInteractiveItem(items: ActivityItem[]): boolean {
  return items.some((item) => {
    if (item.type === 'question') return (item as QuestionItem).status === 'pending';
    if (item.type === 'permission') return !(item as PermissionActivityItem).resolution;
    return false;
  });
}

interface ActivitySummaryRowProps {
  summary: string;
  durationMs?: number;
  isExpanded: boolean;
  isActive: boolean;
  hasError: boolean;
  externalLogos: string[];
  onToggle: () => void;
}

const ActivitySummaryRow = memo(function ActivitySummaryRow({
  summary,
  durationMs,
  isExpanded,
  isActive,
  hasError,
  externalLogos,
  onToggle,
}: ActivitySummaryRowProps) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className={cn(
        'tool-row flex items-center gap-2 py-1 w-full min-w-0 text-left cursor-pointer hover:bg-orion-gold/5',
        hasError ? 'text-orion-error' : isActive ? 'text-orion-gold' : 'text-orion-fg-muted',
      )}
      aria-expanded={isExpanded}
      data-testid="activity-summary"
    >
      {externalLogos.length > 0 && (
        <span className="flex items-center gap-1 shrink-0">
          {externalLogos.slice(0, 3).map((iconName) => (
            <IconifyIcon key={iconName} icon={iconName} className="text-orion-md" />
          ))}
        </span>
      )}
      <span className="min-w-0 truncate text-[13px]">{summary}</span>
      {durationMs !== undefined && (
        <span className="ml-auto shrink-0 text-[11px] tabular-nums text-orion-fg-faint">
          {formatDuration(durationMs)}
        </span>
      )}
      <span
        className={cn(
          'ml-auto text-[7px] text-orion-fg-faint transition-transform duration-150',
          durationMs !== undefined && 'ml-0',
          isExpanded && 'rotate-90',
        )}
        aria-hidden="true"
      >
        ▶
      </span>
    </button>
  );
});

/**
 * ActivityStreamV3 - Main container component
 *
 * Manages collapse state and renders all activity items.
 */
export const ActivityStreamV3 = memo(function ActivityStreamV3({
  items,
  isStreaming,
  defaultCollapsed = false,
  onCancel: _onCancel,
  onPermissionRespond,
  onSendMessage: _onSendMessage,
  completionStats,
  className,
}: ActivityStreamV3Props) {
  const [isExpanded, setIsExpanded] = useState(!defaultCollapsed);
  const activityItems = useMemo(() => items.filter(isActivityItem), [items]);
  const visibleItems = useMemo(
    () => activityItems.filter((item) => isRenderableItem(item, items)),
    [activityItems, items],
  );
  const hasHiddenSummaryActivity = useMemo(
    () =>
      visibleItems.length === 0 &&
      activityItems.some((item) => shouldShowHiddenActivitySummary(item, items)),
    [activityItems, items, visibleItems.length],
  );
  const isActive = isStreaming || hasActiveItem(activityItems);
  const forceExpanded = hasInteractiveItem(visibleItems);
  const showDetails = isExpanded || forceExpanded;
  const summary = useMemo(
    () => buildSummary(visibleItems, isActive, hasHiddenSummaryActivity),
    [visibleItems, isActive, hasHiddenSummaryActivity],
  );
  const durationItems = visibleItems.length > 0 ? visibleItems : activityItems;
  const totalDurationMs = useMemo(() => getTotalDurationMs(durationItems), [durationItems]);
  const externalLogos = useMemo(() => getExternalLogos(visibleItems), [visibleItems]);
  const hasError = useMemo(() => hasErrorItem(durationItems), [durationItems]);

  // S4: Fold runs of >=5 consecutive same-tool calls (Read/Glob/Grep) into a
  // single collapsed group row. RISK #2 — this drives ONLY the render map below;
  // the summary / hasActiveItem / duration memos above stay on the RAW `items`
  // so counts ("Read 12 files") don't double-collapse.
  // Merge consecutive thinking (incl. split-only-by-hidden-internal-tool) into
  // one block, THEN collapse multi-read runs.
  const collapsedItems = useMemo(
    () => collapseMultiReads(coalesceThinkingItems(visibleItems)),
    [visibleItems],
  );

  if (
    !items ||
    items.length === 0 ||
    activityItems.length === 0 ||
    (visibleItems.length === 0 && !hasHiddenSummaryActivity)
  ) {
    return null;
  }

  return (
    <div className={cn('min-w-0', className)} data-testid="activity-stream-v3">
      {/* Flush-left content column — no leading status square (the "Processing /
          Processed" label carries the state via its gold/error color). */}
      <div className="min-w-0">
        <ActivitySummaryRow
          summary={summary}
          durationMs={totalDurationMs}
          isExpanded={showDetails}
          isActive={isActive}
          hasError={hasError}
          externalLogos={externalLogos}
          onToggle={() => setIsExpanded((value) => !value)}
        />

        {showDetails && (
          <div className="mt-1 space-y-1 text-orion-base text-orion-fg-muted">
            {collapsedItems.map((item) => {
              switch (item.type) {
                case 'tool': {
                  // S4: collapsed multi-read group (Read/Glob/Grep x>=5).
                  // Runs BEFORE all other tool special-cases — but only fires
                  // for collapsed groups, which are never Task/__pi_/canvas/etc.
                  if ((item as CollapsedToolGroupItem).isCollapsedGroup) {
                    return (
                      <MultiReadGroupV3 key={item.id} group={item as CollapsedToolGroupItem} />
                    );
                  }
                  // Check for TodoWrite special handling
                  if (item.name.toLowerCase().includes('todowrite')) {
                    const raw = item.rawInput as Record<string, unknown> | undefined;
                    const todoCount = raw && Array.isArray(raw.todos) ? raw.todos.length : 0;

                    return <TodoWriteItem key={item.id} itemCount={todoCount} />;
                  }

                  // Pi lifecycle events — only show truncation warnings to users.
                  // Retry and compaction are internal mechanics that waste visual space
                  // and confuse non-technical users. Truncation is user-actionable.
                  if (item.name.startsWith('__pi_')) {
                    const raw = item.rawInput as Record<string, unknown> | undefined;
                    const msg =
                      (raw?.message as string) ?? item.name.replace(/__/g, '').replace(/_/g, ' ');
                    return (
                      <div
                        key={item.id}
                        className="flex items-center gap-2 px-2 py-1 text-xs text-orion-warning"
                      >
                        <span
                          className={cn(
                            'w-1.5 h-1.5 shrink-0 bg-orion-warning',
                            item.status === 'running' && 'animate-pulse',
                          )}
                        />
                        <span className="truncate">{msg}</span>
                      </div>
                    );
                  }

                  // Stringify result if object
                  const resultStr =
                    typeof item.result === 'object'
                      ? JSON.stringify(item.result)
                      : (item.result as string | undefined);

                  return (
                    <ToolItemV3
                      key={item.id}
                      toolId={item.id}
                      name={item.name}
                      args={item.args}
                      rawInput={item.rawInput}
                      result={resultStr}
                      status={item.status}
                      isError={item.isError}
                      startedAt={item.startedAt}
                      durationMs={
                        item.completedAt && item.startedAt
                          ? item.completedAt - item.startedAt
                          : undefined
                      }
                      elapsedSeconds={(item as ToolItem).elapsedSeconds}
                    />
                  );
                }

                case 'thinking':
                  return (
                    <ThinkingItemV3
                      key={item.id}
                      content={item.content}
                      isStreaming={item.isStreaming}
                    />
                  );

                case 'subagent':
                  return (
                    <SubagentItemV3
                      key={item.id}
                      agentType={item.agentType}
                      description={item.description}
                      status={item.status}
                      durationMs={item.durationMs}
                      tokensUsed={item.tokensUsed}
                      nestedTools={(item as SubagentItem).nestedTools}
                      progressSummary={(item as SubagentItem).progressSummary}
                      toolUses={(item as SubagentItem).toolUses}
                      isBackground={(item as SubagentItem).isBackground}
                    />
                  );

                case 'delegation':
                  return (
                    <DelegationResultV3
                      key={item.id}
                      tool={(item as DelegationItem).tool}
                      description={item.description}
                      status={(item as DelegationItem).status}
                      result={(item as DelegationItem).result}
                      durationMs={item.durationMs}
                      totalTokens={(item as DelegationItem).totalTokens}
                      executionId={(item as DelegationItem).executionId}
                      model={(item as DelegationItem).model}
                    />
                  );

                case 'hook':
                  // Epic A5: Hook execution display
                  return (
                    <HookItemV3
                      key={item.id}
                      name={item.name}
                      hookEventType={item.hookEventType}
                      success={item.success}
                      durationMs={item.durationMs}
                      error={item.error}
                    />
                  );

                case 'permission':
                  // V3 delegates permissions to FloatingPermissionOverlay when enabled
                  // Only render inline if floating overlay is disabled (fallback)
                  if (FEATURES.ENABLE_FLOATING_PERMISSIONS) {
                    return null; // Handled by FloatingPermissionOverlay
                  }
                  return (
                    <PermissionItem
                      key={item.id}
                      requestId={item.requestId}
                      toolName={item.toolName}
                      input={item.input}
                      dangerLevel={item.dangerLevel}
                      resolution={item.resolution}
                      onRespond={
                        onPermissionRespond ? (response) => onPermissionRespond(response) : () => {}
                      }
                    />
                  );

                case 'text':
                  // Text items are now rendered by AgentMessage via segmentation
                  // This case handles any text items that slip through (defensive)
                  return null;

                case 'question': {
                  // Completed questions collapse to inline "Answered → {answer}"
                  // lines (mockup state 4). On completion the bottom question
                  // card is cleared, so these stream lines become the persistent
                  // record of what was asked and answered.
                  //
                  // D8 (PLAN-askuserquestion-v2 1a.4): one line PER question,
                  // not just questions[0]. Per-question skipped state is
                  // INFERRED from empty-string answer values — the skip path
                  // stamps '' for remaining questions and marks the whole
                  // request 'skipped' (request-level only), so a mid-flow
                  // skip after answering Q1–2 is a real mixed state.
                  if (item.status === 'pending') {
                    const firstQuestion = item.questions[0];
                    return (
                      <QuestionItemV3
                        key={item.id}
                        questionText={firstQuestion?.header || 'Question'}
                        status="pending"
                      />
                    );
                  }
                  return item.questions.map((q, qIdx) => {
                    // The stored answer may be an option value OR an option
                    // label; resolve it back to the display label.
                    const raw = item.answers[q.question];
                    let answer: string | undefined;
                    if (raw != null && raw !== '') {
                      const matched = q.options.find((o) => o.value === raw || o.label === raw);
                      answer = matched?.label ?? raw;
                    }
                    return (
                      <QuestionItemV3
                        key={`${item.id}-q${qIdx}`}
                        questionText={q.question || q.header || 'Question'}
                        status={answer !== undefined ? 'completed' : 'skipped'}
                        answer={answer}
                      />
                    );
                  });
                }

                default:
                  // Exhaustive check - TypeScript will catch missing cases
                  return null;
              }
            })}
          </div>
        )}
      </div>
      {/* Completion stats shown after streaming completes (dev only) */}
      {FEATURES.DEV_SHOW_COMPLETION_STATS && !isStreaming && completionStats && (
        <CompletionStatsV3
          costUsd={completionStats.costUsd}
          tokenCount={completionStats.tokenCount}
          durationMs={completionStats.durationMs}
          stopReason={completionStats.stopReason}
        />
      )}
    </div>
  );
});

export default ActivityStreamV3;
