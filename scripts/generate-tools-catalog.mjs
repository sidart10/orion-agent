#!/usr/bin/env node
// Tools Catalog Generator
//
// Harvests the model-callable TOOL surface that the frontend cannot otherwise
// enumerate — the in-process internal MCP servers (orion / orion-tools /
// canvas), the Pi runtime built-ins, and the PascalCase
// compatibility aliases — into a browser-safe, synchronous JSON catalog at
// src/lib/generated/tools-catalog.json, and a canonical Pi availability
// manifest at src/lib/generated/cross-engine-tools.json.
//
// Same pattern as generate-agent-registry.mjs / generate-skill-registry.mjs:
// a deterministic prebuild step that compiles a static artifact. The Studio
// Tools tab composes this catalog with LIVE IPC for the dynamic sources
// (external MCP servers, OAuth status, CLI delegation tools, plugin tools).
//
// HOW IT WORKS — DI-stub harvest (no live sidecar, no DB, no network):
//   Each internal MCP server is built by a dependency-injected factory:
//     createMemoryMcpServer({ tool, createSdkMcpServer, ... })
//     createOrionToolsMcpServer({ tool, createSdkMcpServer, ... })
//     createCanvasMcpServer({ tool, createSdkMcpServer, ... })
//   The factories call tool(name, description, zodSchema, handler, { annotations })
//   at CONSTRUCTION time and createSdkMcpServer({ name, tools }) once. The tool
//   handlers do all their I/O at CALL time, so construction is pure. We pass
//   STUB tool / createSdkMcpServer that simply CAPTURE the metadata, then read
//   it back. Zod schemas are converted to JSON Schema via Zod 4's native
//   z.toJSONSchema() (the sidecar's own zod instance, resolved below).
//
// The server keys (orion / orion-tools / canvas) match the
// internal tool groups that buildNeutralMcpCatalog registers in
// src-tauri/sidecar/query/neutral-mcp-catalog.mjs; engine/mcp-bridge.mjs
// exposes each tool as `mcp__<key>__<tool>`.
//
// The compatibility aliases are NOT in the sidecar as tool definitions, so
// they are a curated list checked against the live CLAUDE_TO_PI_TOOLS map at
// generation time. They are called by bare name (no namespace) and form a
// single locked pseudo-server, "Compatibility aliases" (Spec 9 Task 13 —
// formerly "Claude core", back when a second engine provided them natively).
//
// Usage:
//   node scripts/generate-tools-catalog.mjs          # Generate
//   node scripts/generate-tools-catalog.mjs --check   # Verify freshness (CI)

import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import {
  ALLOWED_PI_MCP_COLLISIONS,
  assertNoUnexpectedPiMcpCollisions,
  derivePiMcpCollisions,
} from './lib/tool-collision-policy.mjs'
import {
  COMPAT_ALIAS_TOOLS,
  assertAliasesMatchRuntime,
} from './lib/compat-alias-policy.mjs'

// Harvesting Pi core imports the sidecar's pi-session module, which warns on
// module-init if ORION_APP_DATA_DIR is unset. The generator has no app data —
// give it a throwaway dir so the build log stays clean.
if (!process.env.ORION_APP_DATA_DIR) process.env.ORION_APP_DATA_DIR = tmpdir()

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const SIDECAR_DIR = join(ROOT, 'src-tauri', 'sidecar')
const OUTPUT_DIR = join(ROOT, 'src', 'lib', 'generated')
const OUTPUT_FILE = join(OUTPUT_DIR, 'tools-catalog.json')
const CROSS_ENGINE_OUTPUT_FILE = join(OUTPUT_DIR, 'cross-engine-tools.json')
const RESOLVE_AGENT_TOOLS_FILE = join(SIDECAR_DIR, 'engine', 'resolve-agent-tools.mjs')

// ---------------------------------------------------------------------------
// Resolve the SIDECAR's zod instance (so z.toJSONSchema runs on the exact
// module that built the captured schemas — avoids cross-realm mismatches).
// ---------------------------------------------------------------------------

// Resolve packages from the SIDECAR's node_modules (where the real engine deps
// live), not the repo root — used for zod (internal-server schemas) AND the
// pi-coding-agent built-in tool factories (Pi core harvest).
const sidecarRequire = createRequire(join(SIDECAR_DIR, 'package.json'))

