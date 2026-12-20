/**
 * session-export — whole-session serializers for local chat export (#636).
 *
 * Two formats:
 * - Markdown: a readable transcript. User/assistant turns, each tool call
 *   collapsed to one line (name + status, never the result payload),
 *   attachments listed one line each (kind + media type, never base64 data).
 * - JSON: the full structured messages (tool calls, activity stream,
 *   attachments, completion stats), minus transient live-streaming flags.
 *
 * Pure functions only — the native save dialog + file write live in
 * `save-session-export.ts`. Per-message copy stays in `message-copy.ts`.
 */

import type { ChatMessage } from '@/machines/streaming/types/message'
import type { ChatMessage as StoredMessage } from '@/stores/sessionStore'
import type { ActivityItem } from '@/components/chat/activity-types'
import type { ContentBlockParam } from '@/lib/sdk/content-blocks'

export type SessionExportFormat = 'markdown' | 'json'

export interface SessionExportMeta {
  title: string
  /** ms since epoch; defaults to now */
  exportedAt?: number
}

const EXTENSION: Record<SessionExportFormat, string> = { markdown: 'md', json: 'json' }

const ATTRIBUTION: Record<ChatMessage['role'], string> = { user: 'You', assistant: 'Orion' }

interface ToolLine {
  name: string
  status: string
}

/** Top-level tool calls for a message: live/DB toolUses first, else the persisted activity stream. */
function toolLines(msg: ChatMessage): ToolLine[] {
  if (msg.toolUses && msg.toolUses.length > 0) {
    return msg.toolUses.map((t) => ({ name: t.name, status: t.status }))
  }
  return (msg.activityStream ?? []).flatMap((item): ToolLine[] => {
    if (item.type === 'tool' && !item.parentSubagentId) return [{ name: item.name, status: item.status }]
    if (item.type === 'subagent') return [{ name: `Agent (${item.agentType})`, status: item.status }]
    return []
  })
}

function attachmentLine(block: ContentBlockParam): string | null {
  if (block.type === 'text') return null
  const mediaType = block.source.type === 'base64' ? block.source.media_type : block.source.url
  return `- Attachment: ${block.type} (${mediaType})`
}

/** Readable Markdown transcript of a whole session. */
export function sessionToMarkdown(messages: ChatMessage[], meta: SessionExportMeta): string {
  const out: string[] = [`# ${meta.title}`, '', `_Exported ${new Date(meta.exportedAt ?? Date.now()).toISOString()}_`]

  for (const msg of messages) {
    const text = msg.content?.trim() ?? ''
    const tools = toolLines(msg).map((t) => `- Tool: \`${t.name}\` (${t.status})`)
    const attachments = (msg.contentBlocks ?? []).map(attachmentLine).filter((l): l is string => l !== null)
    if (!text && tools.length === 0 && attachments.length === 0) continue

    out.push('', `## ${ATTRIBUTION[msg.role]}`, '')
    if (attachments.length > 0) out.push(...attachments, '')
    if (tools.length > 0) out.push(...tools, '')
    if (text) out.push(text, '')
    // Collapse the trailing blank so turns are separated by exactly one.
    if (out[out.length - 1] === '') out.pop()
  }

  return `${out.join('\n')}\n`
}

/** Full structured JSON of a whole session. */
export function sessionToJSON(messages: ChatMessage[], meta: SessionExportMeta): string {
  const cleaned = messages.map(({ isStreaming: _s, isThinking: _t, thinkingContent: _c, ...rest }) => rest)
  return JSON.stringify(
    {
      title: meta.title,
      exportedAt: new Date(meta.exportedAt ?? Date.now()).toISOString(),
      messages: cleaned,
    },
    null,
    2,
  )
}

/** Filesystem-safe default file name for the save dialog. */
export function sessionExportFileName(title: string, format: SessionExportFormat): string {
  const base = title
    .replace(/[^\p{L}\p{N}._ -]+/gu, ' ')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-{2,}/g, '-')
    .slice(0, 80)
  return `${base || 'chat-session'}.${EXTENSION[format]}`
}

function parseJsonArray<T>(raw: string | undefined): T[] | undefined {
  if (!raw) return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as T[]) : undefined
  } catch {
    return undefined
  }
}

/**
 * DB row (sessionStore ChatMessage, JSON-string columns) → UI ChatMessage.
 * Used to fold in older pages that the chat has not loaded yet, so an export
 * covers the whole session rather than only the visible window.
 */
export function storedMessageToChatMessage(msg: StoredMessage): ChatMessage {
  const calls = parseJsonArray<{ id: string; name: string; input?: unknown }>(msg.toolCalls)
  const results = parseJsonArray<{ toolId: string; result?: unknown; isError?: boolean }>(msg.toolResults) ?? []
  const resultMap = new Map(results.map((r) => [r.toolId, r]))
  const toolUses = calls?.map((tc) => {
    const result = resultMap.get(tc.id)
    return {
      id: tc.id,
      name: tc.name,
      status: result?.isError ? ('error' as const) : ('complete' as const),
      input: tc.input,
      result: result?.result,
      isError: result?.isError,
    }
  })

  return {
    id: msg.id,
    role: msg.role,
    content: msg.content,
    timestamp: msg.createdAt ? new Date(msg.createdAt).getTime() : 0,
    toolUses,
    activityStream: parseJsonArray<ActivityItem>(msg.activityStream),
    contentBlocks: parseJsonArray<ContentBlockParam>(msg.contentBlocks),
    inputTokens: msg.inputTokens,
    outputTokens: msg.outputTokens,
    costUsd: msg.costUsd,
    durationMs: msg.durationMs,
    stopReason: msg.stopReason,
  }
}

/**
 * Fold DB-stored history into the live chat messages so an export covers the
 * whole session. Only stored messages strictly OLDER than the first live
 * message (and not already present by id) are added — newer stored rows are
 * the same turns the live list already holds, possibly under client-side ids.
 */
export function mergeSessionHistory(stored: StoredMessage[], live: ChatMessage[]): ChatMessage[] {
  const liveIds = new Set(live.map((m) => m.id))
  const firstLive = live.length > 0 ? live[0].timestamp : Number.POSITIVE_INFINITY
  const seen = new Set<string>()
  const older = stored
    .map(storedMessageToChatMessage)
    .filter((m) => {
      if (liveIds.has(m.id) || seen.has(m.id) || m.timestamp >= firstLive) return false
      seen.add(m.id)
      return true
    })
    .sort((a, b) => a.timestamp - b.timestamp)
  return [...older, ...live]
}
