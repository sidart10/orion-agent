/**
 * Cron Context Assembly (H10 — extracted from executor.mjs)
 *
 * Owns prompt assembly + toolset assembly for cron jobs. Executor owns
 * dispatch only; this module owns the engine-agnostic context bundle that
 * both Claude SDK and Pi paths consume.
 *
 * Exports:
 *   - CRON_TOOLS_CHEATSHEET         — compact <tools> guidance string (const)
 *   - buildCronAppend(job)          — cron-specific framing append (plain string)
 *   - buildSystemPromptForJob(job)  — full prompt, plain string, Orion base + cron append
 *   - buildCronSystemPrompt(job, d) — full prompt, Pi personality + cron append (async)
 *   - buildCronPiToolset(deps)      — canonical Pi customTools (sandbox + MCP bridge)
 *   - loadEntityClaudeMd(entityId)  — PARA entity CLAUDE.md reader (dep of buildCronAppend)
 *
 * Circular-import guard: this module MUST NOT import from ./executor.mjs.
 * The dependency direction is executor → context, one-way. See H10 task JSON.
 */

import { join } from "path";
import { existsSync, readFileSync, readdirSync } from "fs";
import { getDefaultSystemPrompt } from "../observability/langfuse-helpers.mjs";
import { getOrionHome } from "../lib/paths.mjs";
// VAL-1B-CLICRON: route the PARA manifest READ through the both-format reader so
// an `index.md` (frontmatter fence + markdown body) resolves identically to a
// legacy `_meta.yaml` — and a body line `id: foo` can never be mis-read.
import { readManifest } from "../para/manifest-frontmatter.mjs";
// IMPL-005 P0-14 (sixth-pass premortem): cron and autopilot share one filter
// helper so their browser-absent execution policy cannot drift. Re-exported
// at module bottom for any callers that need it inline (e.g. a future cron
// path that loads `.mcp.json` directly — today cron passes mcpManager:null).
import { filterCronUnsafeServers } from "../lib/mcp-cron-filter.mjs";
// Phase 5b (lite-plan/mcp-proxy-model-gate-2026-04-29): model-aware proxy gate.
import { isOpenAiResponsesModel } from "../engine/model-router.mjs";
import { ACCESS_POLICY_REVISION } from "../permissions/access-policy-rollout.mjs";

// ============================================================================
// CRON_TOOLS_CHEATSHEET (IMPL-000b)
// ============================================================================

/**
 * Compact tool-use cheatsheet prepended to every cron system prompt.
 *
 * Cron jobs run with a narrow tool set (Read/Write/Edit/Grep/Glob/Bash) and
 * never had the Claude Code preset's verbose tool docs in their context. This
 * cheatsheet replaces the preset's ~6-10K tokens of (mostly irrelevant)
 * guidance with the minimum needed for safe file edits.
 *
 * Engine-agnostic: applied identically on Claude SDK and Pi paths.
 */
export const CRON_TOOLS_CHEATSHEET = `<tools>
- Read(file_path): Read a file before editing it.
- Write(file_path, content): Create a new file or overwrite existing.
- Edit(file_path, old_string, new_string): Modify an existing file. old_string must match EXACTLY (whitespace-sensitive). Read the file first to get the exact bytes.
- Grep(pattern, path?): Search file contents.
- Glob(pattern): Find files by path pattern.
- Bash(command): Execute shell commands. Use for git, npm, filesystem ops.
Prefer Edit over Write for existing files. Always Read before Edit.
</tools>

`;

// ============================================================================
// loadEntityClaudeMd (dep of buildCronAppend — co-located to avoid circular)
// ============================================================================

/**
 * Load CLAUDE.md content for a PARA entity by scanning ~/Orion/projects/
 * and ~/Orion/areas/ directories.
 *
 * @param {string} entityId - The entity ID to find (e.g., 'proj_orion')
 * @returns {string|null} CLAUDE.md content, or null if not found
 */