let z
try {
  const zodEntry = sidecarRequire.resolve('zod')
  const zodMod = await import(pathToFileURL(zodEntry).href)
  z = zodMod.z ?? zodMod.default?.z ?? zodMod.default
  if (!z || typeof z.toJSONSchema !== 'function') {
    throw new Error('resolved zod has no toJSONSchema (need zod >= 4)')
  }
} catch (err) {
  console.error(`ERROR: failed to resolve sidecar zod: ${err.message}`)
  process.exit(1)
}

// ---------------------------------------------------------------------------
// DI stubs
// ---------------------------------------------------------------------------

/** Stub for the injected tool() factory — captures metadata, returns a marker. */
function stubTool(name, description, schema, _handler, options) {
  return {
    __orionTool: {
      name,
      description: description || '',
      schema,
      annotations: (options && options.annotations) || {},
    },
  }
}

/** Stub for createSdkMcpServer() — captures the registered tools. */
function stubCreateSdkMcpServer({ name, version, tools }) {
  return { name, version, __tools: Array.isArray(tools) ? tools : [] }
}

const noop = () => {}

// ---------------------------------------------------------------------------
// Zod -> JSON Schema (per-tool, fail-soft)
// ---------------------------------------------------------------------------

function toJsonSchema(schema, toolName) {
  if (!schema) return null
  try {
    // `io: 'input'` keeps optional fields optional; unrepresentable -> permissive.
    const json = z.toJSONSchema(schema, {
      io: 'input',
      unrepresentable: 'any',
    })
    // Strip the noisy $schema key for a tighter artifact.
    if (json && typeof json === 'object') delete json.$schema
    return json
  } catch (err) {
    console.warn(`  WARN: ${toolName}: zod->json failed (${err.message}) — schema omitted`)
    return null
  }
}

// ---------------------------------------------------------------------------
// Category mapping (cosmetic grouping for the tool-tree)
// ---------------------------------------------------------------------------

const TOOL_CATEGORY = {
  // orion-tools
  edit_file: 'Files',
  write_file: 'Files',
  read_file: 'Files',
  read_many_files: 'Files',
  read_outline: 'Files',
  context_cache: 'Context',
  get_modules_by_depth: 'Workflow',
  classify_folders: 'Workflow',
  detect_changed_modules: 'Workflow',
  session_manager: 'Workflow',
  team_msg: 'Messaging',
  delegate_to_cli: 'Delegation',
  execute_cli_inprocess: 'Delegation',
  cancel_delegation: 'Delegation',
  check_delegations: 'Delegation',
  // orion (memory + PARA)
  knowledge_search: 'Memory',
  user_profile: 'Memory',
  proactive_context: 'Memory',
  knowledge_graph: 'Memory',
  select_project: 'PARA',
  query_para: 'PARA',
  manage_task: 'PARA',
  manage_entity: 'PARA',
  link_entities: 'PARA',
  manage_inbox: 'PARA',
  manage_task_run: 'Tasks',
  create_task_comment: 'Tasks',
  list_sessions: 'Sessions',
  session_transcript: 'Sessions',
  session_summary: 'Sessions',
  peek_session: 'Sessions',
  cross_project_feed: 'Sessions',
  spawn_session: 'Spawn',
}

const SERVER_DEFAULT_CATEGORY = {
  orion: 'Memory',
  'orion-tools': 'Files',
  canvas: 'Canvas',
}

function categoryFor(toolName, serverKey) {
  return TOOL_CATEGORY[toolName] || SERVER_DEFAULT_CATEGORY[serverKey] || 'General'
}

// ---------------------------------------------------------------------------
// Internal MCP servers — DI factory harvest
// ---------------------------------------------------------------------------

// Short server descriptions (the factories don't carry one). Hand-written;
// kept terse + grounded. Edit here if a server's purpose changes.
const SERVER_META = {
  orion: {
    name: 'orion',
    description:
      "Orion's memory, knowledge, and PARA layer. Semantic memory search, the user profile, project selection, and CRUD over PARA tasks, entities, the inbox, and the knowledge graph — plus session history readback.",
  },
  'orion-tools': {
    name: 'orion-tools',
    description:
      'Fast local file operations and CLI delegation. In-process editing, reading, and writing of files without sandbox overhead, plus forking expensive analysis to gemini, codex, qwen, or claude. Runs in-process alongside the main agent.',
  },
  canvas: {
    name: 'canvas',
    description:
      'Render and control the canvas panel — widgets, documents, sheets, and media — so the agent can show work visually beside the chat.',
  },
}

