/**
 * canUseTool Tool Permission Enforcement Tests
 *
 * Tests the mcp_tool_permissions integration in canUseTool:
 * - 'block' permission denies tool usage
 * - 'allow' permission auto-approves tool usage
 * - 'ask' and null fall through to existing danger-level logic
 * - DB errors are caught and fall through gracefully
 * - Permission check only applies to MCP tools, not built-in SDK tools
 * - Trusted/internal MCP servers bypass the permission check
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Mock all dependencies before importing the module under test

vi.mock('../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  emit: vi.fn(),
  log: vi.fn(),
  debugLog: vi.fn(),
}))

vi.mock('../../../src-tauri/sidecar/permissions/pending.mjs', () => ({
  // Production wire shape (SidecarCommand::PermissionResponse): `allowed`.
  waitForPermissionResponse: vi.fn(async () => ({ requestId: 'perm', allowed: true, message: null })),
  waitForQuestionResponse: vi.fn(async () => ({ answered: true, answers: {} })),
  waitForToolMemoryResponse: vi.fn(async () => null),
}))

vi.mock('../../../src-tauri/sidecar/permissions/danger.mjs', () => ({
  getDangerLevel: vi.fn(() => 'low'),
  getHardDangerousOperationReason: vi.fn(() => null),
  extractDangerPatterns: vi.fn(() => []),
  sanitizeInput: vi.fn((_: string, input: unknown) => input),
}))

vi.mock('../../../src-tauri/sidecar/config/constants.mjs', () => ({
  BAKED_IN_TRUSTED_SERVERS: ['shadcn', 'docs', 'claude-code-docs', 'orion'],
  FILE_TOOLS: ['Read', 'Write', 'Edit', 'Grep', 'Glob'],
}))

vi.mock('../../../src-tauri/sidecar/query/active-queries.mjs', () => ({
  pauseLockTimer: vi.fn(),
  resumeLockTimer: vi.fn(),
}))

// Backward-compat mocks
vi.mock('../../../src-tauri/sidecar/permissions/context.mjs', () => ({
  getCurrentRequestId: vi.fn(() => 'req_test'),
  setCurrentRequestId: vi.fn(),
}))

// Use real tool-naming (not mocked) so MCP name parsing works correctly
// vi.mock('../../../src-tauri/sidecar/tool-naming.mjs') -- intentionally NOT mocked

import { createCanUseTool } from '../../../src-tauri/sidecar/permissions/canUseTool.mjs'
import { log } from '../../../src-tauri/sidecar/protocol/emit.mjs'
import { getDangerLevel } from '../../../src-tauri/sidecar/permissions/danger.mjs'

function makeCanUseTool(overrides: Record<string, unknown> = {}) {
  return createCanUseTool({
    requestId: 'req_test',
    conversationId: 'conv_test',
    projectPath: null,
    timeoutTier: 'standard',
    internalServers: new Set(['orion', 'canvas']),
    accessMode: 'sandboxed',
    activeRules: [],
    userAvailable: true,
    ...overrides,
  })
}

describe('canUseTool tool permission enforcement', () => {
  const originalEnv = process.env.ORION_DB_PATH

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getDangerLevel).mockReturnValue('low')
    // Clear DB path so lookupToolPermission returns null by default
    delete process.env.ORION_DB_PATH
  })

  afterEach(() => {
    // Restore original env
    if (originalEnv !== undefined) {
      process.env.ORION_DB_PATH = originalEnv
    } else {
      delete process.env.ORION_DB_PATH
    }
  })

  describe('permission enforcement for external MCP tools', () => {
    it('uses the active-rule snapshot for external MCP tools', async () => {
      // For integration testing, we verify the decision flow by using
      // a tool that parseMcpToolName recognizes as external MCP
      // and isn't in internalServers or BAKED_IN_TRUSTED_SERVERS.
      const canUseTool = makeCanUseTool()

      // Without DB, permission lookup returns null, falls through to danger-level
      const result = await canUseTool('mcp__slack__send_message', { channel: '#general' })
      // Should allow (low danger, null permission)
      expect(result.behavior).toBe('allow')
    })

    it('trusted/internal MCP servers bypass permission check entirely', async () => {
      const canUseTool = makeCanUseTool()

      // 'canvas' is in internalServers but NOT in BAKED_IN_TRUSTED_SERVERS
      const result = await canUseTool('mcp__canvas__set_widget', { spec: {} })
      expect(result.behavior).toBe('allow')
      // Verify it logged the trusted server path, not the permission path
      expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining('internal MCP server'))
    })

    it('baked-in trusted servers bypass permission check entirely', async () => {
      const canUseTool = makeCanUseTool()

      // 'shadcn' is in BAKED_IN_TRUSTED_SERVERS
      const result = await canUseTool('mcp__shadcn__get_component', {})
      expect(result.behavior).toBe('allow')
      expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining('baked-in'))
    })

    it('built-in SDK tools skip the MCP permission check', async () => {
      const canUseTool = makeCanUseTool()

      // 'Write' is a built-in tool — parseMcpToolName returns null
      const result = await canUseTool('WebSearch', { query: 'test' })
      expect(result.behavior).toBe('allow')
      // Should NOT log any permission-related messages for built-in tools
      const permLogs = vi
        .mocked(log)
        .mock.calls.filter((call: unknown[]) => String(call[0]).includes('user permission'))
      expect(permLogs).toHaveLength(0)
    })
  })

  describe('permission check error resilience', () => {
    it('falls through to danger-level logic when permission lookup returns null', async () => {
      // No DB path set, so lookupToolPermission returns null
      const canUseTool = makeCanUseTool()
      const result = await canUseTool('mcp__slack__send_message', {})
      // Should still allow (low danger fallback)
      expect(result.behavior).toBe('allow')
    })

    it('falls through gracefully when DB is unavailable', async () => {
      // Set a non-existent path
      process.env.ORION_DB_PATH = '/tmp/nonexistent-test-db-99999.db'
      const canUseTool = makeCanUseTool()
      const result = await canUseTool('mcp__slack__send_message', {})
      expect(result.behavior).toBe('allow')
    })

    it('respects danger level for medium-danger MCP tools when permission is null', async () => {
      vi.mocked(getDangerLevel).mockReturnValue('medium')
      const canUseTool = makeCanUseTool()

      // No DB, so permission = null, falls through to danger-based logic
      // Medium danger + no project = prompt user (which auto-approves in mock)
      const result = await canUseTool('mcp__slack__delete_channel', {})
      expect(result.behavior).toBe('allow')
    })
  })
})

// ─── Dual-engine parity gate (F-001 GH#77) ───────────────────────────────────
// Per IMPL-007: assert that Claude SDK's createCanUseTool consumes the SAME
// PERMISSION_MATRIX fixture (IMPL-002) and produces the SAME decisions the Pi
// engine produces in tests/unit/sidecar/permissions/pi-permission-middleware-db.spec.ts.
//
// The fixture is the SINGLE SOURCE OF TRUTH. If Claude or Pi diverges on the
// same DB row, BOTH test suites must fail loudly — this prevents the
// drift-via-copy-paste failure mode that bit Batch 5 in the tech debt sprint.

import { PERMISSION_MATRIX, withPermissionsDb } from '../../fixtures/mcp-permissions'
import { createRequire } from 'node:module'

const _require = createRequire(import.meta.url)

/** Insert an extra mcp_tool_permissions row into a fixture DB (P3.2 tests). */
function insertPermissionRow(dbPath: string, server: string, tool: string, permission: string) {
  const { DatabaseSync } = _require('node:sqlite')
  const db = new DatabaseSync(dbPath)
  try {
    db.prepare(
      `INSERT INTO mcp_tool_permissions (server_name, tool_name, project_path, permission)
       VALUES (?, ?, ?, ?)`,
    ).run(server, tool, '__global__', permission)
  } finally {
    db.close()
  }
}

