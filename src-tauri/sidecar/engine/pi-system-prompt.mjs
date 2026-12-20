/**
 * Pi System Prompt Builder — Constructs Orion's complete system prompt
 *
 * This replaces Pi SDK's default "You are an expert coding assistant inside pi"
 * with Orion Agent's full identity, tool documentation, personality, agent
 * catalog, and dynamic context (web search, vault).
 *
 * Injected via DefaultResourceLoader.systemPromptOverride (public API).
 * Pi then appends: # Project Context, <available_skills>, date/cwd.
 *
 * @module engine/pi-system-prompt
 */

import { homedir } from "os";
import { join } from "path";
import { existsSync, readFileSync, statSync } from "fs";
import { buildCliToolsSection } from "../lib/cli-tools-section.mjs";
// Phase 3a (MEM-01): auto-memory caps are owned by agents/agent-memory.mjs
// (the per-agent accumulation store enforces them at the write site). Re-import
// here so this builder's MEMORY.md truncation uses the SAME single source of
// truth — no redefinition / drift.
import {
  AUTO_MEMORY_MAX_LINES,
  AUTO_MEMORY_MAX_BYTES,
} from "../agents/agent-memory.mjs";

const CODING_TOOLS = [
  { name: "read", description: "Read file contents" },
  { name: "bash", description: "Execute bash commands (ls, grep, find, etc.)" },
  {
    name: "edit",
    description: "Make precise file edits with exact text replacement",
  },
  { name: "write", description: "Create or overwrite files" },
  {
    name: "grep",
    description: "Search file contents for patterns (respects .gitignore)",
  },
  {
    name: "find",
    description: "Find files by glob pattern (respects .gitignore)",
  },
  { name: "ls", description: "List directory contents" },
];

/**
 * Build Orion's complete system prompt for Pi agent sessions.
 *
 * @param {object} params
 * @param {string} params.personality - Orion personality from loadFullSystemPrompt() — concatenated bodies of prompts/system/*.md (pi engine skips `engines: claude` files like 08-tools.md). This is the IDENTITY layer that SWAPS OUT when `agentBody` is bound.
 * @param {string} [params.systemToolsProse] - 5.1: the harness/tools layer from loadToolsDoc(dir,{engine:'pi'}) — white-label/anti-leak guardrails + tool-discovery/memory/PARA/graph capability docs. Pushed ONLY when an agent IS bound (complement of the dropped `personality`); when no agent is bound the full `personality` already contains it, so it is not double-injected. Mirrors the Claude getToolsOnly/getDefault split — keeps anti-leak protection alive across an agent-bind swap.
 * @param {string} [params.agentCatalog] - Agent catalog XML from formatAgentCatalogForPrompt()
 * @param {string[]} [params.webServers] - Enabled web search server names
 * @param {boolean} [params.hasInternalProxy=false] - Phase 5: when true, the
 *   `mcp` proxy also brokers internal SDK MCP servers (orion / canvas /
 *   orion-tools). The mcp proxy section is emitted whenever ANY proxy
 *   surface exists (web servers OR internal). When false, the section is
 *   only emitted if `webServers?.length > 0` (legacy parity).
 * @param {Array<{serverName: string, tools: Array<{name: string, description: string}>}>} [params.internalToolCatalog]
 *   Phase 5b (lite-plan/mcp-proxy-model-gate-2026-04-29): when
 *   `hasInternalProxy:true` AND this catalog is provided, render a
 *   "Common tools" subsection naming each internal tool with a
 *   one-line description. This lets the agent jump straight to
 *   `mcp({ tool: 'select_project', args: '...' })` instead of always
 *   paying the search→describe→call round-trip. Total emitted size is
 *   capped at ~3 KB. Catalog NAMES only — schemas remain hidden so the
 *   strict validator never sees them at session start. When the catalog
 *   is omitted, the section falls back to category-only guidance
 *   (legacy Phase 5 behavior).
 * @param {string} [params.vaultRoot] - Orion home/vault root path
 * @param {Array<{name: string, description: string}>} [params.customToolDocs] - Custom tool docs
 * @param {string} [params.crossEngineContext] - Context from prior Claude conversation
 * @param {string} [params.agentBody] - VAL-009: Top-level agent body
 *   (AGENTS+SOUL+MEMORY) when the conversation is bound to a specific agent
 *   via options.agentSlug. SWAP (not layer): when present and non-empty
 *   (post-trim), the agent body REPLACES the Orion identity sections — the
 *   hardcoded "You are Orion Agent" identity line AND the injected
 *   `personality` prose are dropped, because the agent IS the identity now.
 *   When absent/empty/whitespace, the full Orion personality is used instead
 *   (safety rail §4.4a — never ship an identity-less prompt). Operational
 *   sections (tool docs, guidelines, mcp proxy, vault path, cross-engine,
 *   auto-memory) survive in BOTH cases. This swap is TOP-LEVEL chat only; the
 *   Pi subagent-dispatch path (pi-subagent-runner.mjs, D9 AGENTS.md-only) does
 *   NOT call this builder (§4.4b).
 * @param {string} [params.memoryDir] - Auto-memory directory path (e.g. `<project>/.orion/memory` or `<vault>/.orion/memory`).
 *   When provided, emits a "# Memory" system-prompt section mirroring Claude SDK's
 *   cli.js Q14() — persistence directive, recall guidance, naming guidelines, and
 *   (when present) the current MEMORY.md content. Omitted entirely when falsy
 *   (parity with Claude SDK `autoMemoryEnabled: false`).
 * @param {string} [params.designTemplateSection] - Pre-rendered active design-template block.
 * @returns {string} Complete system prompt
 */