async function harvestInternalServers() {
  /** @type {Array<{key:string,name:string,kind:string,namespace:string,description:string,tools:any[]}>} */
  const servers = []

  // --- orion (memory + PARA) ---
  {
    const { createMemoryMcpServer } = await import(
      pathToFileURL(join(SIDECAR_DIR, 'memory', 'tools.mjs')).href
    )
    const server = createMemoryMcpServer({
      log: noop,
      tool: stubTool,
      createSdkMcpServer: stubCreateSdkMcpServer,
      invoke: async () => [],
      emit: noop,
      getRequestId: () => 'catalog-gen',
      getConversationId: () => null,
      // Surface the most-permissive set so spawn_session is included.
      sessionType: 'chat',
      spawnDepth: 0,
      allowSpawn: true,
    })
    servers.push(buildServerEntry('orion', server))
  }

  // --- orion-tools (CCW file ops + delegation) ---
  {
    const { createOrionToolsMcpServer } = await import(
      pathToFileURL(join(SIDECAR_DIR, 'ccw', 'orion-tools-mcp-server.mjs')).href
    )
    const server = createOrionToolsMcpServer({
      log: noop,
      tool: stubTool,
      createSdkMcpServer: stubCreateSdkMcpServer,
      cwd: ROOT,
      getRequestId: () => 'catalog-gen',
    })
    servers.push(buildServerEntry('orion-tools', server))
  }

  // --- canvas ---
  {
    const { createCanvasMcpServer } = await import(
      pathToFileURL(join(SIDECAR_DIR, 'canvas', 'canvas-tools.mjs')).href
    )
    const server = createCanvasMcpServer({
      log: noop,
      tool: stubTool,
      createSdkMcpServer: stubCreateSdkMcpServer,
      cwd: ROOT,
    })
    servers.push(buildServerEntry('canvas', server))
  }

  return servers
}

function buildServerEntry(key, server) {
  const meta = SERVER_META[key] || { name: key, description: '' }
  const captured = (server.__tools || [])
    .filter((t) => t && t.__orionTool)
    .map((t) => t.__orionTool)

  const tools = captured.map((t) => ({
    name: t.name,
    description: t.description,
    category: categoryFor(t.name, key),
    annotations: normalizeAnnotations(t.annotations),
    inputSchema: toJsonSchema(t.schema, `${key}/${t.name}`),
  }))

  return {
    key,
    name: meta.name,
    kind: 'internal',
    // Bridged into the Pi runtime via engine/mcp-bridge.mjs. (Was 'both' while
    // the Claude SDK served them natively — Spec 9 Task 13.)
    engine: 'pi',
    namespace: `mcp__${key}__*`,
    locked: false,
    description: meta.description,
    tools,
  }
}

function normalizeAnnotations(a) {
  return {
    readOnly: a.readOnly === true,
    destructive: a.destructive === true,
    openWorld: a.openWorld === true,
  }
}

// ---------------------------------------------------------------------------
// Pi core — the Pi engine's tool surface (GAP-3 dual-engine parity)
//
// Two layers, both harvested mechanically so they can never drift:
//   (1) The 7 pi-coding-agent built-in coding tools (read/bash/edit/write/
//       grep/find/ls) — created by the package's own factories. NOTE: these
//       are LOWERCASE (read, not Read) — the Pi engine's real registered names.
//   (2) The Orion-injected Pi tools from engine/pi-tools.mjs::createOrionTools
//       (knowledge_search, spawn_subagent, agents_list, agent_info,
//       ask_user_question, TodoWrite, switch_model, the `mcp` proxy).
// Pi ToolDefinitions use @sinclair/typebox `parameters`, which ARE JSON Schema
// already — serialized directly, no conversion.
// ---------------------------------------------------------------------------