export function loadEntityClaudeMd(entityId) {
  try {
    const orionHome = getOrionHome();
    const categories = ["Projects", "Areas"];

    for (const category of categories) {
      const categoryDir = join(orionHome, category);

      let entries;
      try {
        entries = readdirSync(categoryDir);
      } catch {
        // Directory doesn't exist or not readable
        continue;
      }

      for (const entry of entries) {
        const entryDir = join(categoryDir, entry);
        // Prefer the new index.md manifest; fall back to legacy _meta.yaml.
        const indexPath = join(entryDir, "index.md");
        const metaPath = join(entryDir, "_meta.yaml");
        const manifestPath = existsSync(indexPath)
          ? indexPath
          : existsSync(metaPath)
            ? metaPath
            : null;

        if (!manifestPath) continue;

        try {
          const manifestContent = readFileSync(manifestPath, "utf-8");

          // Check if this manifest's frontmatter `id` matches the target entity.
          // readManifest reads ONLY the fence (index.md) or the whole file
          // (_meta.yaml) — a body line `id: foo` can never be surfaced.
          const id = readManifest(manifestContent).data?.id;
          if (id == null || String(id).trim() !== entityId) continue;

          // Found the entity - check for CLAUDE.md
          const claudeMdPath = join(entryDir, "CLAUDE.md");
          if (!existsSync(claudeMdPath)) return null;

          return readFileSync(claudeMdPath, "utf-8");
        } catch {
          // Error reading meta or CLAUDE.md for this entry, skip
          continue;
        }
      }
    }

    return null;
  } catch {
    // Top-level error (e.g., homedir fails)
    return null;
  }
}

// ============================================================================
// buildCronAppend (IMPL-000a)
// ============================================================================

/**
 * Build the cron-specific *append* string. This is the portion that gets
 * appended onto a base system prompt — it is NOT a complete system prompt.
 *
 * Composes:
 *   1. Entity CLAUDE.md context (if project_id or area_id is set on the job)
 *   2. <scheduled-job-context> framing block
 *   3. Trailing payload.systemPromptAppend (if present)
 *
 * Used by both:
 *   - buildSystemPromptForJob (plain-string shape used by both Claude SDK and Pi paths after IMPL-000b)
 *   - buildCronSystemPrompt   (plain-string shape with full Orion personality, used by future Pi cron path)
 *
 * @param {object} job - The cron job row
 * @returns {string} Append-only string. Empty string if nothing to append.
 */
export function buildCronAppend(job) {
  let parts = "";

  // Entity context (PARA project / area CLAUDE.md content)
  const entityId = job?.project_id || job?.area_id;
  if (entityId) {
    const content = loadEntityClaudeMd(entityId);
    if (content) {
      parts += `\n\n<entity-context>\n${content}\n</entity-context>`;
    }
  }

  // Cron framing -- describes execution context and surface tools
  parts += `\n\n<scheduled-job-context>
You are executing scheduled job "${job?.name ?? "unnamed"}" (schedule: ${job?.schedule_kind ?? "unknown"}).

EXECUTION CONTEXT:
- You are running in the background with NO user interaction possible.
- Complete the task autonomously. Do NOT ask questions or request clarification.
- If the task is ambiguous, make reasonable assumptions and proceed.

AVAILABLE TOOLS:
- Connected services via MCP servers (use tool discovery to find available actions)
- Media generation tools (image generation via Gemini, video generation via Veo)
- Standard file and search tools (Read, Write, Grep, Glob, Bash, WebSearch, WebFetch)

GUIDELINES:
- Handle errors gracefully -- log what went wrong and continue with what you can do.
- Keep responses concise -- this output is logged, not displayed to the user in real-time.
</scheduled-job-context>`;

  // Payload systemPromptAppend
  try {
    const payload = JSON.parse(job?.payload || "{}");
    if (payload.systemPromptAppend && payload.systemPromptAppend !== "") {
      parts += `\n\n${payload.systemPromptAppend}`;
    }
  } catch {
    // Invalid JSON payload - skip payload append (parity with legacy behavior)
  }

  return parts;
}