export function buildOrionSystemPrompt({
  personality,
  systemToolsProse,
  agentCatalog,
  webServers,
  hasInternalProxy = false,
  internalToolCatalog,
  // WS-A1.6: false on non-OpenAI-Responses (flatten) routes → the MCP web-tools
  // section teaches NAMED `mcp__<server>__<tool>` calls instead of the
  // `mcp({tool,args})` proxy envelope. Default true preserves proxy wording for
  // OpenAI-Responses routes and every caller that doesn't emit a web section.
  mcpProxyEnvelope = true,
  vaultRoot,
  customToolDocs,
  crossEngineContext,
  agentBody,
  memoryDir,
  connectorPrompt,
  // Phase 3a (MEM-01): pre-rendered per-agent accumulation-memory section
  // (from agents/agent-memory.mjs::buildAgentMemorySection). Engine-agnostic
  // string so the cap/read logic lives in ONE place; '' / falsy → omitted.
  // TOP-LEVEL only (this builder is never called from the subagent path — D9).
  agentMemorySection,
  // Design-system adoption (Open Design): pre-rendered active design-system
  // block from the SHARED injector (design-systems/inject.mjs). SAME string the
  // (pre-Spec-9 Claude appended the same string → parity by construction.)
  // '' / falsy → omitted (no design system active).
  designSystemSection,
  // Design-template adoption: pre-rendered active Open Design template block
  // from design-templates/loader.mjs. Templates control artifact structure and
  // taxonomy; design systems control brand token values.
  designTemplateSection,
  // Settings → Account display_name → pre-rendered "## User" section (from
  // lib/user-identity-section.mjs::buildUserIdentitySection). Engine-agnostic
  // string so the read/sanitize logic lives in ONE place; '' / falsy →
  // omitted. Parity: the Claude path appends the SAME section in-place via
  // the pre-Spec-9 Claude builder.
  userIdentitySection,
}) {
  const sections = [];

  // VAL-009: SWAP, not LAYER. When the conversation is bound to a specific
  // agent (non-empty, post-trim `agentBody`), the agent IS the identity —
  // the generic Orion persona/voice (section 1 below + the injected
  // `personality` prose in section 4) is DROPPED and the agent body takes its
  // place. When no agent is bound (or the resolved body is empty/whitespace),
  // we fall back to the full Orion personality (safety rail §4.4a — never ship
  // an identity-less prompt). Operational sections (tool docs, guidelines,
  // mcp proxy, vault path, cross-engine, auto-memory) survive in BOTH cases.
  //
  // Scope (safety rail §4.4b): this swap is TOP-LEVEL chat only. The Pi
  // subagent-dispatch path (pi-subagent-runner.mjs, D9 AGENTS.md-only body)
  // does NOT call buildOrionSystemPrompt — it assembles its own
  // `effectiveSystemPrompt` — so this code path is naturally scoped to
  // top-level / cron / autopilot dispatch and never touches subagent bodies.
  const hasAgentIdentity =
    typeof agentBody === "string" && agentBody.trim().length > 0;

  // 1. Identity — agent body when bound, otherwise the generic Orion identity.
  if (hasAgentIdentity) {
    sections.push(agentBody);
  } else {
    sections.push(
      "You are Orion Agent, a local-first AI second brain for personal productivity. You help users by reading files, " +
        "executing commands, editing code, writing new files, managing projects, and orchestrating tasks.",
    );
  }

  // 2. Tool documentation
  const allTools = [...CODING_TOOLS, ...(customToolDocs || [])];
  const toolsList = allTools
    .map((t) => `- ${t.name}: ${t.description}`)
    .join("\n");
  sections.push(
    `Available tools:\n${toolsList}\n\n` +
      "In addition to the tools above, you may have access to other custom tools depending on the project.",
  );

  // 3. Guidelines
  sections.push(
    "Guidelines:\n" +
      "- Prefer grep/find/ls tools over bash for file exploration (faster, respects .gitignore)\n" +
      "- Be concise in your responses\n" +
      "- Show file paths clearly when working with files",
  );

  // 4. Orion personality (17 system prompt files) — IDENTITY. Dropped when an
  //    agent is bound (VAL-009 swap): the agent body emitted in section 1
  //    above is the operative identity, and re-injecting the Orion persona
  //    here would re-create the "two competing identities" layering bug this
  //    swap exists to fix.
  if (personality && !hasAgentIdentity) {
    sections.push(personality);
  }

  // 4b. System-tools / harness layer (5.1) — the `layer: tools` prose:
  //     white-label / anti-leak guardrails + tool-discovery / memory-and-recall
  //     / PARA-context / memory-graph capability docs (08-tools is excluded for
  //     Pi via `engines: claude`; Pi documents its own tool surface in section 2).
  //     Pushed ONLY when an agent IS bound — it is the complement of the dropped
  //     `personality`. When NO agent is bound, the full `personality`
  //     (loadFullSystemPrompt) already contains this layer, so injecting it here
  //     would double it. This mirrors the Claude getToolsOnly/getDefault split
  //     exactly and fixes the live bug where a bound Pi agent dropped ALL
  //     white-label/anti-leak protection (5.1).
  if (systemToolsProse && hasAgentIdentity) {
    sections.push(systemToolsProse);
  }

  // 5. Agent catalog — stays null permanently (VAL-009). Tools/agents come
  //    from the Pi SDK + MCP bridge at runtime (agents_list / agent_info), so
  //    there is no agent-name catalog to concatenate here.
  if (agentCatalog) {
    sections.push(agentCatalog);
  }

  // 6. mcp proxy section — emitted whenever ANY proxy surface exists.
  //    Phase 5: also emitted when internal SDK MCP is brokered via proxy.
  //    Phase 5b: optional `internalToolCatalog` lets the section list
  //    concrete tool names + 1-line descriptions to soften the
  //    search→describe→call rigamarole.
  if ((webServers && webServers.length > 0) || hasInternalProxy) {
    sections.push(
      buildMcpProxySection({
        webServers: webServers || [],
        hasInternalProxy,
        internalToolCatalog,
        proxyEnvelope: mcpProxyEnvelope,
      }),
    );
  }

  // 7. Vault path override — only inject when vault differs from canonical ~/Orion
  const defaultOrionRoot = join(homedir(), "Orion");
  if (vaultRoot && vaultRoot !== defaultOrionRoot) {
    const display = vaultRoot.replace(homedir(), "~");
    sections.push(
      `## PARA Workspace Root\n\n` +
        `Your PARA workspace is at \`${display}/\`. All file operations (create, read, write) ` +
        `MUST use this path, not \`~/Orion/\`. This overrides any \`~/Orion/\` references in ` +
        `skill or agent instructions.`,
    );
  }

  // 8. Cross-engine context (Claude -> Pi switch)
  if (crossEngineContext) {
    sections.push(crossEngineContext);
  }

  // 9. Auto-memory — mirrors Claude SDK cli.js Q14(). Section is omitted
  //    entirely when `memoryDir` is falsy (parity with `autoMemoryEnabled: false`).
  const memorySection = buildAutoMemorySection({ memoryDir });
  if (memorySection) sections.push(memorySection);

  // 9b. Per-agent accumulation memory (Phase 3a MEM-01) — the `remember`
  //     tool's store, read back into the TOP-LEVEL prompt only. '' when empty
  //     or no vault. Parity: the Claude path injects the SAME section via
  //     the pre-Spec-9 Claude system-prompt builders.
  if (agentMemorySection && agentMemorySection.trim().length > 0) {
    sections.push(agentMemorySection);
  }

  // 9c. Active design system (Open Design adoption) — parity with the Claude
  //     engine (pre-Spec-9 layer 1c). SAME string from the
  //     shared injector; '' when no design system is active (gate).
  if (designSystemSection && designSystemSection.trim().length > 0) {
    sections.push(designSystemSection);
  }

  // 9d. Active design template — parity with the Claude engine's
  //     pre-Spec-9 layer 1d.
  if (designTemplateSection && designTemplateSection.trim().length > 0) {
    sections.push(designTemplateSection);
  }

  // 10. Installed CLI tools — parity with the Claude engine's layer in
  //     the pre-Spec-9 builder (shared lib/cli-tools-section.mjs).
  //     Without it the model is blind to remindctl/memo/imsg/custom binaries
  //     and denies integrations the Tools tab shows as Connected.
  const cliToolsSection = buildCliToolsSection();
  if (cliToolsSection) sections.push(cliToolsSection);

  // 11. Plugin connectors (PLAN-dual-engine-plugin P3-e) — the sanitized
  //     "Plugin Connectors" table so the agent resolves ~~category placeholders
  //     in plugin skill/agent instructions. Parity with the Claude engine's
  //     the pre-Spec-9 injection. Untrusted plugin data is already
  //     sanitized + inline-code-wrapped by buildConnectorPrompt (T-connector).
  if (connectorPrompt) sections.push(connectorPrompt);

  // 12. User identity — Settings → Account display_name ("## User" section).
  //     Parity with the pre-Spec-9 Claude layer 5.
  if (userIdentitySection && userIdentitySection.trim().length > 0) {
    sections.push(userIdentitySection);
  }

  return sections.join("\n\n");
}