// Per-tool category + annotation + (optional, for tools with DYNAMIC runtime
// descriptions) a stable description override so `--check` freshness never flaps.
const PI_TOOL_META = {
  // built-in coding tools
  read: { category: 'Files', readOnly: true },
  ls: { category: 'Files', readOnly: true },
  grep: { category: 'Files', readOnly: true },
  find: { category: 'Files', readOnly: true },
  write: { category: 'Files' },
  edit: { category: 'Files' },
  bash: { category: 'Execution' },
  // Orion-injected Pi tools
  knowledge_search: { category: 'Memory', readOnly: true },
  spawn_subagent: {
    category: 'Agent',
    description:
      'Delegate work to a subagent. Replicates the Claude SDK Agent/Task tool and adds `chain` (sequential pipeline) and `parallel` (bounded fan-out) modes.',
  },
  agents_list: { category: 'Agent', readOnly: true },
  agent_info: { category: 'Agent', readOnly: true },
  ask_user_question: { category: 'Interaction' },
  TodoWrite: { category: 'Planning' },
  switch_model: { category: 'Session' },
  mcp: {
    category: 'Delegation',
    openWorld: true,
    description:
      'Proxy to connected external MCP servers — search, describe, and call their tools. The available servers depend on your `.mcp.json` and the active route.',
  },
}

const PI_BUILTIN_FACTORIES = [
  'createReadTool',
  'createWriteTool',
  'createEditTool',
  'createGrepTool',
  'createFindTool',
  'createLsTool',
  'createBashTool',
]

/** TypeBox `parameters` are already JSON-Schema-shaped — clone away symbol keys. */
function typeboxToJsonSchema(params, toolName) {
  if (!params) return null
  try {
    const json = JSON.parse(JSON.stringify(params))
    if (json && typeof json === 'object') delete json.$schema
    return json
  } catch (err) {
    console.warn(`  WARN: pi/${toolName}: typebox->json failed (${err.message}) — schema omitted`)
    return null
  }
}

function buildPiTool(name, description, params) {
  const meta = PI_TOOL_META[name] || { category: 'General' }
  return {
    name,
    description: meta.description || description || '',
    category: meta.category || 'General',
    annotations: {
      readOnly: meta.readOnly === true,
      destructive: meta.destructive === true,
      openWorld: meta.openWorld === true,
    },
    inputSchema: typeboxToJsonSchema(params, name),
  }
}

/**
 * Resolve a package's ESM entry from the sidecar's node_modules (the package is
 * ESM-only: `exports["."]` has no `require`/`default` condition, so CJS
 * require.resolve fails — read the manifest + entry path directly instead).
 */
function resolveSidecarEsmEntry(pkgName) {
  const candidates = [
    join(SIDECAR_DIR, 'node_modules', ...pkgName.split('/')),
    join(ROOT, 'node_modules', ...pkgName.split('/')), // hoisted fallback
  ]
  for (const dir of candidates) {
    const manifest = join(dir, 'package.json')
    if (!existsSync(manifest)) continue
    const pkg = JSON.parse(readFileSync(manifest, 'utf-8'))
    const rel = pkg.exports?.['.']?.import ?? pkg.module ?? pkg.main ?? 'index.js'
    return pathToFileURL(join(dir, rel)).href
  }
  throw new Error(`${pkgName} not found in sidecar/root node_modules`)
}

