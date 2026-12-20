/**
 * canUseTool - Main Permission Callback for SDK
 *
 * Engine-neutral access-profile enforcement for Claude SDK tools.
 * Sandboxed and Unrestricted share hard floors and explicit rules; only
 * containment and the ordinary default approval behavior differ.
 *
 * ARCHITECTURE: createCanUseTool(ctx) is a factory that returns a bound canUseTool function.
 * All per-query state (requestId, conversationId, projectPath, rule snapshot)
 * is captured in the closure at factory creation time. This eliminates the global mutable state
 * race condition where concurrent SDK queries could overwrite each other's context.
 */

import { emit, log } from '../protocol/emit.mjs';
import { parseMcpToolName } from '../tool-naming.mjs';
// Shared MCP adapter drives Claude named tools, Pi named tools, and the Pi
// proxy gate; it consumes the query-scoped authoritative rule snapshot.
import { decideMcpToolPermission } from './mcp-tool-decision.mjs';
import { resolveAndRecordToolAccess } from './resolve-and-record-tool-access.mjs';
import { waitForPermissionResponse, waitForQuestionResponse } from './pending.mjs';
import {
  getDangerLevel,
  extractDangerPatterns,
  sanitizeInput,
} from './danger.mjs';
import { getToolHardDenyReason } from './hard-floor.mjs';
import { pauseLockTimer, resumeLockTimer } from '../query/active-queries.mjs';
import { resolve, normalize } from 'path';
import { realpathSyncSafe } from '../engine/pi-sandbox/path-policy.mjs';
import { buildPermissionRequestEvent } from './permission-request-event.mjs';
// #587 Phase C (D7): the ONE containment seam shared with the named-tool
// middleware and the `mcp` proxy gate.
import {
  containmentForObligations,
  enumerateResourceObligations,
  toWireObligations,
} from '../engine/pi-sandbox/canonical-path-policy.mjs';

/**
 * Synthetic tool names raised by the sandbox prompt bridge
 * (engine/pi-sandbox/prompt-bridge.mjs). The bridge has ALREADY assessed the
 * path against the canonical policy; the prompt is the outside-root
 * approval itself. Saved tool rules must never suppress it (D2: a tool-wide
 * allow cannot expand containment), and containment must not be recomputed
 * here (the resolver would deny `outside` instead of prompting).
 */
const SANDBOX_PROMPT_TOOL = /^pi-sandbox-(?:read|write|bash|network)$/;

/**
 * Extract file path from tool input.
 * Different tools use different parameter names.
 * Ported from folder.mjs:extractFilePathFromInput.
 */
export function extractToolPath(toolName, input) {
  if (!input) return null;
  if (input.file_path) return input.file_path;
  if (input.path) return input.path;

  // Glob: extract base path before wildcard characters
  if (toolName === 'Glob' && input.pattern) {
    const pattern = input.pattern;
    const firstWildcard = Math.min(
      pattern.includes('*') ? pattern.indexOf('*') : Infinity,
      pattern.includes('?') ? pattern.indexOf('?') : Infinity,
    );
    if (firstWildcard !== Infinity) {
      const basePath = pattern.substring(0, pattern.lastIndexOf('/', firstWildcard));
      return basePath || null;
    }
    return pattern;
  }

  // Bash: can't reliably extract a path from shell commands
  if (toolName === 'Bash') return null;

  return null;
}

/**
 * Check if a file path is within the project directory.
 * Handles trailing slashes, normalizes paths, and guards against
 * directory traversal (e.g., /myapp-backup must NOT match /myapp).
 */
export function isWithinProject(filePath, projectPath) {
  if (!filePath || !projectPath) return false;
  const normalizedFile = normalize(resolve(filePath));
  const normalizedProject = normalize(resolve(projectPath));
  return normalizedFile.startsWith(normalizedProject + '/') || normalizedFile === normalizedProject;
}

