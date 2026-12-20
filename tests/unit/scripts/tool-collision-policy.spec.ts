import { describe, expect, it } from 'vitest'
import {
  assertNoUnexpectedPiMcpCollisions,
  derivePiMcpCollisions,
} from '../../../scripts/lib/tool-collision-policy.mjs'

describe('tool collision policy', () => {
  it('derives Pi-core/MCP base-name collisions from source surfaces', () => {
    const collisions = derivePiMcpCollisions({
      piToolNames: ['knowledge_search', 'spawn_subagent'],
      internalServers: [
        { key: 'orion', tools: [{ name: 'knowledge_search' }] },
        { key: 'canvas', tools: [{ name: 'canvas' }] },
      ],
    })

    expect(collisions).toEqual([{ name: 'knowledge_search', server: 'orion' }])
  })

  it('fails for a new collision unless it is explicitly allowed', () => {
    const collisions = [
      { name: 'knowledge_search', server: 'orion' },
      { name: 'second_collision', server: 'orion-tools' },
    ]

    expect(() => assertNoUnexpectedPiMcpCollisions(collisions)).toThrow(
      'second_collision',
    )
  })
})