async function harvestPiCore() {
  const tools = []

  // (1) pi-coding-agent built-in coding tools — call each factory with a stub cwd.
  const piPkg = await import(resolveSidecarEsmEntry('@earendil-works/pi-coding-agent'))
  for (const factory of PI_BUILTIN_FACTORIES) {
    const make = piPkg[factory]
    if (typeof make !== 'function') {
      console.warn(`  WARN: pi-coding-agent.${factory} not found — skipped`)
      continue
    }
    const t = make('/tmp')
    tools.push(buildPiTool(t.name, t.description, t.parameters))
  }

  // (2) Orion-injected Pi tools — createOrionTools with capture-only stub deps
  // (gates accept trivial stubs; this surfaces the MAXIMAL injected set).
  const { createOrionTools, describeSpawnSubagentTool } = await import(
    pathToFileURL(join(SIDECAR_DIR, 'engine', 'pi-tools.mjs')).href
  )
  const res = createOrionTools({
    invoke: async () => [],
    log: noop,
    emit: noop,
    getRequestId: () => 'catalog-gen',
    getConversationId: () => null,
    route: { engine: 'pi', provider: 'stub', modelId: 'stub' },
    cwd: '/tmp',
    agentsDir: join(ROOT, 'prompts', 'agents'),
    capabilities: {},
    mcpToolDefs: [], // skip bridged mcp__* dupes — already listed as internal servers
    mcpManager: { serverNames: [] }, // truthy → include the `mcp` proxy row
  })
  const injected = Array.isArray(res?.tools) ? res.tools : Array.isArray(res) ? res : []
  for (const t of injected) {
    if (!t || !t.name) continue
    tools.push(buildPiTool(t.name, t.description, t.parameters))
  }
  if (!injected.some((tool) => tool?.name === 'spawn_subagent')) {
    const descriptor = describeSpawnSubagentTool({
      agentsDir: join(ROOT, 'prompts', 'agents'),
    })
    const knowledgeIndex = tools.findIndex((tool) => tool?.name === 'knowledge_search')
    tools.splice(
      knowledgeIndex >= 0 ? knowledgeIndex + 1 : tools.length,
      0,
      buildPiTool(descriptor.name, descriptor.description, descriptor.parameters),
    )
  }

  return {
    key: 'pi-core',
    name: 'Pi core',
    kind: 'builtin',
    engine: 'pi',
    namespace: null, // called by bare (lowercase) name on the Pi engine
    locked: true,
    description:
      'Built-in tools of the **Pi engine** (`provider/model` routes, e.g. `google/gemini-2.5-flash`) — filesystem (read/write/edit/grep/find/ls), execution (bash), and the Orion-injected toolset (knowledge_search, spawn_subagent, agents_list, switch_model, the `mcp` proxy). Names are lowercase — these are the engine\'s real registered names; the PascalCase forms under **Compatibility aliases** resolve onto them. Availability is per-session: bash is gated by code-execution settings, write/edit by file-edit settings, switch_model by model-switch settings.',
    tools,
  }
}

// ---------------------------------------------------------------------------
// Orion CLI — the bundled `orion` CLI surface (GAP-2)
//
// The `orion` CLI ships with the app and is invoked through the Bash tool
// (sandbox-excluded via `orion:*`), so it is "always on" but enumerable only
// here. Media subcommands are harvested from the dependency-free manifest
// (cli/commands/media-manifest.mjs) so they can never drift.
//
// SYNC: the group-level list below is curated against the AUTHORITATIVE
// dispatcher map COMMAND_GROUPS in cli/orion-cli.mjs (NOT its HELP_TEXT, which
// is itself stale — it omits `cli`/`delegate`). orion-cli.mjs calls main() at
// import time (no entry guard), so the keys cannot be mechanically imported
// here without executing the CLI. When you add/remove a group in COMMAND_GROUPS
// (or CCW_PROXY_GROUPS), update this list to match.
// ---------------------------------------------------------------------------

const ORION_CLI_GROUPS = [
  { name: 'session', category: 'CLI groups', description: 'Session management — list, history, context, peek, active, spawn.' },
  { name: 'para', category: 'CLI groups', description: 'PARA entity & task management — list/create/update tasks, plan, queue, execute, discover.' },
  { name: 'cron', category: 'CLI groups', description: 'Cron job management — list, create, update, delete scheduled jobs.' },
  { name: 'knowledge', category: 'CLI groups', description: 'Knowledge base — search, store, list, get, extract, consolidate, jobs.' },
  { name: 'feed', category: 'CLI groups', description: 'Cross-project unified activity timeline (tasks, sessions, cron).' },
  { name: 'delegate', category: 'CLI groups', description: 'Background AI-CLI delegation — returns immediately with a delegationId.' },
  { name: 'cli', category: 'CLI groups', description: 'Foreground AI-CLI delegation (gemini / codex / claude / qwen / opencode).' },
  { name: 'docs', category: 'CLI groups', description: 'Documentation tools — generate module docs, DDD domain docs.' },
  { name: 'spec', category: 'CLI groups', description: 'Project specs — load, init, index, keywords (CCW proxy).' },
  { name: 'context', category: 'CLI groups', description: 'Codebase context packing & smart relevance selection (CCW proxy).' },
  { name: 'index', category: 'CLI groups', description: 'CodexLens code index — init, sync, search, status, rebuild (CCW proxy).' },
  { name: 'modules', category: 'CLI groups', description: 'Workspace module analysis (CCW proxy).' },
  { name: 'classify', category: 'CLI groups', description: 'Classify files / directories (CCW proxy).' },
  { name: 'changes', category: 'CLI groups', description: 'List recent changes (CCW proxy).' },
  { name: 'outline', category: 'CLI groups', description: 'Code-structure outline of a file (CCW proxy).' },
  { name: 'edit', category: 'CLI groups', description: 'Edit file content by path (CCW proxy).' },
  { name: 'write', category: 'CLI groups', description: 'Write file content by path (CCW proxy).' },
  { name: 'read-many', category: 'CLI groups', description: 'Read multiple files at once (CCW proxy).' },
  { name: 'deepwiki', category: 'CLI groups', description: 'Code documentation analysis — symbols, stale (CCW proxy).' },
  { name: 'graph', category: 'CLI groups', description: 'Dependency-graph analysis — nodes, edges, files, impact (CCW proxy).' },
]

