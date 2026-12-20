/**
 * Pi Permission Middleware — mcp_tool_permissions DB integration tests
 *
 * Created for F-001 (WFS-f001-pi-permissions-sandbox-floor) — IMPL-007.
 * Verifies the IMPL-005 fix to GH#77: Pi agent sessions now consult the
 * mcp_tool_permissions DB for mcp__* tool decisions instead of blanket-allowing
 * them. Asserts dual-engine parity with Claude SDK via the shared
 * PERMISSION_MATRIX fixture (IMPL-002) and a final parity gate.
 *
 * Test surfaces:
 *   1. Trusted internal MCP server auto-approve (no DB lookup)
 *   2. External MCP server DB-lookup (block/allow/ask/null per PERMISSION_MATRIX)
 *   3. DB error resilience (falls through to prompt path, never silent allow/deny)
 *   4. Dual-engine parity gate — same fixture, both engines, mechanical equivalence
 */

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';

// ─── Mocks (before module-under-test import) ─────────────────────────────────

// Mock waitForPermissionResponse so 'ask'/null paths can be tested without
// actually blocking on an IPC response.
vi.mock('../../../../src-tauri/sidecar/permissions/pending.mjs', () => ({
  waitForPermissionResponse: vi.fn(async () => ({ requestId: 'perm', allowed: true, message: null })),
}));

// Mock active-queries to avoid lock-timer side effects during tests.
vi.mock('../../../../src-tauri/sidecar/query/active-queries.mjs', () => ({
  pauseLockTimer: vi.fn(),
  resumeLockTimer: vi.fn(),
}));

// danger.mjs is real (not mocked) — used by sanitizeInput/extractDangerPatterns.

// ─── Imports (must come after vi.mock calls) ─────────────────────────────────

import {
  wrapWithPermission,
} from '../../../../src-tauri/sidecar/engine/pi-permission-middleware.mjs';
import { createCanUseTool } from '../../../../src-tauri/sidecar/permissions/canUseTool.mjs';
// mcp-bridge.mjs has no .d.ts declaration; dynamic import keeps tsc happy and
// matches the production-runtime behaviour we want to test.
import * as mcpBridgeModule from '../../../../src-tauri/sidecar/engine/mcp-bridge.mjs';
const MCP_ERROR_CODES = (mcpBridgeModule as unknown as { MCP_ERROR_CODES: Record<string, string> }).MCP_ERROR_CODES;
import { waitForPermissionResponse } from '../../../../src-tauri/sidecar/permissions/pending.mjs';
import {
  PERMISSION_MATRIX,
  createPermissionsFixture,
  withPermissionsDb,
  type PermissionsFixture,
} from '../../../fixtures/mcp-permissions';

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Build a fake Pi MCP tool definition matching the bridgeMcpTools output shape.
 * Used across describe blocks to avoid duplication (V04 fix per task JSON).
 *
 * The execute() body is a sentinel that returns a known content marker so
 * "allow" cases can assert the original executed (vs. denied without executing).
 */
function makeFakeMcpTool(name: string) {
  return {
    name,
    label: name,
    description: '',
    promptSnippet: `${name}: fake tool`,
    parameters: { type: 'object' as const, properties: {} },
    async execute(
      _toolCallId: string,
      _params: unknown,
      _signal: unknown,
      _onUpdate: unknown,
      _ctx: unknown,
    ) {
      return { content: [{ type: 'text' as const, text: 'EXECUTED' }] };
    },
  };
}

/**
 * Build standard opts for wrapWithPermission with sane test defaults.
 * Caller can override the access profile or query-scoped rule snapshot.
 */
function makeOpts(
  overrides: Record<string, unknown> = {},
): Parameters<typeof wrapWithPermission>[1] {
  return {
    emit: vi.fn(),
    getRequestId: () => 'req-test',
    accessMode: 'sandboxed',
    activeRules: [],
    userAvailable: true,
    conversationId: 'conv-test',
    log: vi.fn(),
    canUseTool: undefined,
    internalServers: new Set<string>(['orion', 'canvas', 'orion-tools', 'terminal']),
    ...overrides,
  } as Parameters<typeof wrapWithPermission>[1];
}