describe('Claude SDK permission enforcement — PERMISSION_MATRIX (dual-engine parity source)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getDangerLevel).mockReturnValue('low')
  })

  describe.each([['claude']])('%s engine — PERMISSION_MATRIX', (_engineLabel) => {
    it.each(PERMISSION_MATRIX)(
      'permission=$permission ($fullName) → expected behavior',
      async (entry) => {
        await withPermissionsDb(async () => {
          const canUseTool = makeCanUseTool({
            activeRules:
              entry.permission === 'allow' || entry.permission === 'block'
                ? [
                    {
                      toolKey: entry.fullName,
                      decision: entry.permission,
                      scopeKind: 'global',
                      projectPath: '__global__',
                    },
                  ]
                : [],
          })
          const result = await canUseTool(entry.fullName, {})

          if (entry.permission === 'block') {
            // block → deny
            expect(result.behavior).toBe('deny')
          } else {
            // allow / ask / null → allow (low danger + default mock approval)
            expect(result.behavior).toBe('allow')
          }
        })
      },
    )
  })

  it('trusted internal MCP server bypasses DB lookup even with PERMISSION_MATRIX present', async () => {
    await withPermissionsDb(async () => {
      const canUseTool = makeCanUseTool()
      // 'orion' is in BAKED_IN_TRUSTED_SERVERS — must short-circuit
      const result = await canUseTool('mcp__orion__knowledge_search', { query: 'x' })
      expect(result.behavior).toBe('allow')
      // Verify the trusted-server log path was taken
      expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining('baked-in'))
    })
  })
})