async function harvestOrionCli() {
  const { MEDIA_MANIFEST, MEDIA_TYPE_LABEL } = await import(
    pathToFileURL(join(SIDECAR_DIR, 'cli', 'commands', 'media-manifest.mjs')).href
  )

  const mediaTools = MEDIA_MANIFEST.map((m) => ({
    name: `media ${m.type} ${m.command}`,
    description: m.usage
      ? `${m.description}\n\n\`\`\`\norion media ${m.type} ${m.command} ${m.usage}\n\`\`\``
      : m.description,
    category: MEDIA_TYPE_LABEL[m.type] || 'Media',
    annotations: { readOnly: false, destructive: false, openWorld: true },
    inputSchema: null, // CLI flags, not a machine schema (usage shown in description)
  }))

  const groupTools = ORION_CLI_GROUPS.map((g) => ({
    name: g.name,
    description: g.description,
    category: g.category,
    annotations: { readOnly: false, destructive: false, openWorld: false },
    inputSchema: null,
  }))

  return {
    key: 'orion-cli',
    name: 'Orion CLI',
    kind: 'orion-cli',
    engine: 'pi', // invoked via Bash (sandbox-excluded `orion:*`)
    namespace: null, // invoked as a shell command, not an MCP tool
    locked: true, // bundled with the app — always available, cannot be toggled
    description:
      "Orion's bundled command-line tool, invoked through the Bash tool (pre-approved in the sandbox as `orion:*`). Generate media (image / video / music / enhance / effects / avatar), manage PARA tasks, schedule cron jobs, search the knowledge base, and delegate to AI CLIs — all without writing code.",
    tools: [...mediaTools, ...groupTools],
  }
}

// ---------------------------------------------------------------------------
// Compatibility aliases — curated list, drift-checked against the live
// CLAUDE_TO_PI_TOOLS map (see scripts/lib/compat-alias-policy.mjs).
// ---------------------------------------------------------------------------

function buildBuiltinServer() {
  return {
    key: 'builtin',
    name: 'Compatibility aliases',
    kind: 'builtin',
    engine: 'pi', // resolved onto the Pi runtime via CLAUDE_TO_PI_TOOLS
    namespace: null, // called by bare name (no mcp__ prefix)
    locked: true, // always available, cannot be toggled off
    description:
      'Author-facing **aliases** kept for compatibility: agent and skill frontmatter may declare these PascalCase names (Read/Write/Edit/Glob/Grep/Bash/Agent/AskUserQuestion) and the runtime translates them to the real Pi tools under **Pi core** (read/write/edit/find/grep/bash/spawn_subagent/ask_user_question). TodoWrite is native on Pi under the same name. They are not a separate engine — every one executes as its Pi counterpart, with the same capability gating.',
    tools: COMPAT_ALIAS_TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
      category: t.category,
      annotations: {
        readOnly: t.readOnly === true,
        destructive: t.destructive === true,
        openWorld: t.openWorld === true,
      },
      inputSchema: null, // no machine schema for the bare-name aliases
    })),
  }
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

function buildCatalog(servers) {
  return {
    _meta: {
      generator: 'scripts/generate-tools-catalog.mjs',
      doNotEdit: true,
      description:
        'Generated catalog of internal MCP tools + Pi runtime built-ins + the PascalCase compatibility aliases. Regenerate with `npm run generate:tools`. Composed at runtime with live IPC for external MCP / CLI / plugin tools.',
      sources: {
        internal: 'src-tauri/sidecar/{memory/tools,ccw/orion-tools-mcp-server,canvas/canvas-tools}.mjs',
        builtin:
          'curated in scripts/lib/compat-alias-policy.mjs, drift-checked against engine/resolve-agent-tools.mjs::CLAUDE_TO_PI_TOOLS',
        piCore: 'src-tauri/sidecar/engine/pi-tools.mjs + @earendil-works/pi-coding-agent built-in factories (DI-stub harvest)',
        orionCli: 'src-tauri/sidecar/cli/commands/media-manifest.mjs (media) + curated group list from cli/orion-cli.mjs',
      },
    },
    servers,
  }
}