/**
 * createCanUseTool - Factory that creates a closure-bound canUseTool function.
 *
 * Instead of reading global mutable state (getCurrentRequestId(), etc.), each
 * canUseTool instance captures its per-query context at creation time. This
 * eliminates race conditions when multiple SDK queries run concurrently.
 *
 * @param {object} ctx - Per-query context captured in the closure
 * @param {string} ctx.requestId - The IPC request ID for this query
 * @param {string|null} ctx.conversationId - The conversation ID
 * @param {string|null} ctx.projectPath - The effective project path (null = ad-hoc)
 * @param {string} [ctx.timeoutTier] - (deprecated) No longer used — permission requests wait indefinitely.
 * @param {Set<string>|null} ctx.internalServers - Set of Orion-created MCP server names
 * @param {Set<string>|null} [ctx.externallyDefinedServers] - P3.2 (G19): server names
 *   DEFINED in external .mcp.json config (from buildNeutralMcpCatalog, captured by
 *   reference like internalServers). Skips the trusted-server short-circuit AND
 *   the baked-in 'low' danger classification for name-colliding external entries.
 * @returns {Function} Bound canUseTool(toolName, input) function
 */
/**
 * Task 9: log a typed, scrubbed permission-denied diagnostic WITHOUT changing
 * the decision. The caller returns the original `decision` unchanged, so the
 * allow/deny outcome is untouched. Mirrors the background-policy path;
 * best-effort, log-only, never a new user-facing event.
 *
 * @param {string} toolName
 * @param {{behavior?: string, message?: string}} decision
 */
async function logDeniedDiagnostic(toolName, decision) {
  try {
    const { permissionDeniedFromDecision, scrubCredentialShapes } = await import(
      '../engine/pi-errors.mjs'
    );
    const typed = permissionDeniedFromDecision(toolName, decision);
    if (typed) {
      log(`[pi-errors] ${typed.code}: ${toolName} — ${scrubCredentialShapes(typed.message)}`);
    }
  } catch {
    /* diagnostics are best-effort — never affect the decision */
  }
}

