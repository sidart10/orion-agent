import type { ActivityItem, ThinkingItem, ToolItem } from '@/components/chat/activity-types'
import { isInternalTool } from '@/lib/tool-naming'

/**
 * Merge consecutive thinking items into ONE — even when they are split only by
 * a hidden internal/plumbing tool.
 *
 * The agent often interleaves reasoning with plumbing calls (e.g. think → run
 * `ToolSearch` to find a tool → think again). Those plumbing tools are hidden
 * from the stream (isInternalTool), so the two thinking blocks would otherwise
 * read as a confusing back-to-back "Thinking / Thinking" duplicate. This pass
 * coalesces them into a single thinking block.
 *
 * Rule: a thinking item merges into the most-recent prior thinking item when
 * everything strictly between them is an internal tool. REAL work between
 * thinking blocks (a visible tool, a subagent, text) is a genuine boundary, so
 * those thinking blocks stay distinct. The hidden internal tools are left in
 * place (they render null) — only the thinking text is joined.
 */
export function coalesceThinkingItems(items: ActivityItem[]): ActivityItem[] {
  const result: ActivityItem[] = []

  for (const item of items) {
    if (item.type === 'thinking') {
      // Walk back past hidden internal tools looking for a thinking anchor.
      let j = result.length - 1
      while (
        j >= 0 &&
        result[j].type === 'tool' &&
        isInternalTool((result[j] as ToolItem).name)
      ) {
        j--
      }

      const anchor = result[j]
      if (anchor && anchor.type === 'thinking') {
        const a = anchor as ThinkingItem
        const t = item as ThinkingItem
        result[j] = {
          ...a,
          content: a.content ? `${a.content.trimEnd()}\n\n${t.content}` : t.content,
          // Reflect the latest streaming state of the merged run.
          isStreaming: t.isStreaming,
        }
        continue
      }
    }

    result.push(item)
  }

  return result
}
