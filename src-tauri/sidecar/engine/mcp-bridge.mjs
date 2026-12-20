/**
 * MCP Tool Bridge - Converts Zod MCP tools to Pi ToolDefinition format
 *
 * Bridges the gap between Orion's internal MCP tools (defined with Zod schemas
 * and a DI-injected `tool()` factory shaped like the former Claude SDK one,
 * removed in ADR-008) and Pi's ToolDefinition format.
 *
 * Conversion path:
 * Zod schema → JSON Schema via z.toJSONSchema() → root object wrapper when needed
 *
 * @module engine/mcp-bridge
 */
import { z } from "zod";
import {
  assertSandboxPath,
  isAllowedWrite,
  SandboxViolationError,
} from "./pi-sandbox/path-policy.mjs";
import { estimateToolSchemaTokens } from "../lib/mcp-chat-filter.mjs";
import { buildPiMcpExposureSnapshot } from "./mcp-runtime-exposure-snapshot.mjs";
import { ACCESS_POLICY_REVISION } from "../permissions/access-policy-rollout.mjs";
// NOTE: We do NOT import buildPolicy here. The policy is built ONCE per query at
// handler.mjs level (alongside boundCanUseTool — see IMPL-004) and THREADED as
// the `sandboxPolicy` opt through buildPiCustomTools → bridgeMcpTools.

// User-confirmed v1 allowlist for detecting path-shaped arguments on
// MCP-bridged file mutator tools (interactive gate 2026-05-20).
// TODO(F-006b): replace this string-name allowlist with schema-derived path
// detection — walk the tool's Zod schema and tag string fields explicitly
// marked as paths (e.g. via a `.describe('path')` convention or a custom
// branded type). The current allowlist is intentionally narrow to avoid false
// positives; if a future orion-tools file tool uses a different arg name, the
// WARN log path below will surface the gap loudly.
const PATH_ARG_NAMES = Object.freeze(["path", "filePath", "targetPath"]);

/**
 * Extract a path-shaped argument from a tool params object by checking the
 * known allowlist. Returns the first match, or null.
 *
 * @param {object} params - Tool input params
 * @returns {{argName: string, path: string} | null}
 */
function extractWritePath(params) {
  if (!params || typeof params !== "object") return null;
  for (const argName of PATH_ARG_NAMES) {
    const v = params[argName];
    if (typeof v === "string" && v.length > 0) {
      return { argName, path: v };
    }
  }
  return null;
}

/**
 * McpToolError — Structured error wrapper preserved across the MCP bridge.
 *
 * D22 (ANL-2026-04-21, Wave 3): Flattening bridge errors to `err.message`
 * loses retryable/code/source signals that Pi retry middleware + heartbeat
 * fallback classification (`isHeartbeatFallbackError`) need. Wrapping with
 * this class carries the structured shape through cron's `throw new
 * Error(result.error)` bridge (D17, ISS-20260422-001) without breaking
 * consumers that only read `err.message`.
 *
 * Usage:
 *   throw new McpToolError('Rate limit exceeded', {
 *     code: 'RATE_LIMIT',
 *     retryable: true,
 *     source: 'composio',
 *     cause: originalError,
 *   });
 *
 * Consumers:
 *   err instanceof McpToolError  → preserve structured shape
 *   err.cause                    → original error (chain preserved)
 *   err.retryable                → Pi retry / heartbeat fallback hint
 */
export class McpToolError extends Error {
  constructor(message, { code = null, retryable = false, source = null, cause = null } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'McpToolError';
    this.code = code;
    this.retryable = !!retryable;
    this.source = source;
  }
}

/**
 * MCP_ERROR_CODES — Canonical error code constants for the Pi MCP bridge.
 *
 * F-001 (WFS-f001-pi-permissions-sandbox-floor, IMPL-001): named codes for
 * deterministic, permanent denials surfaced by IMPL-005 (user-permission DB
 * block) and IMPL-006 (sandbox `denyWrite` floor). Exported up-front so
 * consumer tasks don't introduce ad-hoc strings; `classifyMcpError` honors
 * these codes as PERMANENT (`retryable: false`) so Pi retry middleware does
 * not spin-loop on hard blocks.
 *
 * Frozen to prevent accidental mutation by downstream code.
 */
export const MCP_ERROR_CODES = Object.freeze({
  DENIED_BY_SANDBOX_FLOOR: 'denied-by-sandbox-floor',
  DENIED_BY_USER_PERMISSION: 'denied-by-user-permission',
});

/**
 * Heuristic: classify an arbitrary error as retryable/permanent for the Pi
 * bridge. Extracted so both the return-path `details` block and the rethrow
 * path use the same policy.
 *
 * Signals retryable:
 *   - err.retryable === true   (explicit structured hint)
 *   - err.code matches known transient codes (rate limit, timeout, 5xx)
 *   - err.message matches known transient patterns
 *
 * Permanent overrides (F-001 IMPL-001): known hard-block codes
 * (`denied-by-sandbox-floor`, `denied-by-user-permission`) are ALWAYS
 * classified as permanent regardless of any `retryable` flag on the error,
 * so retry middleware never spins on deterministic denials.
 *
 * Everything else is permanent (4xx validation, auth failures, etc).
 */
export function classifyMcpError(err) {
  if (!err) return { retryable: false, code: null };
  if (err instanceof McpToolError) {
    // Honor explicit code if it is a known permanent denial — never retry.
    if (err.code === MCP_ERROR_CODES.DENIED_BY_SANDBOX_FLOOR ||
        err.code === MCP_ERROR_CODES.DENIED_BY_USER_PERMISSION) {
      return { retryable: false, code: err.code };
    }
    return { retryable: err.retryable, code: err.code };
  }
  if (err.retryable === true) return { retryable: true, code: err.code || null };
  const codeStr = String(err.code || '').toUpperCase();
  if (/RATE_LIMIT|TIMEOUT|ETIMEDOUT|ECONNRESET|EAI_AGAIN|5\d\d/.test(codeStr)) {
    return { retryable: true, code: err.code };
  }
  const msg = String(err.message || '');
  if (/rate limit|timeout|temporarily unavailable|try again|503|502|504/i.test(msg)) {
    return { retryable: true, code: err.code || null };
  }
  return { retryable: false, code: err.code || null };
}