// ──────────────────────────────────────────────────────────────────────
// Auto-memory section (WFS-pi-auto-memory-parity-2026-05-03 / T1)
// Mirrors Claude SDK cli.js Q14(): a "# Memory" system-prompt section
// containing a persistence directive, recall guidance, guidelines,
// "what to save" list, and the current MEMORY.md content (when present).
// ──────────────────────────────────────────────────────────────────────

// AUTO_MEMORY_MAX_LINES / AUTO_MEMORY_MAX_BYTES are imported from
// ../agents/agent-memory.mjs (single source of truth — Phase 3a MEM-01).

/**
 * Build the "# Memory" auto-memory section for the Pi system prompt.
 *
 * Behavior parity with Claude SDK cli.js Q14():
 *   - When `memoryDir` is falsy (null/undefined/empty), returns `''`. The
 *     caller omits the section entirely. This mirrors `autoMemoryEnabled: false`.
 *   - When `memoryDir` is provided, the directive section is ALWAYS emitted
 *     (even when MEMORY.md is missing or unreadable) so the model knows to
 *     write directly with the Write tool.
 *   - When MEMORY.md exists and is readable AND ≤ 50 KB, its content is
 *     truncated to {@link AUTO_MEMORY_MAX_LINES} lines and appended under a
 *     "## Current memory index" heading. Truncation appends a literal marker
 *     line so the model knows there is more on disk.
 *
 * The persistence directive line contains the EXACT substring expected by
 * tests (mirrors the SDK's Uf8 template byte-for-byte):
 *   "This directory already exists — write to it directly with the Write
 *    tool (do not run mkdir or check for its existence)."
 *
 * @param {object} params
 * @param {string} [params.memoryDir] - Absolute path to the auto-memory directory.
 * @returns {string} Joined section string, or '' when `memoryDir` is falsy.
 */
