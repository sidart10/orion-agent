import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn() }))

import { save } from '@tauri-apps/plugin-dialog'
import { writeTextFile } from '@tauri-apps/plugin-fs'
import { invoke } from '@tauri-apps/api/core'
import { saveSessionExport, loadOlderStoredMessages } from '@/lib/chat/save-session-export'
import type { ChatMessage } from '@/machines/streaming/types/message'

const messages: ChatMessage[] = [
  { id: 'u1', role: 'user', content: 'hello', timestamp: 0 },
  { id: 'a1', role: 'assistant', content: 'hi there', timestamp: 1 },
]

describe('saveSessionExport', () => {
  beforeEach(() => {
    vi.mocked(save).mockReset()
    vi.mocked(writeTextFile).mockClear()
  })

  it('offers a format-specific default file name and writes the Markdown transcript to the chosen path', async () => {
    vi.mocked(save).mockResolvedValue('/Users/me/Downloads/My-chat.md')

    const written = await saveSessionExport(messages, 'My chat', 'markdown')

    expect(written).toBe('/Users/me/Downloads/My-chat.md')
    expect(vi.mocked(save).mock.calls[0][0]).toMatchObject({
      defaultPath: 'My-chat.md',
      filters: [{ extensions: ['md'] }],
    })
    const [path, content] = vi.mocked(writeTextFile).mock.calls[0]
    expect(path).toBe('/Users/me/Downloads/My-chat.md')
    expect(content).toContain('# My chat')
    expect(content).toContain('hi there')
  })

  it('writes parseable JSON for the JSON format', async () => {
    vi.mocked(save).mockResolvedValue('/tmp/My-chat.json')

    await saveSessionExport(messages, 'My chat', 'json')

    expect(vi.mocked(save).mock.calls[0][0]).toMatchObject({ defaultPath: 'My-chat.json' })
    const content = vi.mocked(writeTextFile).mock.calls[0][1] as string
    expect(JSON.parse(content).messages.map((m: ChatMessage) => m.id)).toEqual(['u1', 'a1'])
  })

  it('writes nothing and resolves null when the user cancels the dialog', async () => {
    vi.mocked(save).mockResolvedValue(null)

    expect(await saveSessionExport(messages, 'My chat', 'markdown')).toBeNull()
    expect(writeTextFile).not.toHaveBeenCalled()
  })
})

describe('loadOlderStoredMessages', () => {
  const row = (id: string, createdAt: string) => ({ id, role: 'user' as const, content: id, createdAt })

  beforeEach(() => {
    vi.mocked(invoke).mockReset()
  })

  it('pages backwards until a short page and returns every older message oldest-first', async () => {
    const fullPage = Array.from({ length: 200 }, (_, i) => row(`p2-${i}`, `2026-01-02T00:00:${String(i % 60).padStart(2, '0')}Z`))
    fullPage[0] = row('p2-0', '2026-01-02T00:00:00Z')
    vi.mocked(invoke)
      .mockResolvedValueOnce(fullPage)
      .mockResolvedValueOnce([row('p1-0', '2026-01-01T00:00:00Z')])

    const all = await loadOlderStoredMessages('c1', '2026-01-03T00:00:00Z')

    expect(all).toHaveLength(201)
    expect(all[0].id).toBe('p1-0')
    expect(all[1].id).toBe('p2-0')
    expect(vi.mocked(invoke).mock.calls[0]).toEqual([
      'load_older_messages',
      { conversationId: 'c1', beforeDate: '2026-01-03T00:00:00Z', limit: 200 },
    ])
    // Second page continues from the oldest row of the first page.
    expect(vi.mocked(invoke).mock.calls[1][1]).toMatchObject({ beforeDate: '2026-01-02T00:00:00Z' })
  })

  it('returns nothing when there is no older history', async () => {
    vi.mocked(invoke).mockResolvedValueOnce([])
    expect(await loadOlderStoredMessages('c1', '2026-01-03T00:00:00Z')).toEqual([])
    expect(invoke).toHaveBeenCalledTimes(1)
  })
})