// Spec 5 (M4): exported — pi-mcp-services' host normalization seam must use
// THIS exact converter so the package adapters and the bridged route can
// never disagree on a schema's wire shape.
export function toToolSchema(zodSchema) {
  // target: "draft-2020-12" produces numeric exclusiveMinimum/Maximum.
  // OpenAI's function-calling API requires draft-6+ numeric form; the
  // "openapi-3.0" target emits legacy draft-4 boolean form (`exclusiveMinimum: true`)
  // AND drops the bound value, which OpenAI rejects with
  // `True is not of type 'number'` (e.g., on schemas using z.number().positive()).
  const raw = z.toJSONSchema(zodSchema, { target: "draft-2020-12" });
  delete raw['$schema'];
  return ensureObjectRoot(raw);
}

function ensureObjectRoot(schema) {
  if (schema.type === "object") return schema;
  if (schema.oneOf || schema.anyOf) {
    return { type: "object", oneOf: schema.oneOf || schema.anyOf };
  }
  return schema;
}

// ─── Shared write-guard (sandbox floor) ──────────────────────────────────────

/**
 * enforceWriteSandbox — single source of truth for the orion-tools file
 * mutator sandbox floor ("denyWrite ALWAYS wins", see
 * pi-sandbox/path-policy.mjs::isAllowedWrite precedence doc).
 *
 * P2.3 (PLAN-mcp-dual-engine-alignment-2026-06-12, G4): extracted from the
 * bridgeMcpTools() execute wrapper so BOTH internal-tool routes run the
 * identical guard:
 *   - bridged route: bridgeMcpTools() execute wrapper (legacy / non-OpenAI
 *     Pi routes) — throws `error` into its existing catch-path.
 *   - proxy route:   InternalMcpManager.callTool() (OpenAI Responses routes)
 *     — returns `result` directly, so proxied write_file/edit_file can never
 *     bypass the IMPL-006 floor.
 *
 * Scope: orion-tools write_file/edit_file (registered today) plus
 * delete_file/move_file (unregistered future-proofing — keep in the regex).
 * Non-mutator tools and non-orion-tools servers return allow untouched.
 *
 * @param {object} opts
 * @param {string} opts.serverName - MCP server name (e.g. 'orion-tools')
 * @param {string} opts.toolName - Bare tool name (e.g. 'write_file')
 * @param {object} opts.args - Tool input params (path extracted via allowlist)
 * @param {object} [opts.sandboxPolicy] - Frozen per-query policy from buildPolicy()
 * @param {function} [opts.log] - Logging function
 * @returns {{ allowed: true } | { allowed: false, error: McpToolError, result: object }}
 *   When denied, `error` is the structured McpToolError and `result` is the
 *   normalized denial envelope — identical to what the bridged catch-path
 *   produces, so the proxy route stays result-parity with the bridged route.
 */
export function enforceWriteSandbox({
  serverName,
  toolName,
  args,
  sandboxPolicy,
  log = () => {},
} = {}) {
  // Conservative tool-name pattern (IMPL-006) — only the known mutator set,
  // avoiding false positives on read tools. F-006b extends this via schema
  // introspection.
  const isFileWriteTool =
    serverName === "orion-tools" &&
    /^(write_file|edit_file|delete_file|move_file)$/.test(toolName);
  if (!isFileWriteTool) return { allowed: true };

  const namespacedName = `mcp__${serverName}__${toolName}`;

  if (!sandboxPolicy) {
    // Caller did NOT pass a policy (cron / early-init paths). Log loudly so
    // the gap is visible. Do NOT fail closed here — the cron path has its own
    // sandbox checks and breaking legitimate cron file writes would be worse
    // than a missing bridge layer.
    log(
      `[mcp-bridge] WARN: ${namespacedName} bridged WITHOUT sandboxPolicy — no bridge-layer enforcement applied`,
    );
    return { allowed: true };
  }

  const extracted = extractWritePath(args);
  if (!extracted) {
    // Tool is a file write tool but no known path arg matched the allowlist.
    // Log loudly so this gap is visible — as of 2026-05-20, all orion-tools
    // file mutators use `path`. F-006b will replace this string-name
    // allowlist with schema-derived detection.
    log(
      `[mcp-bridge] WARN: ${namespacedName} is a file write tool but no path arg matched allowlist ${PATH_ARG_NAMES.join("|")}`,
    );
    return { allowed: true };
  }

  const deny = (error) => ({
    allowed: false,
    error,
    // Mirror of bridgeMcpTools' McpToolError catch-path conversion — keep in
    // sync so the proxy route returns byte-identical denial envelopes.
    result: {
      content: [{ type: "text", text: error.message }],
      details: {
        error: true,
        code: error.code,
        retryable: error.retryable,
        source: error.source,
      },
    },
  });

  let resolved;
  try {
    resolved = assertSandboxPath(extracted.path, sandboxPolicy.fileRoot);
  } catch (sandboxErr) {
    // SandboxViolationError (traversal / symlink escape) → rewrap as
    // McpToolError so classifyMcpError marks it permanent.
    if (sandboxErr instanceof SandboxViolationError) {
      log(
        `[mcp-bridge] ${namespacedName} sandbox violation: ${sandboxErr.reason}`,
      );
      return deny(
        new McpToolError(
          `MCP tool "${namespacedName}" denied: ${sandboxErr.reason}`,
          {
            code: MCP_ERROR_CODES.DENIED_BY_SANDBOX_FLOOR,
            retryable: false,
            source: "mcp-bridge-sandbox",
            cause: sandboxErr,
          },
        ),
      );
    }
    // Unknown error during path resolution — fail closed.
    return deny(
      new McpToolError(
        `MCP tool "${namespacedName}" sandbox check failed: ${sandboxErr?.message ?? String(sandboxErr)}`,
        {
          code: MCP_ERROR_CODES.DENIED_BY_SANDBOX_FLOOR,
          retryable: false,
          source: "mcp-bridge-sandbox",
          cause: sandboxErr,
        },
      ),
    );
  }

  const writeCheck = isAllowedWrite(resolved, sandboxPolicy.filesystem);
  if (writeCheck.hardBlocked) {
    log(
      `[mcp-bridge] ${namespacedName} denied by sandbox floor: ${extracted.path}`,
    );
    return deny(
      new McpToolError(
        `MCP tool "${namespacedName}" denied: path "${extracted.path}" is blocked by sandbox floor (denyWrite). This is a hard block and cannot be overridden.`,
        {
          code: MCP_ERROR_CODES.DENIED_BY_SANDBOX_FLOOR,
          retryable: false,
          source: "mcp-bridge-sandbox",
        },
      ),
    );
  }
  if (!writeCheck.allowed) {
    // Soft block — path is outside allowWrite. Surface to caller as denied
    // (no prompt at this layer).
    log(
      `[mcp-bridge] ${namespacedName} denied: path outside allowWrite: ${extracted.path}`,
    );
    return deny(
      new McpToolError(
        `MCP tool "${namespacedName}" denied: path "${extracted.path}" is outside the writable sandbox.`,
        {
          code: MCP_ERROR_CODES.DENIED_BY_SANDBOX_FLOOR,
          retryable: false,
          source: "mcp-bridge-sandbox",
        },
      ),
    );
  }
  return { allowed: true };
}

