import { describe, it, expect } from 'vitest'
import {
  sessionToMarkdown,
  sessionToJSON,
  sessionExportFileName,
  storedMessageToChatMessage,
  mergeSessionHistory,
} from '@/lib/chat/session-export'
import type { ChatMessage } from '@/machines/streaming/types/message'

const T0 = Date.UTC(2026, 10, 23, 9, 30, 0)

function userMsg(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return { id: 'u1', role: 'user', content: 'Summarize the attached report', timestamp: T0, ...overrides }
}

function agentMsg(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return { id: 'a1', role: 'assistant', content: 'Here is the summary.', timestamp: T0 + 1000, ...overrides }
}

const pdfBlock = {
  type: 'document' as const,
  source: { type: 'base64' as const, media_type: 'application/pdf', data: 'JVBERi0xLjQK' },
}
const imageBlock = {
  type: 'image' as const,
  source: { type: 'base64' as const, media_type: 'image/png', data: 'iVBORw0KGgo=' },
}

describe('sessionToMarkdown', () => {
  it('renders a titled transcript with attributed user and assistant turns in order', () => {
    const md = sessionToMarkdown([userMsg(), agentMsg()], { title: 'Quarterly report' })

    expect(md.startsWith('# Quarterly report\n')).toBe(true)
    const you = md.indexOf('## You')
    const orion = md.indexOf('## Orion')
    expect(you).toBeGreaterThan(-1)
    expect(orion).toBeGreaterThan(you)
    expect(md.slice(you, orion)).toContain('Summarize the attached report')
    expect(md.slice(orion)).toContain('Here is the summary.')
  })

  it('collapses each tool call to a single line with its name and status, without the result payload', () => {
    const md = sessionToMarkdown(
      [
        agentMsg({
          toolUses: [
            { id: 't1', name: 'Read', status: 'complete', input: { file_path: '/a.md' }, result: 'SECRET FILE BODY\nline 2' },
            { id: 't2', name: 'Bash', status: 'error', input: { command: 'ls' }, isError: true },
          ],
        }),
      ],
      { title: 'Tools' },
    )

    const toolLines = md.split('\n').filter((l) => l.startsWith('- Tool:'))
    expect(toolLines).toHaveLength(2)
    expect(toolLines[0]).toContain('Read')
    expect(toolLines[0]).toContain('complete')
    expect(toolLines[1]).toContain('Bash')
    expect(toolLines[1]).toContain('error')
    expect(md).not.toContain('SECRET FILE BODY')
  })

  it('falls back to tool items in the persisted activity stream when toolUses is absent', () => {
    const md = sessionToMarkdown(
      [
        agentMsg({
          activityStream: [
            { id: 'x1', type: 'thinking', timestamp: T0, content: 'hmm' },
            { id: 'x2', type: 'tool', timestamp: T0, name: 'WebSearch', status: 'complete' },
            { id: 'x3', type: 'tool', timestamp: T0, name: 'Nested', status: 'complete', parentSubagentId: 's1' },
            { id: 'x4', type: 'text', timestamp: T0, content: 'Here is the summary.' },
          ],
        }),
      ],
      { title: 'Stream' },
    )

    const toolLines = md.split('\n').filter((l) => l.startsWith('- Tool:'))
    expect(toolLines).toHaveLength(1)
    expect(toolLines[0]).toContain('WebSearch')
    expect(md).not.toContain('hmm')
  })

  it('lists attachments one line each by kind and media type, never inlining base64 data', () => {
    const md = sessionToMarkdown(
      [userMsg({ contentBlocks: [pdfBlock, imageBlock, { type: 'text', text: 'Summarize the attached report' }] })],
      { title: 'Attachments' },
    )

    const attachmentLines = md.split('\n').filter((l) => l.startsWith('- Attachment:'))
    expect(attachmentLines).toHaveLength(2)
    expect(attachmentLines[0]).toContain('document')
    expect(attachmentLines[0]).toContain('application/pdf')
    expect(attachmentLines[1]).toContain('image')
    expect(attachmentLines[1]).toContain('image/png')
    expect(md).not.toContain('JVBERi0xLjQK')
    expect(md).not.toContain('iVBORw0KGgo=')
  })

  it('skips empty assistant turns that carry no text, tools or attachments', () => {
    const md = sessionToMarkdown([userMsg(), agentMsg({ content: '   ' })], { title: 'Empty' })
    expect(md).not.toContain('## Orion')
  })
})