/**
 * Normalize Pi & Claude results into a comparable {denied: boolean} shape so
 * describe.each parity is mechanically checked, not convention-based (V05 fix).
 *
 * Pi wrapped execute() returns either:
 *   - {content, details: {denied: true, reason}}  (denied via plan_mode/user_denied)
 *   - {content: [{text: 'EXECUTED'}]}             (allowed — original executed)
 *   - THROWS McpToolError                          (db-block hard deny)
 *
 * Claude createCanUseTool returns:
 *   - {behavior: 'allow', updatedInput}
 *   - {behavior: 'deny', message}
 */
function expectPermissionParity(
  piOutcome: { denied: boolean; threw?: boolean },
  claudeResult: { behavior: 'allow' | 'deny'; message?: string },
  label: string,
) {
  const claudeDenied = claudeResult.behavior === 'deny';
  expect(
    piOutcome.denied,
    `${label}: Pi denied=${piOutcome.denied} Claude denied=${claudeDenied}`,
  ).toBe(claudeDenied);
}

/**
 * Run a Pi wrapped tool and normalize the result to {denied, threw} so
 * parity assertions don't have to know about Pi's two failure modes (return
 * vs. throw).
 */
async function invokePi(
  toolName: string,
  optsOverrides: Record<string, unknown> = {},
): Promise<{ denied: boolean; threw: boolean; errorCode?: string; result?: unknown }> {
  const tool = makeFakeMcpTool(toolName);
  const activeRules = toolName.endsWith('tool-block')
    ? [{ toolKey: toolName, decision: 'block', scopeKind: 'global', projectPath: '__global__' }]
    : toolName.endsWith('tool-allow')
      ? [{ toolKey: toolName, decision: 'allow', scopeKind: 'global', projectPath: '__global__' }]
      : [];
  const effectiveOverrides = {
    accessMode: 'sandboxed',
    userAvailable: true,
    activeRules,
    ...optsOverrides,
  };
  // Pi ToolDefinition is a Zod-parameterized generic from @earendil-works/pi-coding-agent
  // and we don't need to spell out the schema for these tests. The fake shape
  // matches the bridged-tool output structurally.
  const wrapped = wrapWithPermission(tool as unknown as Parameters<typeof wrapWithPermission>[0], makeOpts(effectiveOverrides));
  try {
    const result = (await (wrapped as unknown as {
      execute: (id: string, p: unknown, s: AbortSignal | undefined, u: unknown, c: unknown) => Promise<unknown>;
    }).execute(
      'call-test',
      {},
      undefined,
      () => {},
      {},
    )) as { details?: { denied?: boolean }; content?: unknown };
    const denied = !!result?.details?.denied;
    return { denied, threw: false, result };
  } catch (err) {
    return {
      denied: true,
      threw: true,
      errorCode: (err as { code?: string })?.code,
    };
  }
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('Pi permission middleware — mcp_tool_permissions DB integration', () => {
  let fixture: PermissionsFixture;

  beforeEach(() => {
    vi.clearAllMocks();
    // Default: every 'ask'/prompt path resolves to allowed (so we can assert
    // the prompt was reached and the original executed). Individual tests
    // override to test denial paths.
    vi.mocked(waitForPermissionResponse).mockResolvedValue({ requestId: 'perm', allowed: true, message: null });
    fixture = createPermissionsFixture();
  });

  afterEach(() => {
    fixture?.cleanup();
  });

  // ─── 1. Trusted internal MCP servers — never consult DB ────────────────────

  describe('Trusted internal MCP server auto-approve (no DB lookup)', () => {
    const trustedServers = [
      { server: 'orion', tool: 'knowledge_search' },
      { server: 'canvas', tool: 'set_widget' },
      { server: 'orion-tools', tool: 'smart_search' },
      { server: 'terminal', tool: 'create_session' },
    ];

    for (const { server, tool } of trustedServers) {
      it(`auto-allows mcp__${server}__${tool} without DB lookup`, async () => {
        // Even with a DB present, the trusted path should short-circuit
        // BEFORE lookupToolPermission is called.
        await withPermissionsDb(async () => {
          const outcome = await invokePi(`mcp__${server}__${tool}`);
          expect(outcome.threw).toBe(false);
          expect(outcome.denied).toBe(false);
          // waitForPermissionResponse must NOT have been called
          expect(vi.mocked(waitForPermissionResponse)).not.toHaveBeenCalled();
        });
      });
    }

    it('auto-allows server passed via internalServers Set (dynamic plugin trust)', async () => {
      // Server not in BAKED_IN_TRUSTED_SERVERS, but added to internalServers
      // at runtime (mirrors plugin-registered MCP servers).
      await withPermissionsDb(async () => {
        const outcome = await invokePi('mcp__my-plugin__do-thing', {
          internalServers: new Set(['my-plugin']),
        });
        expect(outcome.denied).toBe(false);
        expect(vi.mocked(waitForPermissionResponse)).not.toHaveBeenCalled();
      });
    });
  });

  // ─── 2. External MCP server DB lookup — drives PERMISSION_MATRIX ───────────

  describe('External MCP server DB lookup', () => {
    it.each(PERMISSION_MATRIX)(
      'permission=$permission ($fullName) → expected behavior',
      async (entry) => {
        await withPermissionsDb(async () => {
          // Resolve any prompt path to ALLOWED so we can distinguish
          // "db-block (throws)" from "ask/null → prompted → user allowed".
          vi.mocked(waitForPermissionResponse).mockResolvedValue({ requestId: 'perm', allowed: true, message: null });

          const outcome = await invokePi(entry.fullName);

          if (entry.permission === 'block') {
            // db-block: must THROW McpToolError with DENIED_BY_USER_PERMISSION
            expect(outcome.threw).toBe(true);
            expect(outcome.errorCode).toBe(MCP_ERROR_CODES.DENIED_BY_USER_PERMISSION);
            expect(vi.mocked(waitForPermissionResponse)).not.toHaveBeenCalled();
          } else if (entry.permission === 'allow') {
            // db-allow: original executes, no prompt
            expect(outcome.threw).toBe(false);
            expect(outcome.denied).toBe(false);
            expect(vi.mocked(waitForPermissionResponse)).not.toHaveBeenCalled();
          } else {
            // 'ask' or null: must reach prompt path
            expect(outcome.threw).toBe(false);
            expect(vi.mocked(waitForPermissionResponse)).toHaveBeenCalled();
          }
        });
      },
    );

    it('permission=ask + user denies → returns denied result (not thrown)', async () => {
      await withPermissionsDb(async () => {
        vi.mocked(waitForPermissionResponse).mockResolvedValue({
          requestId: 'perm', allowed: false, message: 'User said no',
        });
        const outcome = await invokePi(
          `mcp__test-server-A__tool-ask`,
        );
        expect(outcome.threw).toBe(false);
        expect(outcome.denied).toBe(true);
        expect(vi.mocked(waitForPermissionResponse)).toHaveBeenCalled();
      });
    });
  });

  // ─── 3. DB error handling — never silent allow OR silent deny ──────────────

  describe('DB error handling', () => {
    it('falls through to prompt when ORION_DB_PATH points to nonexistent file', async () => {
      const prior = process.env.ORION_DB_PATH;
      process.env.ORION_DB_PATH = '/tmp/orion-test-nonexistent-db-99999.db';
      try {
        vi.mocked(waitForPermissionResponse).mockResolvedValue({ requestId: 'perm', allowed: true, message: null });
        // External server (not trusted), no DB → fall through to prompt path
        const outcome = await invokePi('mcp__slack__send_message');
        expect(outcome.threw).toBe(false);
        // Prompt must have been called (safe default: ASK, not silent allow/deny)
        expect(vi.mocked(waitForPermissionResponse)).toHaveBeenCalled();
      } finally {
        if (prior !== undefined) process.env.ORION_DB_PATH = prior;
        else delete process.env.ORION_DB_PATH;
      }
    });

    it('falls through to prompt when ORION_DB_PATH is unset', async () => {
      const prior = process.env.ORION_DB_PATH;
      delete process.env.ORION_DB_PATH;
      try {
        vi.mocked(waitForPermissionResponse).mockResolvedValue({ requestId: 'perm', allowed: true, message: null });
        const outcome = await invokePi('mcp__slack__send_message');
        expect(outcome.threw).toBe(false);
        expect(vi.mocked(waitForPermissionResponse)).toHaveBeenCalled();
      } finally {
        if (prior !== undefined) process.env.ORION_DB_PATH = prior;
      }
    });
  });

  // ─── 4. Unrestricted profile ────────────────────────────────────────────────

  describe('Unrestricted handling', () => {
    it('keeps an explicit block absolute', async () => {
      await withPermissionsDb(async () => {
        const outcome = await invokePi('mcp__test-server-A__tool-block', {
          accessMode: 'unrestricted',
        });
        expect(outcome.threw).toBe(true);
        expect(outcome.errorCode).toBe(MCP_ERROR_CODES.DENIED_BY_USER_PERMISSION);
      });
    });

    it('allows ordinary tools without prompting', async () => {
      await withPermissionsDb(async () => {
        vi.mocked(waitForPermissionResponse).mockClear();
        for (const tool of ['tool-allow', 'tool-null']) {
          const outcome = await invokePi(`mcp__test-server-A__${tool}`, {
            accessMode: 'unrestricted',
          });
          expect(outcome.threw).toBe(false);
          expect(outcome.denied).toBe(false);
        }
        // Bypass never prompts — no permissionRequest wait may have occurred.
        expect(vi.mocked(waitForPermissionResponse)).not.toHaveBeenCalled();
      });
    });
  });
});

// ─── 5. Dual-engine parity gate ──────────────────────────────────────────────
// Per V05 fix: iterate PERMISSION_MATRIX, call BOTH Pi wrapWithPermission and
// Claude createCanUseTool with the SAME input, assert mechanical equivalence.
// Fails LOUDLY if engines diverge on the same DB row.

describe('Dual-engine permission parity (F-001 GH#77)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(waitForPermissionResponse).mockResolvedValue({ requestId: 'perm', allowed: true, message: null });
  });

  it.each(PERMISSION_MATRIX)(
    'permission=$permission ($fullName) — Pi and Claude agree',
    async (entry) => {
      await withPermissionsDb(async () => {
        // Pi side: invoke wrapped execute
        const piRaw = await invokePi(entry.fullName);
        const piOutcome = { denied: piRaw.denied, threw: piRaw.threw };

        // Claude side: invoke createCanUseTool with same tool name
        const claudeCanUseTool = createCanUseTool({
          requestId: 'req-claude-test',
          conversationId: 'conv-claude-test',
          projectPath: null,
          timeoutTier: 'standard',
          internalServers: new Set(['orion', 'canvas', 'orion-tools', 'terminal']),
          activeRules: entry.permission === 'block'
            ? [{ toolKey: entry.fullName, decision: 'block', scopeKind: 'global', projectPath: '__global__' }]
            : entry.permission === 'allow'
              ? [{ toolKey: entry.fullName, decision: 'allow', scopeKind: 'global', projectPath: '__global__' }]
              : [],
        });
        const claudeResult = await claudeCanUseTool(entry.fullName, {});

        // Mechanical parity: both engines must agree on deny vs allow
        expectPermissionParity(
          piOutcome,
          claudeResult as { behavior: 'allow' | 'deny'; message?: string },
          `permission=${entry.permission ?? 'null'} server=${entry.serverName} tool=${entry.toolName}`,
        );
      });
    },
  );

  it('trusted internal server — both engines auto-allow', async () => {
    await withPermissionsDb(async () => {
      const piRaw = await invokePi('mcp__orion__knowledge_search');
      const claudeCanUseTool = createCanUseTool({
        requestId: 'req-claude-test',
        conversationId: 'conv-claude-test',
        projectPath: null,
        timeoutTier: 'standard',
        internalServers: new Set(['orion', 'canvas', 'orion-tools', 'terminal']),
      });
      const claudeResult = await claudeCanUseTool(
        'mcp__orion__knowledge_search',
        { query: 'x' },
      );

      expectPermissionParity(
        { denied: piRaw.denied, threw: piRaw.threw },
        claudeResult as { behavior: 'allow' | 'deny' },
        'trusted-internal',
      );
      expect(piRaw.denied).toBe(false);
      expect(claudeResult.behavior).toBe('allow');
    });
  });
});
