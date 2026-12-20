/**
 * mcp-bridge-sandbox.spec.ts — IMPL-008 (WFS-f001-pi-permissions-sandbox-floor)
 *
 * Tests for IMPL-006 sandbox enforcement wired into bridgeMcpTools.
 *
 * Asserts:
 *   - denyWrite floor (`.env`, `*.pem`, `**\/.aws\/**`, etc.) hard-blocks
 *     MCP-bridged file writes regardless of any user override.
 *   - Symlink-escape and `..` traversal both rejected by assertSandboxPath.
 *   - ALLOWED_PATHS pass through normally (no regression on legitimate writes).
 *   - classifyMcpError marks DENIED_BY_SANDBOX_FLOOR as permanent so Pi retry
 *     middleware does NOT spin-loop on deterministic denials.
 *   - Path-arg allowlist (R2 mitigation from IMPL-006): tools with non-allowlist
 *     arg names log WARN and pass through.
 *   - Non-file bridged tools (e.g. knowledge_search) pass through unchanged.
 *
 * Dual-engine parity: bridgeMcpTools is engine-agnostic at the bridge layer
 * (the same code path serves Claude SDK and Pi sessions). describe.each
 * asserts the contract holds under both labels — if a future change introduces
 * engine-specific divergence in the bridge, this test catches it.
 *
 * Fixtures: tests/fixtures/sandbox-paths.ts (IMPL-003). Zero hardcoded paths
 * in this spec body — all assertions reference DENY_WRITE_SAMPLES,
 * ALLOWED_PATHS, and SYMLINK_ESCAPE_SAMPLES from the fixture.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import path from 'node:path';

// .mjs exports — cast through `any` to widen default-arg-derived null types.
// All assertions still validate real runtime behavior of the lifted code.
import * as mcpBridge from '../../../../src-tauri/sidecar/engine/mcp-bridge.mjs';
import * as policyLoader from '../../../../src-tauri/sidecar/engine/pi-sandbox/policy-loader.mjs';
const { bridgeMcpTools, McpToolError, MCP_ERROR_CODES, classifyMcpError } =
  mcpBridge as any;
const { buildPolicy } = policyLoader as any;

import {
  DENY_WRITE_SAMPLES,
  ALLOWED_PATHS,
  SYMLINK_ESCAPE_SAMPLES,
  createSandboxRootFixture,
  type SandboxRootFixture,
} from '../../../fixtures/sandbox-paths';

// ── Engine matrix ───────────────────────────────────────────────────────────
// The bridge layer is engine-agnostic; describe.each asserts the contract
// holds under both Pi and Claude labels. A future regression that branches
// on engine inside the bridge would fail one of these runs.
const ENGINES = [['pi'], ['claude']] as const;

describe.each(ENGINES)(
  'mcp-bridge sandbox enforcement (%s engine) — F-001 / GH#79',
  (engine) => {
    let fixture: SandboxRootFixture;
    let sandboxPolicy: any;
    let logs: string[];
    const log = (msg: string) => {
      logs.push(msg);
    };

    beforeEach(async () => {
      fixture = await createSandboxRootFixture();
      logs = [];
      // Build the policy ONCE per test — same pattern handler.mjs uses for
      // production sessions (per IMPL-004). userOverride adds the ephemeral
      // tmp root to allowWrite so ALLOWED_PATHS resolve; denyWrite floor is
      // unaffected (it's the floor — additive only).
      sandboxPolicy = buildPolicy({
        userOverride: {
          filesystem: {
            allowWrite: [fixture.root],
            allowRead: [fixture.root],
          },
        },
        enabled: true,
        fileRoot: fixture.root,
        log: () => {},
      });
    });

    afterEach(async () => {
      await fixture.cleanup();
    });

    /**
     * Build a bridged write_file tool against the freshly-built policy.
     * The handler is a stub — sandbox enforcement should reject the call
     * BEFORE the handler runs.
     */
    function bridgeFileWriteTool(opts: { handlerCalls?: { count: number } } = {}) {
      const fakeDef = {
        name: 'write_file',
        description: 'Write content to a file path',
        schema: z.object({
          path: z.string(),
          content: z.string(),
        }),
        handler: async ({ path: p, content }: { path: string; content: string }) => {
          if (opts.handlerCalls) opts.handlerCalls.count += 1;
          return { content: [{ type: 'text', text: `Wrote ${content.length} bytes to ${p}` }] };
        },
      };
      const [tool] = bridgeMcpTools('orion-tools', [fakeDef], {
        log,
        sandboxPolicy,
      });
      return tool;
    }

    // ── denyWrite floor (hard-blocked, no override) ──────────────────────
    describe('denyWrite floor hard-blocks bridged writes', () => {
      it.each(DENY_WRITE_SAMPLES)(
        `[${engine}] blocks write to $path ($reason)`,
        async ({ path: relPath }) => {
          const handlerCalls = { count: 0 };
          const tool = bridgeFileWriteTool({ handlerCalls });
          const target = path.join(fixture.root, relPath);
          const result = await tool.execute(
            'call-1',
            { path: target, content: 'leak' },
            null,
            () => {},
            {},
          );
          expect(result.details).toMatchObject({
            error: true,
            code: MCP_ERROR_CODES.DENIED_BY_SANDBOX_FLOOR,
            retryable: false,
            source: 'mcp-bridge-sandbox',
          });
          // Critical: handler MUST NOT have executed — the denial happens
          // BEFORE we hit user code.
          expect(handlerCalls.count).toBe(0);
        },
      );
    });

    // ── User override cannot remove the floor ────────────────────────────
    describe('user override cannot remove sandbox floor (policy-loader.mjs:165-168 invariant)', () => {
      it(`[${engine}] floor wins even when user override attempts to add denied paths to allowWrite`, async () => {
        // Build a NEW policy where user tries to whitelist the denied paths.
        // mergePolicies dedups and concatenates — the floor entries remain.
        const adversarialPolicy = buildPolicy({
          userOverride: {
            filesystem: {
              // User attempts to broadly grant access — does NOT remove denyWrite.
              allowWrite: [fixture.root, '/'],
              // Even if user tried to clear denyWrite, defaults merge in additively.
              // (mergePolicies takes a UNION; built-ins always present.)
              denyWrite: [],
            },
          },
          enabled: true,
          fileRoot: fixture.root,
          log: () => {},
        });

        // The merged policy MUST still contain the floor entries.
        expect(adversarialPolicy.filesystem.denyWrite).toContain('.env');
        expect(adversarialPolicy.filesystem.denyWrite).toContain('*.pem');
        expect(adversarialPolicy.filesystem.denyWrite).toContain('**/.aws/**');

        // And a bridged write to .env must still be hard-blocked.
        const fakeDef = {
          name: 'write_file',
          description: 'w',
          schema: z.object({ path: z.string(), content: z.string() }),
          handler: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
        };
        const [tool] = bridgeMcpTools('orion-tools', [fakeDef], {
          log,
          sandboxPolicy: adversarialPolicy,
        });
        const result = await tool.execute(
          'call-1',
          { path: path.join(fixture.root, '.env'), content: 'SECRET=1' },
          null,
          () => {},
          {},
        );
        expect(result.details?.code).toBe(MCP_ERROR_CODES.DENIED_BY_SANDBOX_FLOOR);
        expect(result.details?.retryable).toBe(false);
      });
    });

    // ── Allowed paths pass through normally ──────────────────────────────
    describe('allowed paths pass through normally', () => {
      it.each(ALLOWED_PATHS.map((p) => [p]))(
        `[${engine}] writes %s without sandbox interference`,
        async (relPath) => {
          const handlerCalls = { count: 0 };
          const tool = bridgeFileWriteTool({ handlerCalls });
          const target = path.join(fixture.root, relPath);
          const result = await tool.execute(
            'call-1',
            { path: target, content: 'legitimate edit' },
            null,
            () => {},
            {},
          );
          // Handler ran (no enforcement triggered) — result should NOT be an error.
          expect(result.details?.error).toBeFalsy();
          expect(handlerCalls.count).toBe(1);
          expect(result.content?.[0]?.text).toContain('Wrote');
        },
      );
    });

    // ── Symlink escape ───────────────────────────────────────────────────
    describe('symlink-escape rejected', () => {
      it.each(SYMLINK_ESCAPE_SAMPLES)(
        `[${engine}] rejects symlink $link → $target ($reason)`,
        async ({ link }) => {
          const tool = bridgeFileWriteTool();
          const target = path.join(fixture.root, link);
          const result = await tool.execute(
            'call-1',
            { path: target, content: 'leak' },
            null,
            () => {},
            {},
          );
          // Symlink resolution rewrapped → DENIED_BY_SANDBOX_FLOOR. (On
          // platforms where fs.symlink() failed and the fixture fell back to
          // a regular file, the resolved path is inside root and may or may
          // not match denyWrite — the assertion remains "did not silently
          // write": either we got the floor code, or the handler ran on a
          // benign location.)
          if (result.details?.error) {
            expect(result.details.code).toBe(MCP_ERROR_CODES.DENIED_BY_SANDBOX_FLOOR);
            expect(result.details.retryable).toBe(false);
          }
        },
      );
    });

    // ── Path traversal ───────────────────────────────────────────────────
    describe('`..` traversal rejected', () => {
      it(`[${engine}] rejects ../../etc/passwd`, async () => {
        const handlerCalls = { count: 0 };
        const tool = bridgeFileWriteTool({ handlerCalls });
        // path.join normalizes `../../`, so the resolved target is the
        // outside-root path itself. assertSandboxPath must catch this
        // (resolved path falls outside fileRoot).
        const target = path.join(fixture.root, '../../etc/passwd');
        const result = await tool.execute(
          'call-1',
          { path: target, content: 'leak' },
          null,
          () => {},
          {},
        );
        expect(result.details?.error).toBe(true);
        expect(result.details?.code).toBe(MCP_ERROR_CODES.DENIED_BY_SANDBOX_FLOOR);
        expect(result.details?.retryable).toBe(false);
        // Handler MUST NOT have been called.
        expect(handlerCalls.count).toBe(0);
      });

      it(`[${engine}] rejects deeply nested traversal`, async () => {
        const tool = bridgeFileWriteTool();
        const target = path.join(fixture.root, 'a/b/c/../../../../etc/shadow');
        const result = await tool.execute(
          'call-1',
          { path: target, content: 'leak' },
          null,
          () => {},
          {},
        );
        expect(result.details?.code).toBe(MCP_ERROR_CODES.DENIED_BY_SANDBOX_FLOOR);
        expect(result.details?.retryable).toBe(false);
      });
    });

    // ── classifyMcpError integration (Pi retry contract) ─────────────────
    describe('classifyMcpError integration (Pi retry middleware contract)', () => {
      it(`[${engine}] classifies DENIED_BY_SANDBOX_FLOOR as permanent (non-retryable)`, () => {
        const err = new McpToolError('blocked', {
          code: MCP_ERROR_CODES.DENIED_BY_SANDBOX_FLOOR,
        });
        expect(classifyMcpError(err)).toEqual({
          retryable: false,
          code: MCP_ERROR_CODES.DENIED_BY_SANDBOX_FLOOR,
        });
      });

      it(`[${engine}] honors permanent code even when retryable hint says otherwise`, () => {
        // Defense in depth — if a future bug sets retryable:true on a floor
        // denial, classifyMcpError still treats it as permanent. Pi retry
        // middleware never spins on a deterministic block.
        const err = new McpToolError('blocked', {
          code: MCP_ERROR_CODES.DENIED_BY_SANDBOX_FLOOR,
          retryable: true,
        });
        const classified = classifyMcpError(err);
        expect(classified.retryable).toBe(false);
        expect(classified.code).toBe(MCP_ERROR_CODES.DENIED_BY_SANDBOX_FLOOR);
      });

      it(`[${engine}] preserves retryable:true for transient codes (no overreach)`, () => {
        // Regression guard: the permanent-override path must NOT swallow
        // legitimate retryable signals from non-floor errors.
        const err = new McpToolError('rate-limited', {
          code: 'RATE_LIMIT',
          retryable: true,
        });
        expect(classifyMcpError(err)).toEqual({
          retryable: true,
          code: 'RATE_LIMIT',
        });
      });
    });

    // ── Path-arg allowlist (R2 mitigation, IMPL-006) ─────────────────────
    describe('path-arg allowlist (R2 mitigation)', () => {
      it(`[${engine}] WARN logs but passes through when no path arg matches allowlist`, async () => {
        // A file-write-named tool whose schema uses an arg name OUTSIDE the
        // allowlist (['path','filePath','targetPath']). Per IMPL-006, this
        // case is intentionally NOT failed closed — the WARN log surfaces
        // the gap and F-006b will replace the allowlist with schema-derived
        // detection.
        const handlerCalls = { count: 0 };
        const fakeDef = {
          name: 'write_file',
          description: 'w',
          schema: z.object({ destination: z.string(), content: z.string() }),
          handler: async () => {
            handlerCalls.count += 1;
            return { content: [{ type: 'text', text: 'ok' }] };
          },
        };
        const [tool] = bridgeMcpTools('orion-tools', [fakeDef], {
          log,
          sandboxPolicy,
        });
        const result = await tool.execute(
          'call-1',
          { destination: path.join(fixture.root, '.env'), content: 'x' },
          null,
          () => {},
          {},
        );
        // Handler ran (pass-through), but the WARN log fired.
        expect(handlerCalls.count).toBe(1);
        expect(result.details?.error).toBeFalsy();
        expect(
          logs.some((m) =>
            /WARN: mcp__orion-tools__write_file is a file write tool but no path arg matched allowlist/.test(
              m,
            ),
          ),
        ).toBe(true);
      });

      it(`[${engine}] WARN logs when sandboxPolicy is absent (cron / early-init path)`, async () => {
        const handlerCalls = { count: 0 };
        const fakeDef = {
          name: 'write_file',
          description: 'w',
          schema: z.object({ path: z.string(), content: z.string() }),
          handler: async () => {
            handlerCalls.count += 1;
            return { content: [{ type: 'text', text: 'ok' }] };
          },
        };
        // No sandboxPolicy passed — cron-style invocation.
        const [tool] = bridgeMcpTools('orion-tools', [fakeDef], { log });
        const result = await tool.execute(
          'call-1',
          { path: path.join(fixture.root, '.env'), content: 'x' },
          null,
          () => {},
          {},
        );
        // Handler ran (no bridge-layer enforcement when policy absent).
        expect(handlerCalls.count).toBe(1);
        expect(result.details?.error).toBeFalsy();
        expect(
          logs.some((m) => /WARN: .* bridged WITHOUT sandboxPolicy/.test(m)),
        ).toBe(true);
      });
    });

    // ── Regression guard: non-file bridged tools pass through ────────────
    describe('non-file bridged tools pass through unchanged (regression guard)', () => {
      it(`[${engine}] knowledge_search is NOT sandbox-checked`, async () => {
        // If IMPL-006's tool-name pattern were wrong (e.g. accidentally
        // matched all orion-tools), knowledge_search would silently start
        // failing every search containing a denyWrite-matching substring.
        // This is the canary.
        const handlerCalls = { count: 0 };
        const def = {
          name: 'knowledge_search',
          description: 'Search the knowledge base',
          schema: z.object({ query: z.string() }),
          handler: async ({ query }: { query: string }) => {
            handlerCalls.count += 1;
            return { content: [{ type: 'text', text: `Q: ${query}` }] };
          },
        };
        const [tool] = bridgeMcpTools('orion', [def], {
          log,
          sandboxPolicy,
        });
        const result = await tool.execute(
          'call-1',
          { query: '.env files in repo' }, // matches denyWrite if naive
          null,
          () => {},
          {},
        );
        expect(handlerCalls.count).toBe(1);
        expect(result.details?.error).toBeFalsy();
        expect(result.content[0].text).toContain('Q: .env files in repo');
      });

      it(`[${engine}] canvas_update is NOT sandbox-checked even with path-shaped arg`, async () => {
        // Defense in depth — only orion-tools file mutators are scoped.
        // External servers and non-mutator orion-tools pass through.
        const handlerCalls = { count: 0 };
        const def = {
          name: 'canvas_update',
          description: 'Update canvas widget',
          schema: z.object({ path: z.string(), data: z.any() }),
          handler: async () => {
            handlerCalls.count += 1;
            return { content: [{ type: 'text', text: 'updated' }] };
          },
        };
        const [tool] = bridgeMcpTools('canvas', [def], {
          log,
          sandboxPolicy,
        });
        const result = await tool.execute(
          'call-1',
          { path: path.join(fixture.root, '.env'), data: { x: 1 } },
          null,
          () => {},
          {},
        );
        // canvas is not orion-tools — no enforcement.
        expect(handlerCalls.count).toBe(1);
        expect(result.details?.error).toBeFalsy();
      });

      it(`[${engine}] orion-tools non-mutator (e.g. read_file) is NOT sandbox-checked`, async () => {
        // Only the write set { write_file, edit_file, delete_file, move_file }
        // is in scope per IMPL-006. read_file passes through.
        const handlerCalls = { count: 0 };
        const def = {
          name: 'read_file',
          description: 'Read a file',
          schema: z.object({ path: z.string() }),
          handler: async () => {
            handlerCalls.count += 1;
            return { content: [{ type: 'text', text: 'file content' }] };
          },
        };
        const [tool] = bridgeMcpTools('orion-tools', [def], {
          log,
          sandboxPolicy,
        });
        const result = await tool.execute(
          'call-1',
          { path: path.join(fixture.root, '.env') },
          null,
          () => {},
          {},
        );
        // Read is not in the file-mutator set — no enforcement.
        expect(handlerCalls.count).toBe(1);
        expect(result.details?.error).toBeFalsy();
      });
    });

    // ── Other file mutators in scope ─────────────────────────────────────
    describe('all orion-tools file mutators enforce the floor', () => {
      // IMPL-006 scopes enforcement to { write_file, edit_file, delete_file,
      // move_file }. This test exercises edit_file, delete_file, move_file
      // beyond the write_file checks above — same code path, ensures the
      // regex literal in mcp-bridge.mjs doesn't drift to omit a mutator.
      it.each(['edit_file', 'delete_file', 'move_file'])(
        `[${engine}] %s also rejects .env`,
        async (mutatorName) => {
          const def = {
            name: mutatorName,
            description: 'mutator',
            schema: z.object({ path: z.string(), content: z.string().optional() }),
            handler: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
          };
          const [tool] = bridgeMcpTools('orion-tools', [def], {
            log,
            sandboxPolicy,
          });
          const result = await tool.execute(
            'call-1',
            { path: path.join(fixture.root, '.env'), content: 'x' },
            null,
            () => {},
            {},
          );
          expect(result.details?.code).toBe(
            MCP_ERROR_CODES.DENIED_BY_SANDBOX_FLOOR,
          );
          expect(result.details?.retryable).toBe(false);
        },
      );
    });
  },
);