// ============================================================================
// buildSystemPromptForJob (IMPL-000b — unified plain-string shape)
// ============================================================================

/**
 * Build a system prompt for a cron job as a plain string.
 *
 * Composition:
 *   1. CRON_TOOLS_CHEATSHEET (compact tool-use guidance)
 *   2. Base append from getDefaultSystemPrompt (Orion personality / shared base)
 *   3. PARA entity context (if project_id or area_id) — via buildCronAppend
 *   4. <scheduled-job-context> framing — via buildCronAppend
 *   5. Payload systemPromptAppend (if present) — via buildCronAppend
 *
 * IMPL-000b: dropped the legacy `{type:'preset', preset:'claude_code', append}`
 * wrapper. Returning a plain string gives one shape for both engines:
 *   - Claude SDK: `options.systemPrompt` accepts a string equivalently to
 *     `{type:'default', append: <string>}` (no preset loaded — saves ~6-10K
 *     tokens of Claude Code preset guidance cron jobs do not need).
 *   - Pi: `piAgentQuery({ orionSystemPrompt })` requires a string.
 *
 * @param {object} job - The cron job row
 * @returns {string} Complete system prompt as plain string
 */
export function buildSystemPromptForJob(job) {
  const basePrompt = getDefaultSystemPrompt();
  const baseAppend = basePrompt.append || "";
  const cronAppend = buildCronAppend(job);
  return `${CRON_TOOLS_CHEATSHEET}${baseAppend}${cronAppend}`;
}

// ============================================================================
// buildCronSystemPrompt (IMPL-000a — Pi parity, plain string)
// ============================================================================

/**
 * Build the complete cron system prompt as a plain string for engines that
 * accept a string (Pi via piAgentQuery, and the Claude SDK in IMPL-0b).
 *
 * Composition mirrors handler.mjs's interactive Pi branch:
 *   buildOrionSystemPrompt({ personality, ... }) + "\n\n" + buildCronAppend(job)
 *
 * The personality is loaded from prompts/system/*.md via loadFullSystemPrompt
 * with engine: 'pi' (which skips files whose `engines:` frontmatter excludes Pi, such as `08-tools.md`).
 *
 * @param {object} job - The cron job row
 * @param {object} deps
 * @param {string} deps.orionDir - Repo root (contains prompts/)
 * @param {string} [deps.vaultRoot] - Vault root override (defaults to getOrionHome())
 * @param {Array<{name:string, description:string}>} [deps.customToolDocs] - Pi tool docs to surface in prompt
 * @param {{engine:'pi', provider:string, modelId:string} | {engine:'sdk'}} [deps.route]
 *   Phase 5b (lite-plan/mcp-proxy-model-gate-2026-04-29): cron Pi route.
 *   When provided, the proxy section + tool catalog are gated on
 *   `isOpenAiResponsesModel(route)` — same as the cron toolset path
 *   (buildCronPiToolset). When omitted, the legacy Phase 5 default
 *   (proxy on) is preserved for backward-compat with callers that
 *   haven't been updated to forward `route`.
 * @param {string} [deps.cwd] - Effective working directory (used for
 *   internal tool catalog extraction). Defaults to vaultRoot.
 * @returns {Promise<string>} Complete system prompt
 */