function readClaudeToPiToolMap() {
  const source = readFileSync(RESOLVE_AGENT_TOOLS_FILE, 'utf-8')
  const match = source.match(/export\s+const\s+CLAUDE_TO_PI_TOOLS\s*=\s*\{([\s\S]*?)\};/)
  if (!match) {
    throw new Error('failed to locate CLAUDE_TO_PI_TOOLS in resolve-agent-tools.mjs')
  }

  const entries = new Map()
  const re = /([A-Za-z_$][\w$]*|["'][^"']+["'])\s*:\s*["']([^"']+)["']/g
  let m
  while ((m = re.exec(match[1]))) {
    const rawKey = m[1]
    const key = rawKey.startsWith('"') || rawKey.startsWith("'")
      ? rawKey.slice(1, -1)
      : rawKey
    entries.set(key, m[2])
  }
  return entries
}

function createToolAvailability() {
  return {
    piProxyOnly: false,
    servers: [],
    source: null,
  }
}

function addServer(entry, server) {
  if (server && !entry.servers.includes(server)) entry.servers.push(server)
}

function addAvailability(
  tools,
  name,
  { piProxyOnly = false, server, source },
) {
  if (!name) return
  const entry = tools[name] || createToolAvailability()
  entry.piProxyOnly = entry.piProxyOnly || piProxyOnly
  addServer(entry, server)
  if (!entry.source && source) entry.source = source
  tools[name] = entry
}

function sortedTools(tools) {
  const out = {}
  for (const name of Object.keys(tools).sort((a, b) => a.localeCompare(b))) {
    const entry = tools[name]
    out[name] = {
      piProxyOnly: entry.piProxyOnly,
      servers: entry.servers.slice().sort((a, b) => a.localeCompare(b)),
      source: entry.source || 'mcp-bridge',
    }
  }
  return out
}

function buildCrossEngineManifest({ internal, builtin, piCore }) {
  const tools = {}

  // Compatibility aliases. Every one resolves on Pi by construction —
  // assertAliasesMatchRuntime() below fails the generator otherwise — so they
  // are recorded as pi:true with the 'builtin' namespace kept for provenance.
  for (const tool of builtin.tools) {
    addAvailability(tools, tool.name, {
      server: builtin.key,
      source: 'compat-alias',
    })
  }

  const piCoreNames = new Set()
  for (const tool of piCore.tools) {
    piCoreNames.add(tool.name)
    addAvailability(tools, tool.name, {
      server: piCore.key,
      source: 'pi-core',
    })
  }

  const piMcpCollisions = derivePiMcpCollisions({
    piToolNames: piCoreNames,
    internalServers: internal,
  })
  assertNoUnexpectedPiMcpCollisions(piMcpCollisions)

  // Agent configs may be authored with the PascalCase compatibility names,
  // while Pi's coding tools are lowercase. Derive the live alias table from
  // resolve-agent-tools so this manifest reflects the runtime resolver instead
  // of a second hand list.
  const claudeToPi = readClaudeToPiToolMap()
  // Spec 9 Task 13: fail the build if the curated alias group drifts from that
  // runtime map — a stale entry would re-advertise a name nothing can invoke.
  assertAliasesMatchRuntime(Object.fromEntries(claudeToPi), piCoreNames)
  for (const [claudeName, piName] of claudeToPi.entries()) {
    if (!piCoreNames.has(piName)) continue
    addAvailability(tools, claudeName, {
      server: piCore.key,
      source: tools[claudeName]?.source || 'pi-core',
    })
  }

  for (const server of internal) {
    for (const tool of server.tools) {
      const isDirectPi = piCoreNames.has(tool.name)
      addAvailability(tools, tool.name, {
        piProxyOnly: !isDirectPi,
        server: server.key,
        source: isDirectPi ? 'pi-core' : 'mcp-bridge',
      })
    }
  }

  return {
    _meta: {
      generator: 'scripts/generate-tools-catalog.mjs',
      doNotEdit: true,
      description:
        'Generated canonical tool availability manifest for the Pi runtime (Orion is Pi-only since Spec 9). Keys are bare author-facing tool names — including the PascalCase compatibility aliases the runtime translates; servers records the runtime source namespace. PRESENCE is the availability signal: a name absent from this map resolves on nothing and is rejected by tool_validation.rs. Regenerate with `npm run generate:tools`.',
      sources: {
        pi:
          'src-tauri/sidecar/engine/pi-tools.mjs + @earendil-works/pi-coding-agent factories + mcp-bridge dedup/proxy behavior',
        piAliases: 'src-tauri/sidecar/engine/resolve-agent-tools.mjs::CLAUDE_TO_PI_TOOLS',
        internal:
          'in-process MCP factories (orion / orion-tools / canvas) harvested via DI stubs',
      },
      collisions: {
        piCoreMcp: piMcpCollisions,
        allowedPiCoreMcp: [...ALLOWED_PI_MCP_COLLISIONS].sort((a, b) =>
          a.localeCompare(b),
        ),
      },
    },
    tools: sortedTools(tools),
  }
}

