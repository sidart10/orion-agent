/**
 * Continuity Extractor Tests (IMPL-001)
 *
 * Covers:
 * - extractFromTranscript returns empty/null fields for empty input (no throw).
 * - Decisions: 'decided', 'we will', 'agreed to', 'DECISION:' markers picked up.
 * - Pending actions: 'TODO:', 'next:', 'follow-up:', '[ ]' checklist items picked up.
 * - Open questions: trailing '?' from user turns and 'QUESTION:' markers picked up.
 * - User directives: 'must', "don't", 'always', 'never' from user turns.
 * - Tool results mapped to filesTouched / artifacts / verification.
 * - Conservative — does not invent false positives from arbitrary prose.
 */

import { describe, it, expect } from 'vitest'

import { extractFromTranscript } from '../../../../src-tauri/sidecar/continuity/extractors.mjs'

describe('continuity extractors: empty/malformed input', () => {
  it('returns empty fields for null input', () => {
    const r = extractFromTranscript(null as any)
    expect(r.decisions).toEqual([])
    expect(r.pendingActions).toEqual([])
    expect(r.openQuestions).toEqual([])
    expect(r.userDirectives).toEqual([])
    expect(r.filesTouched).toEqual([])
    expect(r.artifacts).toEqual([])
    expect(r.verification).toEqual([])
    expect(r.compactSummaries).toEqual([])
    expect(r.recentExchange).toEqual([])
    expect(r.currentObjective).toBeNull()
  })

  it('returns empty fields for an empty array', () => {
    const r = extractFromTranscript([])
    expect(r.decisions).toEqual([])
  })

  it('does not throw on malformed turns', () => {
    const r = extractFromTranscript([
      null as any,
      'not a turn' as any,
      { role: 'user' },
      { role: 'assistant', content: null },
      { content: 'orphan' },
    ])
    expect(Array.isArray(r.decisions)).toBe(true)
  })
})

describe('continuity extractors: decisions', () => {
  it('picks up "DECISION:" markers', () => {
    const r = extractFromTranscript([
      { role: 'assistant', content: 'DECISION: use file-backed continuity' },
    ])
    expect(r.decisions).toHaveLength(1)
    expect(r.decisions[0].text.toLowerCase()).toContain('file-backed continuity')
  })

  it('picks up imperative "we will" / "decided" / "agreed to" from any role', () => {
    const r = extractFromTranscript([
      { role: 'assistant', content: 'We will ship continuity behind a feature flag.' },
      { role: 'user', content: "We decided to use rename-into-place." },
      { role: 'assistant', content: 'Agreed to keep legacy fallback during migration.' },
    ])
    expect(r.decisions.length).toBeGreaterThanOrEqual(3)
    expect(r.decisions.some(d => d.text.toLowerCase().includes('feature flag'))).toBe(true)
    expect(r.decisions.some(d => d.text.toLowerCase().includes('rename-into-place'))).toBe(true)
    expect(r.decisions.some(d => d.text.toLowerCase().includes('legacy fallback'))).toBe(true)
  })

  it('does NOT flag arbitrary prose as a decision', () => {
    const r = extractFromTranscript([
      { role: 'assistant', content: 'Here is some background.' },
    ])
    expect(r.decisions).toEqual([])
  })
})

describe('continuity extractors: pending actions', () => {
  it('picks up "TODO:", "next:", and "follow-up:" markers', () => {
    const r = extractFromTranscript([
      { role: 'assistant', content: 'TODO: wire deleteContinuity into cleanup' },
      { role: 'assistant', content: 'Next: persist PostCompact summaries.' },
      { role: 'assistant', content: 'Follow-up: validate retention defaults.' },
    ])
    expect(r.pendingActions.length).toBeGreaterThanOrEqual(3)
  })

  it('picks up unchecked checklist items "- [ ] ..."', () => {
    const r = extractFromTranscript([
      { role: 'assistant', content: '- [ ] Verify Node 22 enforcement\n- [x] done item\n- [ ] write extractor tests' },
    ])
    expect(r.pendingActions.length).toBeGreaterThanOrEqual(2)
    expect(r.pendingActions.some(a => a.text.toLowerCase().includes('node 22'))).toBe(true)
    expect(r.pendingActions.some(a => a.text.toLowerCase().includes('extractor tests'))).toBe(true)
    expect(r.pendingActions.some(a => a.text.toLowerCase().includes('done item'))).toBe(false)
  })
})