export function buildAutoMemorySection({ memoryDir }) {
  if (!memoryDir) return "";

  const memoryIndexPath = join(memoryDir, "MEMORY.md");

  let memoryContent = "";
  try {
    if (existsSync(memoryIndexPath)) {
      let oversized = false;
      try {
        const st = statSync(memoryIndexPath);
        if (st && typeof st.size === "number" && st.size > AUTO_MEMORY_MAX_BYTES) {
          oversized = true;
          console.warn(
            `[pi-system-prompt] MEMORY.md exceeds ${AUTO_MEMORY_MAX_BYTES} bytes (${st.size}); treating as empty`,
          );
        }
      } catch (statErr) {
        console.warn(
          `[pi-system-prompt] failed to stat MEMORY.md at ${memoryIndexPath}: ${statErr?.message || statErr}`,
        );
      }

      if (!oversized) {
        const raw = readFileSync(memoryIndexPath, "utf8");
        const lines = raw.split("\n");
        if (lines.length > AUTO_MEMORY_MAX_LINES) {
          const capped = lines.slice(0, AUTO_MEMORY_MAX_LINES);
          capped.push(`... (truncated, MEMORY.md > ${AUTO_MEMORY_MAX_LINES} lines)`);
          memoryContent = capped.join("\n");
        } else {
          memoryContent = raw;
        }
      }
    }
  } catch (err) {
    // ENOENT or any other read error: leave content empty. The directive
    // section is still emitted below so the model knows to create MEMORY.md.
    if (err && err.code !== "ENOENT") {
      console.warn(
        `[pi-system-prompt] failed to read MEMORY.md at ${memoryIndexPath}: ${err?.message || err}`,
      );
    }
  }

  const parts = [];

  // 1. Heading
  parts.push("# Memory");

  // 2. Persistence directive — CRITICAL: contains the literal Uf8 substring
  //    expected by the SDK-parity guard. The em-dash is U+2014.
  parts.push(
    `You have a persistent memory directory at \`${memoryDir}\`. This directory already exists — write to it directly with the Write tool (do not run mkdir or check for its existence). Its contents persist across conversations.`,
  );

  // 3. Recall guidance
  parts.push(
    "As you work, consult your memory files to build on previous experience. When you encounter a mistake that seems like it could be common, check memory for relevant notes — and if nothing is written yet, record what you learned.",
  );

  // 4. Guidelines
  parts.push(
    "## Guidelines\n\n" +
      "- MEMORY.md is the curated index — keep it under 200 lines. Lines past 200 are truncated.\n" +
      "- Use separate topic files for detail; semantic filenames are required (no timestamps): `feedback_*.md`, `decision_*.md`, `user_*.md`, `project_*.md`, `reference_*.md`.\n" +
      "- Use the Write tool to create new memory files. Use the Edit tool to update existing ones.",
  );

  // 5. What to save
  parts.push(
    "## What to save\n\n" +
      "- Stable patterns and conventions that are non-obvious from the code\n" +
      "- Hard-won fixes for tricky bugs (so future-you doesn't re-solve them)\n" +
      "- User preferences expressed in conversation\n" +
      "- Architectural decisions and their rationale",
  );

  // 6. Current memory index (only when content was loaded)
  if (memoryContent && memoryContent.trim().length > 0) {
    parts.push(`## Current memory index\n\n${memoryContent}`);
  }

  return parts.join("\n\n");
}