describe('sessionToJSON', () => {
  it('emits the full structured messages, including tool calls and attachments', () => {
    const toolUses = [{ id: 't1', name: 'Read', status: 'complete' as const, input: { file_path: '/a.md' }, result: 'body' }]
    const messages = [userMsg({ contentBlocks: [pdfBlock] }), agentMsg({ toolUses })]

    const parsed = JSON.parse(sessionToJSON(messages, { title: 'Quarterly report', exportedAt: T0 }))

    expect(parsed.title).toBe('Quarterly report')
    expect(parsed.exportedAt).toBe(new Date(T0).toISOString())
    expect(parsed.messages).toHaveLength(2)
    expect(parsed.messages[0]).toMatchObject({ id: 'u1', role: 'user', content: 'Summarize the attached report' })
    expect(parsed.messages[0].contentBlocks).toEqual([pdfBlock])
    expect(parsed.messages[1].toolUses).toEqual(toolUses)
  })

  it('drops transient live-streaming flags', () => {
    const parsed = JSON.parse(
      sessionToJSON([agentMsg({ isStreaming: true, isThinking: true, thinkingContent: 'partial' })], { title: 't' }),
    )
    expect(parsed.messages[0]).not.toHaveProperty('isStreaming')
    expect(parsed.messages[0]).not.toHaveProperty('isThinking')
    expect(parsed.messages[0]).not.toHaveProperty('thinkingContent')
  })
})

describe('sessionExportFileName', () => {
  it('builds a filesystem-safe name with the right extension', () => {
    expect(sessionExportFileName('Plan: Q4 / launch?', 'markdown')).toBe('Plan-Q4-launch.md')
    expect(sessionExportFileName('Plan: Q4 / launch?', 'json')).toBe('Plan-Q4-launch.json')
  })

  it('falls back to a default name when the title has no usable characters', () => {
    expect(sessionExportFileName('  ///  ', 'markdown')).toBe('chat-session.md')
  })
})

describe('storedMessageToChatMessage', () => {
  it('parses the DB JSON columns into tool calls, activity stream and attachments', () => {
    const msg = storedMessageToChatMessage({
      id: 'm1',
      role: 'assistant',
      content: 'done',
      createdAt: new Date(T0).toISOString(),
      toolCalls: JSON.stringify([{ id: 't1', name: 'Read', input: { file_path: '/a' } }]),
      toolResults: JSON.stringify([{ toolId: 't1', result: 'ok', isError: false }]),
      activityStream: JSON.stringify([{ id: 'x', type: 'tool', timestamp: T0, name: 'Read', status: 'complete' }]),
      contentBlocks: JSON.stringify([imageBlock]),
      costUsd: 0.01,
    })

    expect(msg).toMatchObject({ id: 'm1', role: 'assistant', content: 'done', timestamp: T0, costUsd: 0.01 })
    expect(msg.toolUses).toEqual([
      { id: 't1', name: 'Read', status: 'complete', input: { file_path: '/a' }, result: 'ok', isError: false },
    ])
    expect(msg.activityStream).toHaveLength(1)
    expect(msg.contentBlocks).toEqual([imageBlock])
  })

  it('tolerates malformed JSON columns', () => {
    const msg = storedMessageToChatMessage({
      id: 'm2',
      role: 'user',
      content: 'hi',
      createdAt: new Date(T0).toISOString(),
      toolCalls: '{not json',
      contentBlocks: 'nope',
    })
    expect(msg).toMatchObject({ id: 'm2', role: 'user', content: 'hi' })
    expect(msg.toolUses).toBeUndefined()
    expect(msg.contentBlocks).toBeUndefined()
  })
})

describe('mergeSessionHistory', () => {
  const stored = (id: string, offsetMs: number) => ({
    id,
    role: 'user' as const,
    content: id,
    createdAt: new Date(T0 + offsetMs).toISOString(),
  })

  it('prepends older stored pages in chronological order ahead of the live messages', () => {
    const live = [userMsg({ id: 'l1', timestamp: T0 + 10_000 }), agentMsg({ id: 'l2', timestamp: T0 + 11_000 })]
    const merged = mergeSessionHistory([stored('o2', 2000), stored('o1', 1000)], live)
    expect(merged.map((m) => m.id)).toEqual(['o1', 'o2', 'l1', 'l2'])
  })

  it('never duplicates turns the live list already holds, by id or by being at/after the first live message', () => {
    const live = [userMsg({ id: 'l1', timestamp: T0 + 10_000 })]
    const merged = mergeSessionHistory(
      [stored('o1', 1000), stored('o1', 1000), stored('l1', 10_000), stored('db-id-of-live', 10_000)],
      live,
    )
    expect(merged.map((m) => m.id)).toEqual(['o1', 'l1'])
  })
})
