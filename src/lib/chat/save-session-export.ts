/**
 * save-session-export — write a whole-session export to a user-chosen local
 * file via the native save dialog (#636). Local only: no network, no share link.
 */

import { save } from '@tauri-apps/plugin-dialog'
import { writeTextFile } from '@tauri-apps/plugin-fs'
import { invoke } from '@tauri-apps/api/core'
import type { ChatMessage as StoredMessage } from '@/stores/sessionStore'
import type { ChatMessage } from '@/machines/streaming/types/message'
import {
  sessionExportFileName,
  sessionToJSON,
  sessionToMarkdown,
  type SessionExportFormat,
} from './session-export'

const FILTER: Record<SessionExportFormat, { name: string; extensions: string[] }> = {
  markdown: { name: 'Markdown', extensions: ['md'] },
  json: { name: 'JSON', extensions: ['json'] },
}

/**
 * Ask the user where to save, then write the serialized session there.
 * Resolves to the written path, or `null` if the user cancelled the dialog.
 */
export async function saveSessionExport(
  messages: ChatMessage[],
  title: string,
  format: SessionExportFormat,
): Promise<string | null> {
  const path = await save({
    title: 'Export chat session',
    defaultPath: sessionExportFileName(title, format),
    filters: [FILTER[format]],
  })
  if (!path) return null

  const content = format === 'markdown' ? sessionToMarkdown(messages, { title }) : sessionToJSON(messages, { title })
  await writeTextFile(path, content)
  return path
}

const OLDER_PAGE_SIZE = 200
/** Hard stop so a misbehaving backend can never spin this forever. */
const MAX_OLDER_PAGES = 500

/**
 * Page through every stored message older than `beforeDate` (the chat only
 * loads the newest 50 on restore). Returned oldest-first.
 */
export async function loadOlderStoredMessages(conversationId: string, beforeDate: string): Promise<StoredMessage[]> {
  const pages: StoredMessage[][] = []
  let cursor = beforeDate
  for (let i = 0; i < MAX_OLDER_PAGES; i++) {
    const page = await invoke<StoredMessage[]>('load_older_messages', {
      conversationId,
      beforeDate: cursor,
      limit: OLDER_PAGE_SIZE,
    })
    if (page.length === 0) break
    pages.unshift(page)
    if (page.length < OLDER_PAGE_SIZE) break
    cursor = page[0].createdAt
  }
  return pages.flat()
}