// ─── MCP Server Bridge ────────────────────────────────────────────────────────

/**
 * Bridge an array of MCP tool definitions (Zod-based) to Pi ToolDefinition format.
 *
 * Each MCP tool created via the SDK `tool()` factory has:
 * - name: string
 * - description: string
 * - inputSchema: Zod schema
 * - handler: async function (input) => CallToolResult
 *
 * This function extracts tool definitions from the MCP server factories
 * and converts them to Pi ToolDefinition objects.
 *
 * @param {string} serverName - MCP server name (for namespacing, e.g. 'orion', 'canvas')
 * @param {Array<{name: string, description: string, schema: import('zod').ZodTypeAny, handler: function}>} toolDefs
 *   Array of tool definition objects with name, description, Zod schema, and handler
 * @param {object} deps
 * @param {function} deps.log - Logging function
 * @param {object} [deps.sandboxPolicy] - Optional frozen sandbox policy built once per
 *   query via buildPolicy() from pi-sandbox/policy-loader.mjs. IMPL-004 threads this
 *   through plumbing only — consumption (assertSandboxPath + isAllowedWrite enforcement
 *   on file-path tool args) is added in IMPL-006. Captured by closure so each bridged
 *   tool's execute() can consult the same frozen policy without rebuilding it per call.
 * @returns {Array<import('@earendil-works/pi-coding-agent').ToolDefinition>} Pi ToolDefinition array
 */
export function bridgeMcpTools(serverName, toolDefs, { log, sandboxPolicy } = {}) {
  // IMPL-006: sandboxPolicy is now consumed by the execute() wrapper below for
  // orion-tools file mutator tools (assertSandboxPath + isAllowedWrite checks).
  // The policy is built ONCE per query in handler.mjs (alongside boundCanUseTool —
  // see IMPL-004) and threaded down through buildPiCustomTools → createOrionTools →
  // bridgeMcpTools. The bridge wrapper captures it by closure so each tool's
  // execute() consults the same frozen policy without rebuilding it per call.
  const piTools = [];

  for (const def of toolDefs) {
    try {
      const parameters = toToolSchema(def.schema);
      const toolName = serverName
        ? `mcp__${serverName}__${def.name}`
        : def.name;

      piTools.push({
        name: toolName,
        label: def.name
          .replace(/_/g, " ")
          .replace(/\b\w/g, (c) => c.toUpperCase()),
        description: def.description || "",
        promptSnippet: `${toolName}: ${(def.description || "").slice(0, 120)}`,
        parameters,
        async execute(toolCallId, params, signal, onUpdate, ctx) {
          try {
            // IMPL-006 sandbox enforcement, extracted to enforceWriteSandbox()
            // (P2.3 — shared with InternalMcpManager.callTool so the proxy
            // route enforces the identical floor). Non-mutator tools and
            // non-orion-tools servers return { allowed: true } untouched.
            //
            // The guard's McpToolError is thrown INSIDE the outer try-block so
            // it is caught below and converted to a structured response with
            // details.error=true (matching the existing handler-error pattern).
            // Pi's retry middleware reads details.retryable=false and stops; the
            // model sees a deterministic denial result, never an uncaught throw.
            const guard = enforceWriteSandbox({
              serverName,
              toolName: def.name,
              args: params,
              sandboxPolicy,
              log,
            });
            if (!guard.allowed) throw guard.error;

            const result = await def.handler(params);
            return normalizeToolResult(result);
          } catch (err) {
            // McpToolError from sandbox path above propagates here — preserve
            // structured shape so classifyMcpError keeps the permanent-denial
            // signal (retryable: false). Pi retry middleware will not spin.
            if (err instanceof McpToolError) {
              log(
                `[mcp-bridge] ${toolName} McpToolError: code=${err.code} retryable=${err.retryable}`,
              );
              return {
                content: [{ type: "text", text: err.message }],
                details: {
                  error: true,
                  code: err.code,
                  retryable: err.retryable,
                  source: err.source,
                },
              };
            }
            log(`[mcp-bridge] ${toolName} error: ${err?.message}`);
            return {
              content: [
                { type: "text", text: `Error: ${err?.message ?? String(err)}` },
              ],
              details: { error: true },
            };
          }
        },
      });
    } catch (err) {
      log(
        `[mcp-bridge] Failed to bridge tool ${def.name} from ${serverName}: ${err?.message}`,
      );
    }
  }

  log(
    `[mcp-bridge] Bridged ${piTools.length} tools from MCP server "${serverName}"`,
  );
  return piTools;
}

/**
 * WS-A1.6 — bridge EXTERNAL/web MCP server tools (from .mcp.json) to Pi
 * ToolDefinitions as named `mcp__<server>__<tool>` functions, so non-OpenAI-
 * Responses Pi routes call them directly (no `{tool,args}` proxy envelope).
 *
 * Differs from bridgeMcpTools (internal servers) in two ways:
 *   - The schema is the MCP wire `inputSchema` (already JSON Schema) rather than
 *     a Zod schema — used verbatim as the Pi `parameters` (object-root coerced).
 *   - There is no captured `handler`; execute() routes through the live
 *     `manager.callTool(server, tool, args)` (the same path the proxy's mcpCall
 *     uses), so per-tool permission enforcement still happens at the shared Pi
 *     tool middleware (compose-pi-tool-middleware) like every other Pi tool.
 *
 * @param {object} manager - ExternalMcpManager (has async callTool)
 * @param {string} serverName
 * @param {Array<{name:string, description?:string, inputSchema?:object|null}>} toolDefs
 * @param {object} [deps]
 * @param {function} [deps.log]
 * @returns {Array<import('@earendil-works/pi-coding-agent').ToolDefinition>}
 */