export function createCanUseTool(ctx) {
  const {
    requestId,
    conversationId,
    projectPath,
    containmentRoot = projectPath,
    internalServers,
    externallyDefinedServers,
    accessMode,
    activeRules = [],
    // #587 Phase C2: active path grants from the trusted authority — part of
    // effective containment for MCP path obligations.
    pathGrants = [],
    userAvailable = true,
  } = ctx;

  /**
   * Prompt user for permission via IPC.
   * Uses closure-captured context instead of global getters.
   */
  async function promptUser(permRequestId, toolName, input, dangerLevel, parsed, toolCallId, resourceObligations = null) {
    const dangerPatterns = extractDangerPatterns(toolName, input);

    emit(buildPermissionRequestEvent({
      id: requestId,
      requestId: permRequestId,
      // B5 (#587): the Pi tool-call id when the caller supplied one; null
      // otherwise so the UI never claims a tool card that isn't waiting.
      toolId: toolCallId || null,
      // #587 Phase C (D2): every local path this call touches, with the
      // scopes the runtime offers for it.
      resourceObligations,
      toolName,
      input: sanitizeInput(toolName, input),
      dangerLevel,
      dangerPatterns,
      conversationId,
      projectPath: projectPath || null,
      accessMode,
    }));

    // Pause lock timer during permission prompts — user may not respond immediately
    pauseLockTimer(conversationId);
    let response;
    try {
      response = await waitForPermissionResponse(permRequestId, {
        ownerRequestId: requestId,
        conversationId,
      });
    } finally {
      resumeLockTimer(conversationId);
    }

    return response.allowed || response.decision === 'allow'
      ? { behavior: 'allow', updatedInput: input }
      : { behavior: 'deny', message: response.message || 'User denied permission' };
  }

  /**
   * canUseTool - Main permission callback for Pi tool calls
   *
   * AskUserQuestion keeps its structured response bridge. Every executable
   * tool then resolves canonical identity through the shared policy core.
   */
  /**
   * @param {string} toolName
   * @param {object} input
   * @param {{ toolCallId?: string | null }} [options] - B5 (#587): the Pi
   *   tool-call id of the execution raising this prompt, threaded by the
   *   sandbox prompt bridge, the MCP proxy gate, and the package adapter so
   *   the permissionRequest event can name the transcript card it blocks.
   */
  return async function canUseTool(toolName, input, options = {}) {
    const toolCallId = options?.toolCallId || null;
    // #587 Phase C: the sandbox prompt bridge supplies the obligation it
    // already assessed; other callers let this closure enumerate them.
    const suppliedObligations = Array.isArray(options?.resourceObligations)
      ? options.resourceObligations
      : null;
    try {
      const permRequestId = crypto.randomUUID();

      // 1. AskUserQuestion routing (SDK sends this through canUseTool)
      if (toolName === 'AskUserQuestion') {
        if (!userAvailable) {
          return {
            behavior: 'deny',
            message: 'Question requires user input, but no user is available for this execution',
          };
        }
        // Null guard: malformed input should deny, not crash
        if (!input?.questions?.length) {
          log('canUseTool: AskUserQuestion with empty/missing questions');
          return {
            behavior: 'deny',
            message: 'Invalid AskUserQuestion input: no questions provided',
          };
        }
        if (input.questions.length > 4) {
          log(`canUseTool: AskUserQuestion with too many questions (${input.questions.length})`);
          return {
            behavior: 'deny',
            message: 'Invalid AskUserQuestion input: ask at most four questions per call.',
          };
        }
        const invalidQuestionIdx = input.questions.findIndex((q) => {
          const options = Array.isArray(q?.options) ? q.options : [];
          return options.length < 2 || options.length > 4;
        });
        if (invalidQuestionIdx >= 0) {
          log(
            `canUseTool: AskUserQuestion question ${invalidQuestionIdx} has invalid option count`,
          );
          return {
            behavior: 'deny',
            message:
              'Invalid AskUserQuestion input: each question requires 2-4 concrete options. Retry with 2-4 options; the user can choose Other for custom input.',
          };
        }

        // D1+D3 log-first (PLAN-askuserquestion-v2 1a.6): `preview` is dropped
        // at this mapping and duplicate question texts collide in the SDK's
        // text-keyed answers object. Neither has ever been observed — log so
        // the fixes (preview UI, suffix+reverse-map dedupe) are built on
        // evidence, not speculation.
        if (
          input.questions.some((q) => (q.options || []).some((opt) => opt && opt.preview != null))
        ) {
          log(
            'canUseTool: AskUserQuestion option.preview sent by model — dropped at mapping (D1 observability)',
          );
        }
        if (new Set(input.questions.map((q) => q.question)).size < input.questions.length) {
          log(
            'canUseTool: AskUserQuestion duplicate question texts in one call — answers will text-key-collide (D3 observability)',
          );
        }

        emit({
          type: 'questionRequest',
          id: requestId,
          requestId: permRequestId,
          conversationId,
          questions: input.questions.map((q, idx) => ({
            index: idx,
            question: q.question,
            header: q.header,
            options: (q.options || []).map((opt, optIdx) => ({
              value: `q${idx}_opt${optIdx}`,
              label: opt.label,
              description: opt.description,
            })),
            multiSelect: q.multiSelect,
          })),
        });

        // Pause the conversation lock safety timer while waiting for user input.
        // Without this, long user think-time (>120s) triggers a force-release
        // that kills the query's continuity.
        pauseLockTimer(conversationId);
        let response;
        try {
          response = await waitForQuestionResponse(permRequestId);
        } finally {
          resumeLockTimer(conversationId);
        }

        if (!response.answered) {
          return { behavior: 'deny', message: 'Question was not answered' };
        }

        return {
          behavior: 'allow',
          updatedInput: {
            questions: input.questions,
            answers: response.answers,
          },
        };
      }

      // Shared engine-neutral policy. MCP uses the adapter shared with Pi;
      // built-ins feed the same resolver with canonical builtin::* identity.
      const parsed = parseMcpToolName(toolName);
      if (parsed) {
        // #587 Phase C (D7): every declared path argument, relative to the
        // authoritative containment root — the same computation the
        // named-tool middleware and the `mcp` proxy gate perform.
        const mcpObligations = enumerateResourceObligations(parsed.tool, input, { containmentRoot });
        const containment = containmentForObligations(mcpObligations, containmentRoot, { pathGrants });
        const mcpWireObligations = suppliedObligations ?? toWireObligations(mcpObligations);
        const decision = decideMcpToolPermission({
          engine: 'pi',
          serverName: parsed.server,
          toolName: parsed.tool,
          internalServers,
          // P3.2 (G19): de-trust name-colliding externally-defined servers.
          externallyDefinedServers,
          accessMode,
          activeRules,
          projectPath,
          containment,
          userAvailable,
          input,
          log,
        });
        if (decision.behavior === 'allow') {
          if (decision.reason === 'trusted_control_plane') {
            // Belt-and-suspenders: log if a server is trusted via BOTH paths.
            // This would indicate a plugin registered with a baked-in name
            // (should be prevented by RESERVED_MCP_SERVERS, but log if it slips through).
            if (decision.isBakedIn && decision.isInternal && !['orion'].includes(parsed.server)) {
              log(
                `[SECURITY] MCP server "${parsed.server}" is both baked-in trusted and internal — possible plugin shadow`,
              );
            }
            log(
              `Auto-approve ${decision.isBakedIn ? 'baked-in' : 'internal'} MCP server: ${parsed.server}`,
            );
          } else {
            log(`Tool auto-allowed by user permission: ${parsed.server}/${parsed.tool}`);
          }
          return { behavior: 'allow', updatedInput: input };
        }
        if (decision.behavior === 'deny') {
          log(`Tool blocked by user permission: ${parsed.server}/${parsed.tool}`);
          await logDeniedDiagnostic(toolName, decision);
          return { behavior: 'deny', message: decision.message };
        }
        return promptUser(permRequestId, toolName, input, decision.dangerLevel, parsed, toolCallId, mcpWireObligations);
      }

      const dangerLevel = getDangerLevel(toolName, input, externallyDefinedServers);
      const isSandboxPrompt = SANDBOX_PROMPT_TOOL.test(toolName);
      const toolPath = isSandboxPrompt ? null : extractToolPath(toolName, input);
      const canonicalToolPath = toolPath ? realpathSyncSafe(toolPath) : null;
      const hardDenyReason = getToolHardDenyReason(toolName, input);
      const containment = canonicalToolPath
        ? isWithinProject(canonicalToolPath, containmentRoot)
          ? 'inside'
          : 'outside'
        : 'not_applicable';
      const decision = resolveAndRecordToolAccess({
        engine: 'pi',
        toolKey: `builtin::${toolName}`,
        accessMode,
        // D2: a saved tool-wide allow can never suppress an outside-root
        // path prompt — the bridge's synthetic tools ignore rules entirely.
        activeRules: isSandboxPrompt ? [] : activeRules,
        projectPath,
        hardDenyReason,
        containment,
        requiresApproval: dangerLevel !== 'low',
        userAvailable,
      });
      if (decision.behavior === 'allow') {
        return { behavior: 'allow', updatedInput: input };
      }
      if (decision.behavior === 'deny') {
        await logDeniedDiagnostic(toolName, decision);
        return { behavior: 'deny', message: decision.message };
      }
      const builtinObligations = suppliedObligations
        ?? toWireObligations(enumerateResourceObligations(toolName, input, { containmentRoot }));
      return promptUser(permRequestId, toolName, input, dangerLevel, null, toolCallId, builtinObligations);
    } catch (err) {
      log(`canUseTool error for ${toolName}: ${err?.message || String(err)}`);
      return { behavior: 'deny', message: 'Internal permission error — denying for safety' };
    }
  };
}