/**
 * Build the unified `mcp` proxy documentation section for Pi.
 *
 * IMPORTANT: Unlike the Claude SDK path (which registers each MCP tool individually
 * as `mcp__server__tool`), Pi registers a SINGLE proxy tool named `mcp` that brokers
 * access to every connected MCP server — both user-configured external servers
 * (.mcp.json) and Orion's internal SDK MCP servers (orion / canvas / orion-tools)
 * when proxy mode is enabled (Phase 5, 2026-04-28). This matches the pi-mcp-adapter
 * reference design ("Tools are NOT registered with Pi — only the unified `mcp`
 * proxy tool is registered. This keeps the LLM context small.") and keeps the
 * OpenAI strict-validator from ever seeing internal tool schemas at session start.
 *
 * The Pi system prompt MUST teach the proxy syntax, not advertise direct
 * `mcp__*` tool names that do not exist in Pi's tool registry under proxy mode.
 *
 * @param {object} opts
 * @param {string[]} opts.webServers - Enabled web server names ('exa', 'firecrawl')
 * @param {boolean} [opts.hasInternalProxy=false] - Phase 5: emit the
 *   "Internal Orion tools" sub-section (categories only, no per-tool enum) so
 *   the agent knows where to look without paying the token cost of 37 schemas.
 * @param {Array<{serverName: string, tools: Array<{name: string, description: string}>}>} [opts.internalToolCatalog]
 *   Phase 5b: when provided alongside `hasInternalProxy:true`, append a
 *   "Common tools" subsection listing each internal tool's name + a
 *   ≤80-char description. Output is capped at ~3 KB total. Catalog
 *   names only — schemas remain hidden.
 * @returns {string}
 */