function serialize(catalog) {
  return JSON.stringify(catalog, null, 2) + '\n'
}

async function main() {
  const checkMode = process.argv.includes('--check')

  console.log('Harvesting internal MCP servers (DI-stub)...')
  const internal = await harvestInternalServers()
  for (const s of internal) {
    console.log(`  ${s.key}: ${s.tools.length} tools`)
  }
  const builtin = buildBuiltinServer()
  console.log(`  ${builtin.key} (Compatibility aliases): ${builtin.tools.length} tools`)

  console.log('Harvesting Pi core (DI-stub)...')
  const piCore = await harvestPiCore()
  console.log(`  ${piCore.key} (Pi core): ${piCore.tools.length} tools`)

  console.log('Harvesting Orion CLI...')
  const orionCli = await harvestOrionCli()
  console.log(`  ${orionCli.key} (Orion CLI): ${orionCli.tools.length} tools`)

  // Order: the two engine-core pseudo-servers first (Built-in grouping), then
  // the bundled Orion CLI, then the internal MCP servers.
  const servers = [builtin, piCore, orionCli, ...internal]
  const catalog = buildCatalog(servers)
  const output = serialize(catalog)
  const crossEngineManifest = buildCrossEngineManifest({ internal, builtin, piCore })
  const crossEngineOutput = serialize(crossEngineManifest)

  if (checkMode) {
    const expectedOutputs = [
      { file: OUTPUT_FILE, label: 'tools-catalog.json', output },
      {
        file: CROSS_ENGINE_OUTPUT_FILE,
        label: 'cross-engine-tools.json',
        output: crossEngineOutput,
      },
    ]
    for (const expected of expectedOutputs) {
      if (!existsSync(expected.file)) {
        console.error(`ERROR: ${expected.label} is missing — run \`npm run generate:tools\``)
        process.exit(1)
      }
      const current = readFileSync(expected.file, 'utf-8')
      if (current !== expected.output) {
        console.error(`ERROR: ${expected.label} is STALE — run \`npm run generate:tools\``)
        process.exit(1)
      }
      console.log(`${expected.label} is up to date.`)
    }
    return
  }

  if (!existsSync(OUTPUT_DIR)) mkdirSync(OUTPUT_DIR, { recursive: true })
  writeFileSync(OUTPUT_FILE, output, 'utf-8')
  writeFileSync(CROSS_ENGINE_OUTPUT_FILE, crossEngineOutput, 'utf-8')
  const total = servers.reduce((n, s) => n + s.tools.length, 0)
  console.log(`Wrote ${OUTPUT_FILE} — ${servers.length} servers, ${total} tools.`)
  console.log(`Wrote ${CROSS_ENGINE_OUTPUT_FILE} — ${Object.keys(crossEngineManifest.tools).length} canonical tools.`)
}

main()
  .then(() => {
    // Force a clean exit: harvesting pi-tools.mjs pulls the pi-coding-agent /
    // pi-ai module graph, whose module-init side effects (a fire-and-forget
    // pi-agent-loader import, etc.) keep the event loop alive and would
    // otherwise hang the prebuild/CI step. The artifact is already written
    // synchronously via writeFileSync, so exiting here is safe.
    process.exit(0)
  })
  .catch((err) => {
    console.error(`ERROR: ${err.stack || err.message}`)
    process.exit(1)
  })