export function bridgeExternalMcpTools(manager, serverName, toolDefs, { log = () => {} } = {}) {
  const piTools = [];
  for (const def of Array.isArray(toolDefs) ? toolDefs : []) {
    if (!def || typeof def.name !== "string" || def.name.length === 0) continue;
    try {
      const toolName = `mcp__${serverName}__${def.name}`;
      let parameters = { type: "object", properties: {} };
      if (def.inputSchema && typeof def.inputSchema === "object") {
        const raw = { ...def.inputSchema };
        delete raw["$schema"];
        parameters = ensureObjectRoot(raw);
      }
      piTools.push({
        name: toolName,
        label: def.name
          .replace(/_/g, " ")
          .replace(/\b\w/g, (c) => c.toUpperCase()),
        description: def.description || "",
        promptSnippet: `${toolName}: ${(def.description || "").slice(0, 120)}`,
        parameters,
        async execute(toolCallId, params, signal, onUpdate, ctx) {
          try {
            const result = await manager.callTool(serverName, def.name, params || {});
            return normalizeToolResult(result);
          } catch (err) {
            if (err instanceof McpToolError) {
              log(
                `[mcp-bridge:external] ${toolName} McpToolError: code=${err.code} retryable=${err.retryable}`,
              );
              return {
                content: [{ type: "text", text: err.message }],
                details: {
                  error: true,
                  code: err.code,
                  retryable: err.retryable,
                  source: err.source,
                },
              };
            }
            log(`[mcp-bridge:external] ${toolName} error: ${err?.message}`);
            return {
              content: [
                { type: "text", text: `Error: ${err?.message ?? String(err)}` },
              ],
              details: { error: true },
            };
          }
        },
      });
    } catch (err) {
      log(
        `[mcp-bridge:external] Failed to bridge tool ${def.name} from ${serverName}: ${err?.message}`,
      );
    }
  }
  log(
    `[mcp-bridge:external] Bridged ${piTools.length} external tools from MCP server "${serverName}"`,
  );
  return piTools;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

// ─── MCP Tool Definition Extractor ───────────────────────────────────────────

/**
 * Extract MCP tool definitions from internal MCP server factories without
 * actually creating SDK MCP servers. Uses a capturing tool() mock that
 * records (name, description, schema, handler) tuples — same logic the
 * SDK uses but produces plain JS objects suitable for bridgeMcpTools().
 *
 * Servers extracted (in priority order):
 *   1. orion        — memory tools (knowledge_search, recall, user_profile, ...)
 *   2. canvas       — canvas_update, sheet_operation
 *   3. orion-tools  — edit_file/write_file/read_file/team_msg/delegate_to_cli
 *
 * Notes:
 *   - `services` (Composio) is NOT extracted here. Composio cold-start is
 *     10–30s; gating happens upstream via `needsComposio` in buildPiCustomTools.
 *   - There is no schedule-management MCP on the Pi path: cron management
 *     migrated to the `orion cron` CLI in Phase 6.
 *
 * @param {object} deps
 * @param {function} deps.log - Logging function
 * @param {function|null} deps.invoke - Memory invoke bridge (null in cron)
 * @param {function} [deps.emit] - IPC emit (no-op in cron)
 * @param {function} [deps.getRequestId] - Returns current request id
 * @param {function} [deps.getConversationId] - Returns current conversation id
 * @param {string} deps.cwd - Effective working directory
 * @returns {Promise<Array<{serverName: string, tools: Array<{name: string, description: string, schema: object, handler: function}>}>>}
 */
export async function extractMcpToolDefs({
  log: logFn,
  invoke,
  emit,
  getRequestId,
  getConversationId,
  cwd,
  // Phase 3a (MEM-01): per-agent `remember` accumulation tool. Threaded to
  // createMemoryMcpServer so the bridged Pi `remember` writes to the correct
  // per-agent bundle. Null defaults → default-Orion bucket / skip-when-no-vault.
  agentSlug = null,
  vaultRoot = null,
}) {
  const results = [];

  // Spec 2 (mega-plan Task 5): the raw defs come from the factories' own
  // `buildXToolDefs` builders — the SAME source of truth the neutral catalog
  // (query/neutral-mcp-catalog.mjs) uses. No capturing tool()/createSdkMcpServer
  // shims, no factory re-invocation with dummy SDK factories. The defs may
  // carry `annotations` (available to Pi but deliberately UNUSED here —
  // bridging/proxying reads only name/description/schema/handler).

  const log = logFn || (() => {});
  const noopEmit = emit || (() => {});
  const noopRid = getRequestId || (() => "");
  const noopCid = getConversationId || (() => "");
  const safeInvoke = invoke || (() => Promise.resolve([]));

  // 1. Memory tools (orion server). NOTE: no sessionType/spawnDepth/allowSpawn
  //    threading — the Pi surface keeps the factory's fail-safe defaults, so
  //    `spawn_session` is never registered here (Pi has spawn_subagent).
  try {
    const { buildMemoryToolDefs } = await import("../memory/tools.mjs");
    const tools = buildMemoryToolDefs({
      log,
      invoke: safeInvoke,
      emit: noopEmit,
      getRequestId: noopRid,
      getConversationId: noopCid,
      // Phase 3a (MEM-01): forward per-agent memory context so the bridged
      // Pi `remember` handler writes to the right bundle.
      agentSlug,
      vaultRoot,
    });
    if (tools?.length > 0) {
      results.push({ serverName: "orion", tools });
    }
  } catch (err) {
    log(`[mcp-bridge:extract] Memory tools extraction failed: ${err?.message}`);
  }

  // 2. Canvas tools
  try {
    const { buildCanvasToolDefs } =
      await import("../canvas/canvas-tools.mjs");
    const tools = buildCanvasToolDefs({ log });
    if (tools?.length > 0) {
      results.push({ serverName: "canvas", tools });
    }
  } catch (err) {
    log(`[mcp-bridge:extract] Canvas tools extraction failed: ${err?.message}`);
  }

  // 3. Orion tools (edit_file, write_file, team_msg, delegate_to_cli, ...)
  try {
    const { buildOrionToolsToolDefs } =
      await import("../ccw/orion-tools-mcp-server.mjs");
    const tools = buildOrionToolsToolDefs({
      log,
      cwd,
      getRequestId: noopRid,
    });
    if (tools?.length > 0) {
      results.push({ serverName: "orion-tools", tools });
    }
  } catch (err) {
    log(`[mcp-bridge:extract] Orion tools extraction failed: ${err?.message}`);
  }

  const totalTools = results.reduce((sum, r) => sum + r.tools.length, 0);
  log(
    `[mcp-bridge:extract] Extracted ${totalTools} tools from ${results.length} MCP servers`,
  );
  return results;
}

// ─── Pi Custom Tools Composer ────────────────────────────────────────────────

/**
 * Build the canonical Pi customTools array used by both interactive Pi
 * (handler.mjs) and cron Pi (cron/executor.mjs). This is the single source
 * of truth for which Orion MCP tools land in a Pi agent session.
 *
 * Behavior:
 *   - extractMcpToolDefs() collects `orion`, `canvas`, `orion-tools`.
 *   - createOrionTools() (from pi-tools.mjs) adds direct Pi tools
 *     (knowledge_search, spawn_subagent, ask_user_question, TodoWrite,
 *      switch_model, MCP proxy) and bridges the extracted tool defs.
 *   - When `needsComposio` is false, any `mcp__services__*` tools that may
 *     have been bridged are filtered out so cron jobs that don't need
 *     Composio don't pay its 10-30s cold-start.
 *   - memoryInvoke / taskInvoke are tolerated as null — cron has no UI
 *     session tracker; affected tools either no-op or are skipped (see
 *     createOrionTools — knowledge_search is gated on `invoke`).
 *
 * @param {object} deps
 * @param {Set<string>|string[]} [deps._internalServerHint] - Advisory-only hint used for a
 *   log message. DOES NOT filter the tool surface — extractMcpToolDefs always extracts all
 *   registered servers regardless of this value. Leading underscore signals advisory.
 *   Kept for future filtering if needed; passing a subset will NOT scope the tool surface.
 * @param {boolean} [deps.needsComposio=false] - When false, strip mcp__services__* tools
 * @param {string} deps.conversationId - Conversation id (cron uses `cron_${job.id}`)
 * @param {string} deps.requestId - Request id (cron uses `cron_${job.id}`)
 * @param {function} [deps.emit] - IPC emit. Cron should pass `() => {}`
 * @param {function} deps.log - Logging function
 * @param {function|null} [deps.memoryInvoke] - Rust memory IPC bridge; null in cron is OK
 * @param {function|null} [deps.taskInvoke] - Reserved for future; null-tolerant
 * @param {string} deps.cwd - Effective working directory (resource discovery)
 * @param {{engine:'pi', provider:string, modelId:string}} [deps.route] - Pi routing
 * @param {string} [deps.effort] - Effort level for spawn_subagent thinking
 * @param {string} [deps.agentsDir] - Path to prompts/agents (enables spawn_subagent + agents_list/info)
 * @param {object} [deps.mcpManager] - External MCP manager (.mcp.json — interactive only)
 * @param {object} [deps.capabilities] - User capability preferences
 * @param {string[]} [deps.skillsPaths] - Skill discovery roots (ResourceLoader). Forwarded to
 *   spawn_subagent so child sessions inherit skill availability (ISS-20260420-005 fix).
 * @param {function} [deps.canUseTool] - IMPL-004: Optional closure-bound permission gate
 *   built per query from createCanUseTool (permissions/canUseTool.mjs; chat queries
 *   build it in query/build-permission-context.mjs). Forwarded into createOrionTools and ultimately to
 *   applyPermissionMiddleware so per-tool permission decisions consult that closure.
 *   Consumed in IMPL-005 (Pi classifyTool delegation for mcp__* tools).
 * @param {object} [deps.sandboxPolicy] - IMPL-004: Optional frozen sandbox policy built
 *   once per query in runPiEngineFresh (engine/pi-session-host.mjs) via buildPolicy({userOverride,
 *   enabled, fileRoot, log}) from pi-sandbox/policy-loader.mjs. Forwarded to bridgeMcpTools so the bridge
 *   wrapper can enforce assertSandboxPath + isAllowedWrite on MCP-bridged file tools
 *   without rebuilding the policy per tool call. Consumed in IMPL-006.
 * @param {boolean} [deps.proxyInternalMcp] - Phase 5b (lite-plan/mcp-proxy-model-gate-2026-04-29):
 *   When omitted, the default is route-aware — resolves to `isOpenAiResponsesModel(route)`
 *   so OpenAI Responses-API providers (`openai`, `openai-codex`, `azure-openai-responses`)
 *   get proxy mode and every other provider (Gemini, OpenRouter, Anthropic-via-Pi, …) gets
 *   the legacy 37-tool bridged surface. Phase 5 (PEX-extend-mcp-proxy-internal) defaulted
 *   this flag to `true` unconditionally; Phase 5b makes the default route-conditional.
 *   When TRUE (explicit), internal SDK MCP servers (`orion`, `canvas`, `orion-tools`)
 *   are NOT pre-registered as `mcp__<server>__<tool>` tools. Instead, an `InternalMcpManager`
 *   is constructed and federated with the external `mcpManager` via a `CombinedMcpManager`,
 *   and the existing `mcp` proxy brokers all of them via search → describe → call. This keeps
 *   the OpenAI strict-validator from ever seeing internal tool schemas at session start
 *   (e.g. `context_cache`'s discriminatedUnion).
 *   When FALSE (explicit escape hatch / legacy mode), the original behavior is preserved:
 *   each internal tool is bridged into `mcp__<server>__<tool>` and registered upfront.
 * @returns {Promise<{
 *   tools: Array<import('@earendil-works/pi-coding-agent').ToolDefinition>,
 *   toolsRef: { current: Array },
 *   sessionRef: { current: any },
 *   mcpToolDefs: Array<{serverName:string, tools:Array<object>}>,
 * }>}
 */
export async function buildPiCustomTools({
  _internalServerHint,
  needsComposio = false,
  conversationId,
  requestId,
  emit,
  getRequestId,
  getConversationId,
  getRunPolicyContext,
  getSubagentWriter,
  log,
  memoryInvoke = null,
  taskInvoke = null, // reserved — currently unused by createOrionTools
  cwd,
  runPolicyContext,
  route,
  effort,
  agentsDir,
  // Subagent-dispatch fix: plugin+vault agent dir set. Forwarded to
  // createOrionTools → createSpawnSubagentTool (sharedOpts → runSubagent →
  // getAgentDefForSubagent) AND agents_list / agent_info so all three Pi
  // agent surfaces resolve plugin/vault agents directly instead of depending
  // on the clobberable module-global _cachedAdditionalDirs.
  additionalAgentsDirs = [],
  mcpManager,
  capabilities,
  // Child-local sandbox factory inputs. `sandboxPolicy` below is the built
  // MCP bridge guard and is intentionally a different shape/lifecycle.
  sandboxPolicyOverride = capabilities?.pi_sandbox,
  sandboxEnabled = sandboxPolicyOverride?.enabled !== false,
  accessMode = 'sandboxed',
  securityProfileRevision = ACCESS_POLICY_REVISION,
  activeRules = [],
  // #587 Phase C2 review: the `mcp` proxy gate is the fourth containment
  // entry point — it needs the same grants the middleware receives.
  pathGrants = [],
  projectPath = null,
  userAvailable = true,
  // Per-query first-token CLI policy inherited by spawn_subagent children.
  commandPrefixBypass = [],
  deniedCommandPrefixes = [],
  // ISS-20260420-005: forwarded to createOrionTools → createSpawnSubagentTool →
  // sharedOpts → runSubagent → runSingleAttempt → createAgentSession, so
  // subagent sessions inherit the same skill roots as the parent Pi session.
  skillsPaths,
  // IMPL-016: R2 subagent JSONL writer — forwarded to createOrionTools →
  // createSpawnSubagentTool → sharedOpts → runSubagent → runSingleAttempt.
  subagentWriter = null,
  // TASK-002 (b): parent Pi session type ('cron' for cron/autopilot). Forwarded
  // to createOrionTools → createSpawnSubagentTool so spawned subagents derive
  // `isBackground = sessionType === 'cron'`. Same forwarding pattern as
  // skillsPaths/subagentWriter above.
  sessionType,
  // IMPL-004: closure-bound canUseTool built per query by the createCanUseTool
  // factory (chat: query/build-permission-context.mjs). Threaded through to createOrionTools →
  // applyPermissionMiddleware so Pi mcp__* permission decisions consult that
  // closure. Consumed in IMPL-005.
  canUseTool,
  // IMPL-004: frozen sandbox policy built once per query via buildPolicy() in
  // runPiEngineFresh (engine/pi-session-host.mjs). Forwarded to bridgeMcpTools so the bridge wrapper can
  // enforce denyWrite floor on MCP-bridged file tool args. Consumed in IMPL-006.
  sandboxPolicy,
  // P1.1 (PLAN-mcp-dual-engine-alignment, G1): proxy permission-gate context.
  // internalServers = the auto-trusted Set from the per-query catalog build
  // (query/neutral-mcp-catalog.mjs);
  // permissionMode = 'default' | 'bypassPermissions' | 'plan'. When
  // permissionMode is provided, createOrionTools arms the `mcp` proxy's
  // per-tool gate (decideMcpToolPermission before manager.callTool).
  internalServers,
  permissionMode,
  // P3.2 (G19): server names DEFINED in external .mcp.json config — forwarded
  // to createOrionTools so the `mcp` proxy gate de-trusts name-colliding
  // external entries (a vault server named 'docs' never claims baked-in trust).
  externallyDefinedServers,
  // Phase 5b (lite-plan/mcp-proxy-model-gate-2026-04-29). When omitted,
  // resolve route-awarely below. See JSDoc above.
  proxyInternalMcp,
  // D11/D13 (PLAN-askuserquestion-v2 1a.1): non-interactive parent context —
  // forwarded to createOrionTools so ask_user_question auto-denies instead of
  // hanging on a questionRequest nobody consumes (cron/autopilot/bot).
  noUserAvailable = false,
  // Explicit escape hatch for a future audited no-user permission path.
  // Default false keeps flattened external definitions out of background
  // sessions, whose custom tools do not pass through interactive middleware.
  noUserExternalToolsPermissionSafe = false,
  // P3-f (dual-engine plugins): raw plugin script-tool defs in the same
  // `[{serverName: 'plugin-<name>', tools: [{name,description,schema,handler}]}]`
  // shape extractMcpToolDefs returns. Appended to the internal tool defs so they
  // bridge alongside orion/canvas/orion-tools. The R2 dedup bypass in
  // pi-tools.mjs preserves their full `mcp__plugin-{name}__{tool}` names.
  pluginToolDefs = [],
  // Phase 3a (MEM-01): per-agent `remember` accumulation context. Forwarded to
  // extractMcpToolDefs → createMemoryMcpServer so the bridged Pi `remember`
  // writes to the bound agent's bundle. Null → default-Orion / skip-no-vault.
  agentSlug = null,
  vaultRoot = null,
  // Spec 6 (A5 — the M4 cutover): when true, the bridged MCP-group output is
  // RETIRED from the returned tool surface — createOrionTools builds only the
  // residue (bare knowledge_search, agents_list/agent_info, TodoWrite,
  // switch_model, the compact `mcp` proxy per today's gating) and the
  // spawn_subagent/ask_user_question registrations move to the package
  // adapters. The gate-filtered group defs are returned as `packageSurface`
  // (M7 — proxy suppression, flatten cap, no-user suppression, composio
  // strip all applied HERE, upstream of the policy-free package) together
  // with `adapterDelegates` (the REAL pi-tools definitions the host service
  // closures execute).
  packageMode = false,
  // Dependency seam for fail-closed extraction tests. Production callers use
  // the module implementation; accepting an injected extractor avoids global
  // module mocks that can mask manager-containment behavior.
  _extractMcpToolDefs = extractMcpToolDefs,
} = {}) {
  const logFn = log || (() => {});
  const safeEmit = emit || (() => {});
  const safeGetRequestId =
    typeof getRequestId === "function" ? getRequestId : () => requestId || "";
  const safeGetConversationId =
    typeof getConversationId === "function"
      ? getConversationId
      : () => conversationId || "";

  // Phase 5b: when caller didn't pass an explicit value, derive it from the
  // Pi route. Callers that pass `true` or `false` explicitly are honored as
  // the escape hatch.
  if (typeof proxyInternalMcp !== "boolean") {
    // Lazy import to avoid a hard cycle (model-router has zero deps but
    // mcp-bridge is heavy — keep the boundary clean).
    const { isOpenAiResponsesModel } = await import("./model-router.mjs");
    proxyInternalMcp = isOpenAiResponsesModel(route);
  }
  const restrictNoUserExternalTools =
    noUserAvailable && noUserExternalToolsPermissionSafe !== true;

  // 1. Extract MCP tool defs (orion + canvas + orion-tools).
  //    We always extract — even in proxy mode — because the InternalMcpManager
  //    needs the captured tool defs to back the proxy's search/describe/call.
  const mcpToolDefs = await _extractMcpToolDefs({
    log: logFn,
    invoke: memoryInvoke,
    emit: safeEmit,
    getRequestId: safeGetRequestId,
    getConversationId: safeGetConversationId,
    cwd,
    // Phase 3a (MEM-01): forward per-agent memory context to the orion server.
    agentSlug,
    vaultRoot,
  });

  // P3-f: append plugin script-tool defs so they bridge alongside the internal
  // MCP servers (or, in proxy mode, are discoverable via the InternalMcpManager).
  // Their `serverName` is `plugin-<name>`, which pi-tools.mjs's R2 bypass treats
  // as never-deduped so the full `mcp__plugin-{name}__{tool}` name survives.
  if (Array.isArray(pluginToolDefs) && pluginToolDefs.length > 0) {
    mcpToolDefs.push(...pluginToolDefs);
    logFn(
      `[mcp-bridge:buildPi] + ${pluginToolDefs.length} plugin tool server(s): ${pluginToolDefs.map((d) => d.serverName).join(", ")}`,
    );
  }

  // 1b. Phase 5: when proxy mode is on, hide the internal tools behind the
  //     proxy by building an InternalMcpManager + CombinedMcpManager and
  //     passing the combined manager to createOrionTools (so the proxy is
  //     registered against it). We pass an empty `mcpToolDefs` to
  //     createOrionTools so the bridge step skips them.
  //
  //     When off (legacy/escape hatch), behaviour is unchanged: the tool
  //     defs are passed through and the bridge registers each one as
  //     `mcp__<server>__<tool>`.
  let effectiveMcpToolDefs = mcpToolDefs;
  let effectiveMcpManager = mcpManager;

  if (proxyInternalMcp && Array.isArray(mcpToolDefs) && mcpToolDefs.length > 0) {
    const { InternalMcpManager } = await import("./internal-mcp-manager.mjs");
    const { CombinedMcpManager } = await import("./combined-mcp-manager.mjs");
    // P2.3 (G4): thread sandboxPolicy so the proxy route enforces the same
    // write-guard floor the bridged route does (enforceWriteSandbox in
    // InternalMcpManager.callTool).
    const internalManager = new InternalMcpManager(mcpToolDefs, {
      log: logFn,
      sandboxPolicy,
    });
    effectiveMcpManager = restrictNoUserExternalTools
      ? internalManager
      : new CombinedMcpManager(mcpManager || null, internalManager, {
          log: logFn,
        });
    effectiveMcpToolDefs = []; // skip bridging — proxy handles discovery
    logFn(
      `[mcp-bridge:buildPi] proxyMode=on internalServers=${internalManager.serverNames.length} externalServers=${restrictNoUserExternalTools ? 0 : (mcpManager ? mcpManager.serverNames.length : 0)} internalOnly=${restrictNoUserExternalTools}`,
    );
  } else if (proxyInternalMcp && restrictNoUserExternalTools) {
    // In a no-user context, an empty/failed internal extraction must never
    // leave the caller-supplied external manager behind the proxy. Autopilot
    // uses bypassPermissions for trusted internal tools, so retaining that
    // manager here would silently convert an extraction failure into external
    // tool authorization.
    effectiveMcpManager = null;
    effectiveMcpToolDefs = [];
    logFn(
      "[mcp-bridge:buildPi] proxyMode=on internal extraction empty; external MCP disabled (no-user fail-closed)",
    );
  } else if (!proxyInternalMcp) {
    logFn(
      `[mcp-bridge:buildPi] proxyMode=off (legacy) — bridging ${mcpToolDefs.length} internal MCP servers as mcp__<server>__<tool>`,
    );
  }

  // WS-A1.6 — on non-OpenAI-Responses routes, FLATTEN external/web MCP server
  // tools as named `mcp__<server>__<tool>` functions too (not just internal),
  // and drop the `{tool,args}` proxy envelope. Sourced CONNECTION-FREE from the
  // on-disk snapshots (eager listTools only for non-OAuth stdio servers, never
  // OAuth http). OAuth servers with no snapshot are DEFERRED — createOrionTools
  // keeps a minimal lazy `mcp` connect path for those (one server, one browser).
  let externalMcpToolDefs = [];
  let deferredOAuthServers = [];
  // SID-174: above this external tool count, skip eager flattening and fall
  // back to the lazy `mcp` proxy (search→describe→call) — one compact tool
  // instead of N named schemas in every turn's context. Env escape hatch.
  const EXTERNAL_FLATTEN_MAX = Number(process.env.ORION_MCP_FLATTEN_MAX ?? 60);
  let externalProxyFallback = false;
  if (restrictNoUserExternalTools && !proxyInternalMcp) {
    logFn(
      "[mcp-bridge:buildPi] Skipped external MCP enumeration in no-user context",
    );
  } else if (!proxyInternalMcp && effectiveMcpManager && typeof effectiveMcpManager.getFlattenableToolDefs === "function") {
    try {
      const flat = await effectiveMcpManager.getFlattenableToolDefs({
        // No eager connects on cron/autopilot dispatch (sessionType==='cron');
        // snapshot-only flatten there keeps the no-connect parity guarantee.
        eagerStdio: sessionType !== "cron",
      });
      externalMcpToolDefs = Array.isArray(flat?.defs) ? flat.defs : [];
      deferredOAuthServers = Array.isArray(flat?.deferredOAuthServers)
        ? flat.deferredOAuthServers
        : [];
      const flatCount = externalMcpToolDefs.reduce((n, d) => n + d.tools.length, 0);
      const schemaTokens = estimateToolSchemaTokens(externalMcpToolDefs);
      if (flatCount > EXTERNAL_FLATTEN_MAX) {
        // SID-174 lazy-exposure gate. Deterministic per turn (defs come from
        // stable snapshots). Internal tools stay flattened regardless —
        // they're curated and small. deferredOAuthServers keep working: the
        // proxy covers them naturally.
        externalProxyFallback = true;
        externalMcpToolDefs = [];
        logFn(
          `[mcp-bridge:buildPi] external tool count ${flatCount} > ${EXTERNAL_FLATTEN_MAX} — using lazy mcp proxy (≈${schemaTokens} schema tokens avoided)`,
        );
      } else {
        logFn(
          `[mcp-bridge:buildPi] WS-A1.6 flatten — ${flatCount} external tool(s) from ${externalMcpToolDefs.length} server(s) (≈${schemaTokens} schema tokens); deferred OAuth: ${deferredOAuthServers.join(", ") || "(none)"}`,
        );
      }
    } catch (err) {
      logFn(`[mcp-bridge:buildPi] WS-A1.6 flatten failed: ${err?.message ?? err}`);
    }
  }

  // 2. Compose Pi-shaped customTools via createOrionTools()
  // Lazy import to break a hypothetical cycle (pi-tools.mjs imports from
  // mcp-bridge.mjs already).
  // NOTE: namespace import — the delegate factories are read only in
  // packageMode so legacy test doubles that mock a partial pi-tools surface
  // (createOrionTools/populateChildToolset only) keep working.
  const piToolsModule = await import("./pi-tools.mjs");
  const { createOrionTools } = piToolsModule;
  const proxyServerAllowlist =
    restrictNoUserExternalTools
      ? new Set(
          proxyInternalMcp && Array.isArray(effectiveMcpManager?.serverNames)
            ? effectiveMcpManager.serverNames
            : [],
        )
      : null;
  const { tools, toolsRef, sessionRef } = createOrionTools({
    invoke: memoryInvoke,
    log: logFn,
    mcpToolDefs: packageMode ? [] : effectiveMcpToolDefs,
    cwd,
    runPolicyContext,
    route,
    effort,
    agentsDir,
    additionalAgentsDirs,
    emit: safeEmit,
    getRequestId: safeGetRequestId,
    getConversationId: safeGetConversationId,
    getRunPolicyContext,
    getSubagentWriter,
    mcpManager: effectiveMcpManager,
    capabilities,
    sandboxPolicyOverride,
    sandboxEnabled,
    accessMode,
    securityProfileRevision,
    activeRules,
    pathGrants,
    projectPath,
    userAvailable,
    commandPrefixBypass,
    deniedCommandPrefixes,
    skillsPaths,
    subagentWriter,
    sessionType,
    // IMPL-004: forward canUseTool + sandboxPolicy. createOrionTools uses
    // canUseTool for applyPermissionMiddleware threading (IMPL-005 consumption)
    // and forwards sandboxPolicy to its internal bridgeMcpTools() call
    // (IMPL-006 consumption).
    canUseTool,
    sandboxPolicy,
    // P1.1: arm the `mcp` proxy permission gate (see param JSDoc above).
    internalServers,
    permissionMode,
    // P3.2 (G19): reserved-name de-trust set (see param JSDoc above).
    externallyDefinedServers,
    // WS-A1.6: flatten external/web tools as named mcp__<server>__<tool> on
    // non-proxy routes; gate the `mcp` proxy tool on proxy mode (+ a lazy
    // connect path for deferred un-authed OAuth servers).
    proxyInternalMcp,
    externalMcpToolDefs: packageMode ? [] : externalMcpToolDefs,
    deferredOAuthServers,
    // SID-174: threshold tripped — register the lazy `mcp` proxy for the
    // external surface even though this is a flatten (non-proxy) route.
    forceExternalProxy: externalProxyFallback,
    noUserExternalToolsPermissionSafe,
    proxyServerAllowlist,
    // D11/D13 (PLAN-askuserquestion-v2 1a.1): background-context auto-deny.
    noUserAvailable,
    // Spec 6 (A5 — M6): spawn_subagent + ask_user_question move to the
    // package adapter column in packageMode.
    omitAdapterOwnedTools: packageMode,
  });

  // Spec 6 (A5): the package surface + adapter delegates. Groups here carry
  // EXACTLY what today's composition would have bridged/flattened — the
  // parity oracle (pi-package-cutover-parity.spec.ts) locks the equality.
  let packageSurface = null;
  let adapterDelegates = null;
  if (packageMode) {
    const exposeExternal =
      !noUserAvailable || noUserExternalToolsPermissionSafe === true;
    const stripComposio = (groups) =>
      needsComposio
        ? groups
        : groups.filter((group) => group.serverName !== "services");
    packageSurface = {
      // Proxy mode: internal groups ride the compact host proxy, never the
      // package (effectiveMcpToolDefs is already [] there — M7).
      internalGroups: stripComposio(effectiveMcpToolDefs),
      externalGroups:
        mcpManager && exposeExternal ? stripComposio(externalMcpToolDefs) : [],
    };
    adapterDelegates = {
      spawnSubagent:
        route && cwd
          ? piToolsModule.createSpawnSubagentTool({
              log: logFn,
              cwd,
              runPolicyContext,
              getRunPolicyContext,
              route,
              effort,
              agentsDir,
              additionalAgentsDirs,
              toolsRef,
              emit: safeEmit,
              getRequestId: safeGetRequestId,
              getConversationId: safeGetConversationId,
              skillsPaths,
              subagentWriter,
              getSubagentWriter,
              sessionType,
              canUseTool,
              noUserAvailable,
              capabilities,
              sandboxPolicyOverride,
              sandboxEnabled,
              accessMode,
              securityProfileRevision,
              activeRules,
              projectPath,
              userAvailable,
              commandPrefixBypass,
              deniedCommandPrefixes,
            })
          : null,
      askUserQuestion: piToolsModule.createAskUserQuestionTool({
        emit: safeEmit,
        getRequestId: safeGetRequestId,
        getConversationId: safeGetConversationId,
        log: logFn,
        noUserAvailable,
      }),
    };
  }

  // 3. needsComposio gate — strip Composio tools if the job doesn't need them.
  // Composio cold-start is 10-30s. Even though extractMcpToolDefs doesn't
  // currently produce `services` tools, future code paths (or external
  // mcpToolDefs) may; this filter keeps the contract stable.
  let finalTools = tools;
  if (!needsComposio) {
    const beforeCount = finalTools.length;
    finalTools = finalTools.filter(
      (t) => !String(t.name || "").startsWith("mcp__services__"),
    );
    const stripped = beforeCount - finalTools.length;
    if (stripped > 0) {
      logFn(
        `[mcp-bridge:buildPi] needsComposio=false → stripped ${stripped} mcp__services__* tools`,
      );
    }
  }

  // Advisory log — _internalServerHint is informational for callers that want
  // to assert which servers are present. We don't enforce because Pi may
  // bridge tools from servers not declared by the caller. Leading underscore
  // signals advisory-only; this does NOT filter the tool surface.
  if (_internalServerHint) {
    const declared = Array.isArray(_internalServerHint)
      ? _internalServerHint
      : [..._internalServerHint];
    logFn(
      `[mcp-bridge:buildPi] internal server hint (advisory): declared=${declared.join(",") || "(none)"} bridged=${mcpToolDefs.map((d) => d.serverName).join(",") || "(none)"}`,
    );
  }

  const mcpExposure = buildPiMcpExposureSnapshot({
    serverNames: effectiveMcpManager?.serverNames || [],
    tools: finalTools,
    externalMcpToolDefs,
    deferredOAuthServers,
    externalProxyFallback,
    externalFlattenMax: EXTERNAL_FLATTEN_MAX,
    proxyInternalMcp,
  });

  return {
    tools: finalTools,
    toolsRef,
    sessionRef,
    mcpToolDefs,
    mcpExposure,
    packageSurface,
    adapterDelegates,
  };
}

/**
 * Normalize a tool result to Pi's expected format.
 * MCP tool handlers return various shapes — this normalizes to
 * { content: [{ type: 'text', text: string }], details?: object }
 *
 * Exported so `internal-mcp-manager.mjs` can reuse the same normalization
 * logic (DRY — single source of truth for bridged + proxy result shape).
 *
 * @param {any} result - Raw result from MCP tool handler
 * @returns {{ content: Array<{type: string, text: string}>, details?: object }}
 */
export function normalizeToolResult(result) {
  // Already in Pi/MCP format: { content: [{ type: 'text', text }] }
  if (result?.content && Array.isArray(result.content)) {
    return result;
  }

  // String result
  if (typeof result === "string") {
    return { content: [{ type: "text", text: result }] };
  }

  // Object result — serialize to JSON
  if (result && typeof result === "object") {
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  }

  // Fallback
  return { content: [{ type: "text", text: String(result ?? "") }] };
}