function buildMcpProxySection({
  webServers,
  hasInternalProxy = false,
  internalToolCatalog,
  // WS-A1.6: when false, external/web tools are FLATTENED as named
  // `mcp__<server>__<tool>` functions on this route — teach direct named calls,
  // NOT the `mcp({tool,args})` proxy envelope. Default true preserves the proxy
  // wording for OpenAI-Responses routes and every existing caller.
  proxyEnvelope = true,
}) {
  // qn() = the exact name the model must call. In flatten mode that's the
  // namespaced `mcp__<server>__<tool>`; in proxy mode the bare tool name (the
  // proxy resolves the server). Prompt-source-parity: examples must match the
  // registered tool name verbatim.
  const qn = (server, tool) => (proxyEnvelope ? tool : `mcp__${server}__${tool}`);

  if (!proxyEnvelope) {
    return buildFlattenedMcpSection({ webServers, qn });
  }

  const parts = ["## Available Tools via the `mcp` proxy\n"];
  parts.push(
    "Orion exposes a unified `mcp` proxy tool that brokers access to every connected " +
      "MCP server. Use it to discover tools by keyword and call them on demand. " +
      "**Always prefer these over built-in WebSearch/WebFetch when relevant.**\n",
  );

  parts.push("### How to call MCP tools");
  parts.push("Use the `mcp` tool with these parameter modes:");
  parts.push(
    '- **Call a tool**: `mcp({ tool: "<tool_name>", args: "<json_string>" })` — e.g. `mcp({ tool: "web_search_exa", args: \'{"query":"latest LLM news"}\' })`',
  );
  parts.push(
    '- **Search for tools**: `mcp({ search: "<keyword>" })` — finds tools by keyword across all servers',
  );
  parts.push(
    '- **Inspect a tool**: `mcp({ describe: "<tool_name>" })` — returns the tool\'s full parameter schema',
  );
  parts.push(
    "- **Server status**: `mcp({})` — lists connected servers and their tool counts\n",
  );

  parts.push(
    "Note: `args` is a **JSON-encoded string**, not an inline object. The proxy parses it before forwarding to the MCP server.\n",
  );

  // Phase 5: Internal Orion tools — categories only. The agent uses
  // `mcp.search` to discover concrete tool names. We do NOT enumerate the
  // 37 internal tool names here because that would defeat the token-cost
  // benefit of the proxy (the whole point is keeping the prompt small).
  //
  // Phase 5b (lite-plan/mcp-proxy-model-gate-2026-04-29): when the caller
  // passes `internalToolCatalog`, we ALSO emit a "Common tools" subsection
  // with concrete tool names + ≤80-char descriptions. This is gated on
  // `hasInternalProxy:true` (so it only fires for OpenAI Responses
  // routes after Phase 5b's model-aware default). Output is capped at
  // ~3 KB. Schemas are still hidden — names only, so the strict
  // validator never sees the discriminatedUnion.
  if (hasInternalProxy) {
    parts.push("### Internal Orion tools");
    parts.push(
      "These categories are reachable via the same `mcp` syntax — use `mcp({ search: \"<keyword>\" })` to find concrete tool names:",
    );
    parts.push(
      "- **memory & PARA** (server `orion`): knowledge_search, recall, query_para, manage_task, manage_entity, link_entities, manage_inbox, list_sessions, knowledge_graph, …",
    );
    parts.push(
      "- **canvas display** (server `canvas`): canvas, sheet_operation, social_preview",
    );
    parts.push(
      "- **file ops & coordination** (server `orion-tools`): edit_file, write_file, read_file, read_outline, context_cache, session_manager, team_msg, delegate_to_cli, …\n",
    );

    const catalogBlock = renderInternalToolCatalog(internalToolCatalog);
    if (catalogBlock) parts.push(catalogBlock);
  }

  if (webServers.includes("exa")) {
    parts.push("### Exa (neural semantic search) — server name: `exa`");
    parts.push("- `web_search_exa(query)` — Semantic web search");
    parts.push("- `crawling_exa(url)` — Fetch clean content from a URL");
    parts.push(
      "- `get_code_context_exa(query)` — Code examples from GitHub/SO/docs",
    );
    parts.push(
      "- `deep_search_exa(query)` — Deep multi-pass search for comprehensive research",
    );
    parts.push(
      "- `company_research_exa(name)` — Business info, news, competitor analysis\n",
    );
  }

  if (webServers.includes("firecrawl")) {
    parts.push("### Firecrawl (deep extraction) — server name: `firecrawl`");
    parts.push("- `firecrawl_scrape(url)` — Deep extraction to markdown");
    parts.push(
      "- `firecrawl_search(query)` — Web search with optional scraping",
    );
    parts.push(
      "- `firecrawl_extract(url, schema)` — Structured data extraction with JSON schema",
    );
    parts.push("- `firecrawl_crawl(url)` — Recursively crawl an entire site");
    parts.push("- `firecrawl_map(url)` — Discover all URLs on a domain\n");
  }

  if (webServers.includes("exa") && webServers.includes("firecrawl")) {
    parts.push("### When to use which");
    parts.push(
      "- **Search the web** → `web_search_exa` (semantic) or `firecrawl_search` (keyword + scrape)",
    );
    parts.push(
      "- **Read a URL** → `firecrawl_scrape` (deep) or `crawling_exa` (fast)",
    );
    parts.push("- **Find code** → `get_code_context_exa`");
    parts.push("- **Deep research** → `deep_search_exa`");
    parts.push("- **Structured extraction** → `firecrawl_extract`\n");
  }

  parts.push("### Concrete examples");
  if (webServers.includes("exa")) {
    parts.push("```");
    parts.push(
      'mcp({ tool: "web_search_exa", args: \'{"query":"Tauri 2.0 sidecar architecture","numResults":5}\' })',
    );
    parts.push("```");
  }
  if (webServers.includes("firecrawl")) {
    parts.push("```");
    parts.push(
      'mcp({ tool: "firecrawl_scrape", args: \'{"url":"https://docs.rs/tauri/latest/tauri/"}\' })',
    );
    parts.push("```");
  }
  parts.push("");
  parts.push(
    'If you are uncertain of an exact tool name or its schema, call `mcp({ search: "..." })` or `mcp({ describe: "..." })` first.',
  );
  return parts.join("\n");
}

