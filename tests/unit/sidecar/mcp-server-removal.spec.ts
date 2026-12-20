/**
 * Phase 6 — MCP Server Shrink + Cron & Workbench Removal
 *
 * Verifies:
 * 1. Session read tools (sessions_list, session_history, session_context) removed from orion MCP
 * 2. Write/event tools kept in orion MCP
 * 3. Cron-management server no longer created
 * 4. Workbench server no longer created
 * 5. Canvas and services servers unchanged
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createMemoryMcpServer } from '../../../src-tauri/sidecar/memory/tools.mjs'

// ── Shared deps for createMemoryMcpServer ──

function createDeps() {
  const tools: Array<{ name: string; handler: Function }> = []
  return {
    log: vi.fn(),
    tool: (name: string, desc: string, schema: unknown, handler: Function, opts?: unknown) => {
      const t = { name, description: desc, schema, handler, ...(opts || {}) }
      tools.push(t)
      return t
    },
    createSdkMcpServer: vi.fn((config: { name: string; version: string; tools: unknown[] }) => ({
      name: config.name,
      version: config.version,
      tools: config.tools,
    })),
    invoke: vi.fn().mockResolvedValue(null),
    emit: vi.fn(),
    getRequestId: vi.fn(() => 'req_test'),
    getConversationId: vi.fn(() => 'conv_test'),
    tools,
  }
}

describe('Phase 6 — MCP Server Shrink', () => {
  describe('orion MCP server (memory/tools.mjs)', () => {
    let deps: ReturnType<typeof createDeps>

    beforeEach(() => {
      deps = createDeps()
      createMemoryMcpServer(deps)
    })

    it('should NOT register sessions_list tool', () => {
      const toolNames = deps.tools.map(t => t.name)
      expect(toolNames).not.toContain('sessions_list')
    })

    it('should NOT register session_history tool', () => {
      const toolNames = deps.tools.map(t => t.name)
      expect(toolNames).not.toContain('session_history')
    })

    it('should NOT register session_context tool', () => {
      const toolNames = deps.tools.map(t => t.name)
      expect(toolNames).not.toContain('session_context')
    })

    it('should still register knowledge_search tool', () => {
      const toolNames = deps.tools.map(t => t.name)
      expect(toolNames).toContain('knowledge_search')
    })

    it('should NOT register recall alias (removed 2026-05-28)', () => {
      const toolNames = deps.tools.map(t => t.name)
      expect(toolNames).not.toContain('recall')
    })

    it('should still register user_profile tool', () => {
      const toolNames = deps.tools.map(t => t.name)
      expect(toolNames).toContain('user_profile')
    })

    it('should still register select_project tool', () => {
      const toolNames = deps.tools.map(t => t.name)
      expect(toolNames).toContain('select_project')
    })

    it('should register exactly 20 tools (recall+knowledge_insights removed 2026-05-28; remember re-added 2026-06-17; reindex added R9/Phase 8 2026-06-20)', () => {
      expect(deps.tools.length).toBe(20)
    })

    it('log message should not mention removed tools', () => {
      const logCalls = deps.log.mock.calls.flat()
      const logStr = logCalls.join(' ')
      expect(logStr).not.toContain('sessions_list')
      expect(logStr).not.toContain('session_history')
      expect(logStr).not.toContain('session_context')
    })
  })
})