export async function buildCronSystemPrompt(job, deps = {}) {
  const orionDir = deps.orionDir;
  const vaultRoot = deps.vaultRoot ?? getOrionHome();
  const customToolDocs = Array.isArray(deps.customToolDocs)
    ? deps.customToolDocs
    : [];
  // Phase 5b: model-aware proxy gating. When `deps.route` is omitted (legacy
  // callers), default to `true` to preserve Phase 5 behavior.
  const hasInternalProxy = deps.route
    ? isOpenAiResponsesModel(deps.route)
    : true;
  const catalogCwd = deps.cwd || vaultRoot;

  // If orionDir wasn't provided we can still degrade to a minimal prompt that
  // contains the cron append — the Pi engine will still function, just without
  // Orion's personality / agent catalog hints.
  let personality = "";
  let systemToolsProse = "";
  if (orionDir) {
    try {
      const promptsDir = join(orionDir, "prompts");
      const { loadFullSystemPrompt, loadToolsDoc } = await import(
        "../prompts/loader.mjs"
      );
      personality = loadFullSystemPrompt(promptsDir, { engine: "pi" }) || "";
      // 5.1: harness/tools layer (guardrails + capability docs) for the
      // bound-agent swap case — survives when `personality` is dropped.
      systemToolsProse = loadToolsDoc(promptsDir, { engine: "pi" }) || "";

      // Phase 5 (PEX-extend-mcp-proxy-internal-2026-04-28): cron Pi opts into
      // proxy mode in buildCronPiToolset (see proxyInternalMcp there).
      // Inject the Pi-only translation reminder so agent / command bodies
      // referring to mcp__<server>__<tool> work via the proxy without a
      // per-prompt rewrite.
      //
      // Phase 5b (lite-plan/mcp-proxy-model-gate-2026-04-29): only inject the
      // reminder when the proxy is actually active (OpenAI Responses
      // providers). For non-OpenAI Pi providers we use the legacy 37-tool
      // bridge — the `mcp__<server>__<tool>` names work directly there, no
      // translation needed.
      if (hasInternalProxy) {
        try {
          const { readFileSync } = await import("node:fs");
          const reminderPath = join(
            promptsDir,
            "system-reminders",
            "pi-mcp-proxy-translation.md",
          );
          const reminderBody = readFileSync(reminderPath, "utf8");
          personality = `${personality}\n\n${reminderBody}`;
        } catch {
          // non-fatal — reminder is best-effort guidance, not a hard requirement
        }
      }
    } catch {
      // non-fatal — fall through with empty personality
    }
  }

  // Phase 5b: extract the internal MCP tool catalog so the system prompt can
  // surface concrete tool names + descriptions when proxy mode is active.
  // Only fired when proxy is on — extraction is cheap (no network calls,
  // just builds in-memory descriptors) but skipping it on the legacy path
  // keeps the cold-start a hair faster.
  let internalToolCatalog;
  if (hasInternalProxy) {
    try {
      const { extractMcpToolDefs } = await import("../engine/mcp-bridge.mjs");
      internalToolCatalog = await extractMcpToolDefs({
        log: () => {},
        invoke: null,
        emit: () => {},
        getRequestId: () => "",
        getConversationId: () => "",
        cwd: catalogCwd,
      });
    } catch {
      // non-fatal — catalog is UX guidance, not a correctness gate
      internalToolCatalog = undefined;
    }
  }

  // T2 (WFS-pi-auto-memory-parity-2026-05-03): compute the auto-memory
  // directory for the cron Pi system prompt. Mirrors the Claude SDK
  // autoMemoryDirectory pattern but uses null-when-no-vault fallback per
  // constraint C2 — NOT getOrionHome(). When the cron job resolves to a
  // project directory (sessionMode='project'), `deps.cwd` is the project's
  // vault folder and we point memory there. Otherwise we fall through to the
  // active vault root (from ORION_VAULT_ROOT). When neither is available,
  // memoryDir stays null and the # Memory section is omitted entirely.
  // This prevents boot-before-auth leak to bare ~/Orion/.orion/memory/
  // for heartbeat / autopilot-from-queue paths (Tiger 6).
  const envVaultRoot = process.env.ORION_VAULT_ROOT || null;
  const cronUserProjectDir =
    deps.cwd && envVaultRoot && deps.cwd !== envVaultRoot ? deps.cwd : null;
  const memoryDir = cronUserProjectDir
    ? join(cronUserProjectDir, ".orion", "memory")
    : (envVaultRoot ? join(envVaultRoot, ".orion", "memory") : null);

  let basePrompt = "";
  try {
    const { buildOrionSystemPrompt } =
      await import("../engine/pi-system-prompt.mjs");
    // Settings → Account display_name — parity with the Claude cron path,
    // which flows through the sidecar's top-level system-prompt builder
    // and picks the section up automatically. Without this, the same cron job
    // would address the user by name on Claude but not on Pi (engine drift).
    const { buildUserIdentitySection, readDisplayNameLive } = await import(
      "../lib/user-identity-section.mjs"
    );
    basePrompt = buildOrionSystemPrompt({
      personality,
      // 5.1: harness/tools layer — survives an agent-bind swap.
      systemToolsProse,
      agentCatalog: null, // deferred to runtime tools (agents_list, agent_info)
      webServers: [], // cron does not surface web search by default
      // Phase 5b (lite-plan/mcp-proxy-model-gate-2026-04-29): model-aware
      // — proxy section is emitted only for OpenAI Responses providers.
      // Legacy callers that don't forward `deps.route` get the Phase 5
      // default (proxy on) for backward-compat.
      hasInternalProxy,
      // Phase 5b: when proxy is on, surface concrete tool names so the
      // agent skips the search→describe round-trip on routine ops.
      internalToolCatalog,
      vaultRoot,
      customToolDocs,
      crossEngineContext: null,
      memoryDir,
      userIdentitySection: buildUserIdentitySection(readDisplayNameLive()),
    });
  } catch {
    basePrompt = personality;
  }

  const cronAppend = buildCronAppend(job);
  // IMPL-000b: prepend the same compact tool-use cheatsheet used on the
  // Claude SDK path so both engines see identical guidance.
  return `${CRON_TOOLS_CHEATSHEET}${basePrompt}\n\n${cronAppend}`.trim();
}