/**
 * WS-A1.6 — flatten-route variant of the MCP web-tools section. On non-OpenAI-
 * Responses routes the external/web tools are registered as NAMED functions
 * (`mcp__<server>__<tool>`), so this teaches direct named calls with a normal
 * arguments object — NOT the `mcp({tool,args})` proxy envelope. The internal-
 * tools subsection is omitted here: on flatten routes internal tools are also
 * named functions and are documented by the system-tools prose, not the proxy.
 *
 * @param {{webServers: string[], qn: (server:string, tool:string)=>string}} opts
 * @returns {string}
 */
function buildFlattenedMcpSection({ webServers, qn }) {
  const parts = ["## Web tools (named functions)\n"];
  parts.push(
    "Web search and other MCP server tools are registered as **named functions** you " +
      "call directly — e.g. `" +
      qn("exa", "web_search_exa") +
      "({ query: \"latest LLM news\" })`. There is no `mcp` proxy envelope on this model: " +
      "call the tool by its full name with a normal arguments **object** (not a JSON " +
      "string). **Always prefer these over built-in WebSearch/WebFetch when relevant.**\n",
  );

  if (webServers.includes("exa")) {
    parts.push("### Exa (neural semantic search)");
    parts.push(`- \`${qn("exa", "web_search_exa")}(query)\` — Semantic web search`);
    parts.push(`- \`${qn("exa", "crawling_exa")}(url)\` — Fetch clean content from a URL`);
    parts.push(
      `- \`${qn("exa", "get_code_context_exa")}(query)\` — Code examples from GitHub/SO/docs`,
    );
    parts.push(
      `- \`${qn("exa", "deep_search_exa")}(query)\` — Deep multi-pass research search`,
    );
    parts.push(
      `- \`${qn("exa", "company_research_exa")}(name)\` — Business info, news, competitors\n`,
    );
  }

  if (webServers.includes("firecrawl")) {
    parts.push("### Firecrawl (deep extraction)");
    parts.push(`- \`${qn("firecrawl", "firecrawl_scrape")}(url)\` — Deep extraction to markdown`);
    parts.push(
      `- \`${qn("firecrawl", "firecrawl_search")}(query)\` — Web search with optional scraping`,
    );
    parts.push(
      `- \`${qn("firecrawl", "firecrawl_extract")}(url, schema)\` — Structured data extraction`,
    );
    parts.push(`- \`${qn("firecrawl", "firecrawl_crawl")}(url)\` — Recursively crawl a site`);
    parts.push(`- \`${qn("firecrawl", "firecrawl_map")}(url)\` — Discover all URLs on a domain\n`);
  }

  if (webServers.includes("exa") && webServers.includes("firecrawl")) {
    parts.push("### When to use which");
    parts.push(
      `- **Search the web** → \`${qn("exa", "web_search_exa")}\` (semantic) or \`${qn("firecrawl", "firecrawl_search")}\` (keyword + scrape)`,
    );
    parts.push(
      `- **Read a URL** → \`${qn("firecrawl", "firecrawl_scrape")}\` (deep) or \`${qn("exa", "crawling_exa")}\` (fast)`,
    );
    parts.push(`- **Find code** → \`${qn("exa", "get_code_context_exa")}\``);
    parts.push(`- **Deep research** → \`${qn("exa", "deep_search_exa")}\`\n`);
  }

  parts.push("### Concrete examples");
  if (webServers.includes("exa")) {
    parts.push("```");
    parts.push(
      `${qn("exa", "web_search_exa")}({ query: "Tauri 2.0 sidecar architecture", numResults: 5 })`,
    );
    parts.push("```");
  }
  if (webServers.includes("firecrawl")) {
    parts.push("```");
    parts.push(
      `${qn("firecrawl", "firecrawl_scrape")}({ url: "https://docs.rs/tauri/latest/tauri/" })`,
    );
    parts.push("```");
  }
  return parts.join("\n");
}

// ──────────────────────────────────────────────────────────────────────
// Phase 5b: Internal tool catalog rendering
// (lite-plan/mcp-proxy-model-gate-2026-04-29)
// ──────────────────────────────────────────────────────────────────────

/**
 * Maximum bytes for the rendered "Common tools" subsection. Hard cap to
 * keep total prompt growth bounded even if the internal MCP surface
 * doubles in size. Budget is for the catalog block ALONE — the proxy
 * section's surrounding scaffolding (separator newlines, "If you are
 * uncertain..." trailing note) is not counted against this cap.
 */