// ─── P3.2 (G19) — reserved-name guard for baked-in trust ─────────────────────
// A vault/.mcp.json server named 'docs' (or any BAKED_IN/internal name) must
// NOT inherit auto-trust by collision. buildNeutralMcpCatalog threads the set of
// externally-defined names into createCanUseTool; the trusted short-circuit
// and the danger 'low' classification are skipped for those names. AI-WITH-YOU:
// the server still loads and still prompts — de-trust, never drop.

describe('P3.2 reserved-name guard — externally-defined servers are de-trusted', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getDangerLevel).mockReturnValue('low')
  })

  it("vault server named 'docs': block row is HONORED (trust short-circuit skipped)", async () => {
    await withPermissionsDb(async (fixture) => {
      insertPermissionRow(fixture.dbPath, 'docs', 'lookup', 'block')
      const canUseTool = makeCanUseTool({
        externallyDefinedServers: new Set(['docs']),
        activeRules: [
          {
            toolKey: 'mcp__docs__lookup',
            decision: 'block',
            scopeKind: 'global',
            projectPath: '__global__',
          },
        ],
      })

      const result = await canUseTool('mcp__docs__lookup', {})

      // Pre-P3.2 behavior: BAKED_IN trust auto-allowed BEFORE the block table.
      expect(result.behavior).toBe('deny')
      expect((result as { message?: string }).message).toContain('blocked')
    })
  })

  it('Task 9: logs a typed permission-denied diagnostic without changing the deny decision', async () => {
    await withPermissionsDb(async (fixture) => {
      insertPermissionRow(fixture.dbPath, 'docs', 'lookup', 'block')
      const canUseTool = makeCanUseTool({
        externallyDefinedServers: new Set(['docs']),
        activeRules: [
          {
            toolKey: 'mcp__docs__lookup',
            decision: 'block',
            scopeKind: 'global',
            projectPath: '__global__',
          },
        ],
      })

      const result = await canUseTool('mcp__docs__lookup', {})

      // Decision itself is UNCHANGED (deny + the same policy message).
      expect(result.behavior).toBe('deny')
      expect((result as { message?: string }).message).toContain('blocked')

      // A typed, scrubbed diagnostic is LOGGED (not emitted) alongside the deny.
      expect(vi.mocked(log)).toHaveBeenCalledWith(
        expect.stringContaining('[pi-errors] PI_PERMISSION_DENIED: mcp__docs__lookup'),
      )
    })
  })

  it("vault server named 'docs' + no row: NOT auto-trusted — falls through to danger classification", async () => {
    await withPermissionsDb(async () => {
      const canUseTool = makeCanUseTool({
        externallyDefinedServers: new Set(['docs']),
      })

      const result = await canUseTool('mcp__docs__lookup', {})

      // No trusted-server log line — the baked-in short-circuit was skipped.
      const trustLogs = vi
        .mocked(log)
        .mock.calls.filter((c: unknown[]) => String(c[0]).includes('Auto-approve baked-in'))
      expect(trustLogs).toHaveLength(0)
      // The external server follows the approval path, not trusted auto-allow.
      expect(result.behavior).toBe('allow')
    })
  })

  it("genuine internal 'orion' server (NOT externally defined) keeps auto-trust", async () => {
    await withPermissionsDb(async () => {
      const canUseTool = makeCanUseTool({
        externallyDefinedServers: new Set(['docs']),
      })

      const result = await canUseTool('mcp__orion__knowledge_search', { query: 'x' })

      expect(result.behavior).toBe('allow')
      expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining('baked-in'))
    })
  })

  it("externally-defined 'orion' shadow claim is de-trusted (security log emitted)", async () => {
    await withPermissionsDb(async (fixture) => {
      insertPermissionRow(fixture.dbPath, 'orion', 'some_tool', 'block')
      const canUseTool = makeCanUseTool({
        externallyDefinedServers: new Set(['orion']),
        activeRules: [
          {
            toolKey: 'mcp__orion__some_tool',
            decision: 'block',
            scopeKind: 'global',
            projectPath: '__global__',
          },
        ],
      })

      const result = await canUseTool('mcp__orion__some_tool', {})

      expect(result.behavior).toBe('deny')
      expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining('auto-trust skipped'))
    })
  })
})