// ============================================================================
// buildCronPiToolset (IMPL-000a v5 — sandbox + MCP bridge)
// ============================================================================

/**
 * Construct the canonical Pi customTools array for a cron run. This wires
 * the same three layers interactive Pi already wires (see pi-session.mjs
 * around line 298 and handler.mjs around line 1620):
 *
 *   1. Sandbox tools (Read/Write/Edit/Grep/Find/Ls/Bash) via
 *      createSandboxedPiTools() with noUserAvailable=true. Hard-blocks
 *      (.env, *.pem, **\/.aws/credentials, **\/id_rsa) apply unconditionally
 *      — cron jobs cannot leak credentials in the non-interactive profile.
 *
 *   2. agents_list/info + MCP-bridged tools
 *      (orion / canvas / orion-tools) via buildPiCustomTools(). The
 *      `needsComposio` flag (default false for cron) keeps mcp__services__*
 *      tools out of the bundle to avoid Composio's 10–30s cold-start.
 *
 *   3. No subagent tool until this background host receives a trusted,
 *      Rust-issued RunPolicyContext.
 *
 * IMPL-001 (executePiIsolated) calls this and passes the resulting
 * `customTools` to piAgentQuery({ customTools }). `tools` remains the complete
 * composed surface for parity inspection and child inheritance.
 *
 * Cross-platform note: paths via path.join only — never hardcode '/'.
 *
 * Sandbox dependency: `@carderne/sandbox-runtime` requires `rg` (ripgrep)
 * on the host (macOS/Linux). When unavailable, isSandboxAvailable()
 * returns false and Bash falls back to the canUseTool prompt path —
 * which auto-denies in cron (noUserAvailable=true), so unsandboxable
 * commands fail closed. We log a clear warning when this happens.
 *
 * @param {object} deps
 * @param {string} deps.orionDir - Repo root (contains prompts/agents/)
 * @param {string} [deps.cwd] - Sandbox cwd. Caller chooses (heartbeat uses
 *                              vault root via deps.piCwd; default jobs use projectDir).
 * @param {string} deps.conversationId - Used by buildPiCustomTools (cron uses `cron_${job.id}`)
 * @param {string} deps.requestId - Used by buildPiCustomTools (cron uses `cron_${job.id}`)
 * @param {function} deps.log - Logging function
 * @param {function|null} [deps.memoryInvoke] - Memory IPC bridge (null in cron is OK)
 * @param {function|null} [deps.taskInvoke] - Reserved (null-tolerant)
 * @param {{engine:'pi', provider:string, modelId:string}} [deps.route] - Pi route
 * @param {string} [deps.effort] - Subagent effort/thinking
 * @param {object} [deps.capabilities] - User capability preferences (e.g., model_switch_mode)
 * @param {object} [deps.sandboxPolicy] - User policy override for pi_sandbox capability
 * @param {boolean} [deps.needsComposio=false] - When true, retain mcp__services__* tools
 * @param {boolean} [deps.sandboxEnabled=true] - Master switch for sandbox-runtime
 * @param {string[]} [deps.skillsPaths] - Skill discovery roots retained for
 *   parity with the canonical builder; no subagent is registered without authority.
 * @returns {Promise<{
 *   tools: Array<import('@earendil-works/pi-coding-agent').ToolDefinition>,
 *   toolsRef: { current: Array },
 *   sessionRef: { current: any },
 *   sandboxActive: boolean,
 *   sandboxPolicy: object,
 * }>}
 */