const INTERNAL_TOOL_CATALOG_MAX_BYTES = 2900;

/**
 * Per-tool description ceiling. Truncates at the last whitespace before
 * 80 chars so we never cut mid-word.
 */
const TOOL_DESCRIPTION_MAX_CHARS = 80;

/**
 * Truncate a tool description to ≤ TOOL_DESCRIPTION_MAX_CHARS, breaking
 * at the last word boundary when possible. Preserves any "Read-only:"
 * (or similar) prefix verbatim — those flags help the agent.
 *
 * @param {string} desc
 * @returns {string}
 */
function truncateToolDescription(desc) {
  if (!desc || typeof desc !== "string") return "";
  const flat = desc.replace(/\s+/g, " ").trim();
  if (flat.length <= TOOL_DESCRIPTION_MAX_CHARS) return flat;
  const sliced = flat.slice(0, TOOL_DESCRIPTION_MAX_CHARS);
  const lastSpace = sliced.lastIndexOf(" ");
  const safeSlice = lastSpace > 40 ? sliced.slice(0, lastSpace) : sliced;
  return `${safeSlice.replace(/[\s.,;:]+$/, "")}…`;
}

/**
 * Render the "Common tools" subsection from a dynamic catalog.
 *
 * Returns an empty string when:
 *   - catalog is missing/empty
 *   - catalog has no tools across any server
 *
 * Output shape:
 *   ### Common tools (call directly via the `mcp` tool)
 *   - <tool_name>: <≤80-char description>
 *   - …
 *
 * Capped at INTERNAL_TOOL_CATALOG_MAX_BYTES — additional tools beyond
 * the cap are dropped silently (best-effort UX, not a correctness gate).
 *
 * @param {Array<{serverName: string, tools: Array<{name: string, description: string}>}>} [catalog]
 * @returns {string}
 */
function renderInternalToolCatalog(catalog) {
  if (!Array.isArray(catalog) || catalog.length === 0) return "";

  // Flatten all servers into a single ordered list of {server, name, description}.
  // Order: server-by-server in the order extractMcpToolDefs returned them
  // (currently: orion → canvas → orion-tools), tools in the order each
  // server registered them. This matches the agent's mental model when
  // they search the proxy — discovery order is preserved.
  //
  // Phase 5b (post-codex P2): each entry MUST carry its server name so the
  // catalog can teach `mcp({ tool, server })` instead of bare names.
  // CombinedMcpManager.findToolServer() prefers EXTERNAL servers when names
  // collide, so a user's external MCP exposing a generic name like
  // `read_file` would shadow Orion's internal tool unless `server` is
  // disambiguated.
  /** @type {Array<{ serverName: string, name: string, description: string }>} */
  const flat = [];
  for (const server of catalog) {
    if (!server || !Array.isArray(server.tools)) continue;
    const serverName =
      typeof server.serverName === "string" && server.serverName
        ? server.serverName
        : "";
    for (const t of server.tools) {
      if (!t || typeof t.name !== "string" || !t.name) continue;
      flat.push({
        serverName,
        name: t.name,
        description: typeof t.description === "string" ? t.description : "",
      });
    }
  }
  if (flat.length === 0) return "";

  // Phase 5b: header phrasing must match the actual Pi tool surface — only
  // `mcp({ tool, args, server })` is callable. Models can copy header
  // phrasing verbatim, so we name the real syntax explicitly AND require
  // `server` so a user's external MCP can never shadow an internal tool by
  // accident. The "skip the search→describe round-trip" framing is the UX
  // win this catalog exists to deliver.
  const header =
    "### Common tools (call directly via the `mcp` tool)\n" +
    "Skip the search→describe round-trip when you know the name. Use `mcp({ tool: \"<name>\", server: \"<server>\", args: \"<json_string>\" })` — `args` is a JSON-encoded string, not an inline object. Always pass `server` so a user's external MCP can never shadow an internal Orion tool by name collision.\n";

  const lines = [];
  // Account for the closing newline that wraps the section.
  let bytes = header.length + 1;
  for (const t of flat) {
    const desc = truncateToolDescription(t.description) || t.name;
    // Prefix with `server/name:` so the catalog is unambiguous about which
    // server backs each tool. Format keeps to one line per tool.
    const prefix = t.serverName ? `${t.serverName}/${t.name}` : t.name;
    const line = `- ${prefix}: ${desc}`;
    // +1 for the joining newline
    if (bytes + line.length + 1 > INTERNAL_TOOL_CATALOG_MAX_BYTES) break;
    lines.push(line);
    bytes += line.length + 1;
  }
  if (lines.length === 0) return "";
  return `${header}${lines.join("\n")}\n`;
}