describe('continuity extractors: open questions', () => {
  it('picks up "QUESTION:" markers from any role', () => {
    const r = extractFromTranscript([
      { role: 'assistant', content: 'QUESTION: should subagents inherit retention defaults?' },
    ])
    expect(r.openQuestions).toHaveLength(1)
    expect(r.openQuestions[0].text.toLowerCase()).toContain('retention')
  })

  it('picks up user lines that end with "?"', () => {
    const r = extractFromTranscript([
      { role: 'user', content: 'Where should compact events live?' },
      { role: 'assistant', content: 'They live in compact-events/ — not a question.' },
    ])
    expect(r.openQuestions.length).toBeGreaterThanOrEqual(1)
    expect(r.openQuestions[0].text.toLowerCase()).toContain('compact events')
  })

  it('does not flag assistant statements as questions', () => {
    const r = extractFromTranscript([
      { role: 'assistant', content: 'We will store under appData.' },
    ])
    expect(r.openQuestions).toEqual([])
  })
})

describe('continuity extractors: user directives', () => {
  it('picks up imperative user turns with must/never/always/don\'t', () => {
    const r = extractFromTranscript([
      { role: 'user', content: 'Never write to the repo.' },
      { role: 'user', content: 'You must keep legacy fallback.' },
      { role: 'user', content: "Don't change the IPC payload." },
      { role: 'user', content: 'Always use Node 22.' },
    ])
    expect(r.userDirectives.length).toBeGreaterThanOrEqual(4)
  })

  it('ignores directive-shaped lines from assistant turns', () => {
    const r = extractFromTranscript([
      { role: 'assistant', content: 'Never panic — but I am an assistant.' },
    ])
    expect(r.userDirectives).toEqual([])
  })
})

describe('continuity extractors: tool results → filesTouched / artifacts / verification', () => {
  it('maps Read/Edit/Write tool inputs to filesTouched', () => {
    const r = extractFromTranscript([
      {
        role: 'assistant',
        content: '',
        tools: [
          { name: 'Read', input: { file_path: '/repo/src/a.ts' }, result: 'ok', isError: false },
          { name: 'Edit', input: { file_path: '/repo/src/a.ts' }, result: 'ok', isError: false },
          { name: 'Write', input: { file_path: '/repo/src/b.ts' }, result: 'ok', isError: false },
        ],
      },
    ])
    expect(r.filesTouched.length).toBe(2)
    const a = r.filesTouched.find(f => f.path === '/repo/src/a.ts')
    const b = r.filesTouched.find(f => f.path === '/repo/src/b.ts')
    expect(a).toBeDefined()
    expect(a!.operations.sort()).toEqual(['edit', 'read'])
    expect(b!.operations).toEqual(['write'])
  })

  it('maps Bash tool calls that look like verification commands into verification[]', () => {
    const r = extractFromTranscript([
      {
        role: 'assistant',
        content: '',
        tools: [
          { name: 'Bash', input: { command: 'npx vitest run tests/unit/sidecar/continuity' }, result: 'pass', isError: false },
          { name: 'Bash', input: { command: 'ls' }, result: 'ok', isError: false },
        ],
      },
    ])
    expect(r.verification.length).toBeGreaterThanOrEqual(1)
    expect(r.verification[0].command.toLowerCase()).toContain('vitest')
    expect(r.verification[0].status).toBe('passed')
  })

  it('marks failed bash tool calls with status "failed"', () => {
    const r = extractFromTranscript([
      {
        role: 'assistant',
        content: '',
        tools: [
          { name: 'Bash', input: { command: 'npx vitest run tests/foo.spec.ts' }, result: 'boom', isError: true },
        ],
      },
    ])
    expect(r.verification[0].status).toBe('failed')
  })

  it('returns recentExchange entries with role/content/ts for valid turns', () => {
    const r = extractFromTranscript([
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi', timestamp: 1700000000000 },
    ])
    expect(r.recentExchange).toHaveLength(2)
    expect(r.recentExchange[0].role).toBe('user')
    expect(r.recentExchange[0].content).toBe('hello')
    expect(typeof r.recentExchange[0].ts).toBe('string')
  })
})