export async function buildCronPiToolset(deps = {}) {
  const {
    orionDir,
    cwd,
    conversationId,
    requestId,
    log = () => {},
    memoryInvoke = null,
    taskInvoke = null,
    route,
    effort,
    capabilities,
    sandboxPolicy,
    needsComposio = false,
    sandboxEnabled = true,
    accessMode = 'sandboxed',
    securityProfileRevision = ACCESS_POLICY_REVISION,
    activeRules = [],
    projectPath = null,
    skillsPaths,
  } = deps;

  if (!orionDir) {
    throw new Error("buildCronPiToolset: deps.orionDir is required");
  }

  const effectiveCwd = cwd || process.cwd();
  const agentsDir = join(orionDir, "prompts", "agents");

  // 1. Sandbox: file/Bash tools wrapped with path policy + OS sandbox.
  // Cron mode → noUserAvailable: true (auto-deny prompts; hard-blocks still apply).
  const { createSandboxedPiTools, isSandboxAvailable } =
    await import("../engine/pi-sandbox/index.mjs");
  if (sandboxEnabled && !isSandboxAvailable()) {
    log(
      "[cron-parity] @carderne/sandbox-runtime unavailable on this host " +
        "(missing `rg`?). Bash falls back to canUseTool prompts which auto-deny " +
        "in cron — unsandboxable Bash commands will fail closed.",
    );
  }
  const sandboxResult = await createSandboxedPiTools({
    cwd: effectiveCwd,
    projectRoot: projectPath,
    canUseTool: null, // cron has no UI
    noUserAvailable: true, // CRITICAL: auto-deny prompts; hard-blocks intact
    userPolicyOverride: sandboxPolicy,
    enabled: sandboxEnabled,
    accessMode,
    log,
  });
  const baseTools = sandboxResult.tools;
  log(
    `[cron-parity] sandbox: active=${sandboxResult.sandboxActive} ` +
      `tools=${baseTools.map((t) => t.name).join(",")}`,
  );

  // 2. MCP bridge + agents_list/info via canonical builder. Cron has no
  // Rust-issued RunPolicyContext, so the canonical builder omits spawn_subagent.
  // mcpManager is null in cron (no .mcp.json processing in background path).
  //
  // Phase 5 (PEX-extend-mcp-proxy-internal-2026-04-28):
  //   `proxyInternalMcp: true` brokers internal SDK MCP servers
  //   (orion / canvas / orion-tools) via the existing `mcp` proxy. Without
  //   this, cron Pi would still bridge the 37 tools and OpenAI strict-validator
  //   would reject context_cache at session start.
  //
  // Phase 5b (lite-plan/mcp-proxy-model-gate-2026-04-29): model-aware — proxy
  // only for OpenAI Responses providers. Other Pi providers get the legacy
  // 37-tool bridged surface back (one-call tool access, no search→describe→call
  // round-trips).
  const { buildPiCustomTools } = await import("../engine/mcp-bridge.mjs");
  const piResult = await buildPiCustomTools({
    _internalServerHint: ["orion", "canvas", "orion-tools"],
    needsComposio,
    conversationId,
    requestId,
    emit: () => {},
    log,
    memoryInvoke,
    taskInvoke,
    cwd: effectiveCwd,
    route,
    effort,
    agentsDir,
    mcpManager: null,
    capabilities,
    sandboxPolicyOverride: sandboxPolicy,
    sandboxEnabled,
    accessMode,
    securityProfileRevision,
    activeRules,
    projectPath,
    userAvailable: false,
    // Retain canonical skill roots for the authority-safe tool builder.
    skillsPaths,
    // Phase 5b: model-aware — proxy only for OpenAI Responses providers.
    proxyInternalMcp: isOpenAiResponsesModel(route),
    // Post-IMPL-006 H2 fix (REVIEW-architecture 2026-05-20): thread the SAME
    // policy that createSandboxedPiTools built (sandboxResult.policy) so the
    // MCP-bridge layer honors denyWrite floor on bridged file tools. The OS-
    // level sandbox above catches Bash but not mcp__orion-tools__write_file;
    // without this, cron Pi runs would bypass GH#79 enforcement on bridged
    // writes. Single build, single instance, shared with the sandbox tools.
    sandboxPolicy: sandboxResult.policy,
    // Phase 3a (MEM-01): cron has no chat-picked agent — `remember` writes to
    // the default-Orion bucket. Thread the env vault root so the write targets
    // the active vault (null → requireVaultRoot() fallback in the handler).
    agentSlug: null,
    vaultRoot: process.env.ORION_VAULT_ROOT || null,
    // D11 (PLAN-askuserquestion-v2 1a.1): cron emit is `() => {}` — a
    // questionRequest would vanish and waitForQuestionResponse would wait
    // forever. ask_user_question auto-denies with "no user is present" copy.
    noUserAvailable: true,
  });

  // Final tools = sandbox tools + authority-safe Pi customTools.
  const tools = [...baseTools, ...piResult.tools];

  log(
    `[cron-parity] composed ${tools.length} tools ` +
      `(${baseTools.length} sandbox + ${piResult.tools.length} pi-custom) ` +
      `needsComposio=${needsComposio}`,
  );

  return {
    tools,
    // piAgentQuery constructs fresh sandbox base tools itself. Passing the
    // composed `tools` array here would register those same names twice.
    customTools: piResult.tools,
    toolsRef: piResult.toolsRef,
    sessionRef: piResult.sessionRef,
    sandboxActive: sandboxResult.sandboxActive,
    sandboxPolicy: sandboxResult.policy,
  };
}

// ============================================================================
// IMPL-005 P0-14 — re-export the shared cron/autopilot filter
// ============================================================================

/**
 * Re-export of `filterCronUnsafeServers` so callers that already import from
 * `cron/context.mjs` can pick it up without adding a second import. Single
 * source of truth lives in `lib/mcp-cron-filter.mjs` — see that file for the
 * full rationale on the broader-than-D5 default-deny policy.
 *
 * Today cron's main path hardcodes `mcpManager: null` (see buildCronPiToolset
 * above). The autopilot dispatcher (`autopilot/dispatcher.mjs`) is the active
 * consumer of this filter — it constructs ExternalMcpManager with the
 * .mcp.json map and MUST call this helper first to avoid silent OAuth hangs.
 */
export { filterCronUnsafeServers };
