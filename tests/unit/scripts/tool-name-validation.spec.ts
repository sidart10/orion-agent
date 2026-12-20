import { describe, expect, it } from 'vitest'
import {
  extractDeclaredToolRefs,
  validateToolRefs,
} from '../../../scripts/lib/tool-name-validation.mjs'

// Spec 9 Task 13 shape: Pi-only, so PRESENCE is the availability signal and
// the claude/pi booleans are gone. MultiEdit is deliberately ABSENT — it is one
// of the eight former Claude built-ins that resolve on nothing.
const manifest = {
  tools: {
    knowledge_search: { piProxyOnly: false },
    query_para: { piProxyOnly: true },
    Read: { piProxyOnly: false },
    AskUserQuestion: { piProxyOnly: false },
  },
}

describe('tool-name validation', () => {
  it('rejects prefixed MCP tool declarations', () => {
    const result = validateToolRefs(['mcp__orion__knowledge_search'], manifest)
    expect(result.errors.map((error) => error.token)).toContain(
      'mcp__orion__knowledge_search',
    )
  })

  it('rejects bare declarations missing from the manifest', () => {
    const result = validateToolRefs(['not_a_tool'], manifest)
    expect(result.errors).toEqual([
      expect.objectContaining({
        token: 'not_a_tool',
        reason: expect.stringContaining('does not resolve on the Pi runtime'),
      }),
    ])
  })

  it('rejects a former Claude-only built-in (absent from the manifest)', () => {
    const result = validateToolRefs(['MultiEdit'], manifest)
    expect(result.errors).toEqual([
      expect.objectContaining({
        token: 'MultiEdit',
        reason: expect.stringContaining('does not resolve on the Pi runtime'),
      }),
    ])
  })

  it('passes declarations that resolve on the Pi runtime', () => {
    const result = validateToolRefs(['knowledge_search', 'AskUserQuestion'], manifest)
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
  })

  it('warns, but does not fail, for OpenAI-Pi proxy-only tools', () => {
    const result = validateToolRefs(['query_para'], manifest)
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([
      expect.objectContaining({
        token: 'query_para',
        reason: expect.stringContaining('proxy'),
      }),
    ])
  })

  it('extracts declarations from skill frontmatter and agent config YAML', () => {
    const skillMd = [
      '---',
      'name: sample',
      'allowed-tools: [Read(*), knowledge_search, skill:media-generation]',
      '---',
      '',
      'tools: [not_a_declaration]',
    ].join('\n')
    expect(extractDeclaredToolRefs(skillMd, { filePath: 'SKILL.md' })).toEqual([
      { token: 'Read', line: 3 },
      { token: 'knowledge_search', line: 3 },
    ])

    const config = [
      'name: sample',
      'tools:',
      '  - Read',
      '  - query_para',
      '  - skill:media-generation',
    ].join('\n')
    expect(extractDeclaredToolRefs(config, { filePath: 'config.yaml' })).toEqual([
      { token: 'Read', line: 3 },
      { token: 'query_para', line: 4 },
    ])
  })
})
