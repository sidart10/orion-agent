/**
 * message-copy — per-message copy serializers for the message actions menu
 * (TASK-002, chat-v3 chunk-2 chat-copy-export panels 01/02).
 *
 * v1 serializes the message TEXT. Richer structured copy (tool-call headers,
 * thinking blocks, tool_uses) needs the structured ActivityItem[] rather than
 * the rendered text and is deferred to v2 (it also overlaps the T4 export
 * subsystem). Plain-text copy stays the default (CopyButton, unchanged).
 */

export type MessageRole = 'user' | 'assistant'

const ATTRIBUTION: Record<MessageRole, string> = { user: 'You', assistant: 'Orion' }

/** Role-attributed markdown — useful when pasting a message into a doc. */
export function messageToMarkdown(text: string, role: MessageRole): string {
  return `**${ATTRIBUTION[role]}:**\n\n${text}`
}

/** Minimal structured JSON for the message. */
export function messageToJSON(text: string, role: MessageRole): string {
  return JSON.stringify({ role, content: text }, null, 2)
}
