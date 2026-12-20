// Compat-alias policy (Spec 9 Task 13)
//
// Extracted from generate-tools-catalog.mjs so the drift guard can be unit
// tested — the generator carries a #!/usr/bin/env node shebang, which Vite
// cannot parse when a spec imports it. Same pattern as tool-collision-policy.mjs.

// Spec 9 Task 13: this list WAS "Claude core" — the Claude Agent SDK's
// built-ins. That engine is gone. What survives is a COMPATIBILITY ALIAS set:
// author-facing PascalCase names that agent/skill frontmatter may still
// declare, which the live alias map translates to real Pi tool names.
//
//   SOURCE OF TRUTH: src-tauri/sidecar/engine/resolve-agent-tools.mjs
//                    ::CLAUDE_TO_PI_TOOLS
//
// Every entry below MUST resolve on Pi — either through that map or as a
// native Pi tool (TodoWrite). Eight former members resolved on NO engine after
// the migration (BashOutput, ExitPlanMode, KillShell, MultiEdit, NotebookEdit,
// SlashCommand, WebFetch, WebSearch) and were REMOVED: advertising them made
// Studio list tools nothing could invoke. Web access is MCP-only (exa /
// firecrawl, `mcp__`-prefixed and capability-gated), never a bare name.
//
// `pi` is each alias's real target — assertAliasesMatchRuntime() below fails
// the generator if this drifts from CLAUDE_TO_PI_TOOLS.
export const COMPAT_ALIAS_TOOLS = [
  { name: 'Read', piTarget: 'read', category: 'Files', readOnly: true, description: 'Read a file from the local filesystem (text, images, PDFs, notebooks).' },
  { name: 'Write', piTarget: 'write', category: 'Files', description: 'Write a file to the filesystem, overwriting if it exists.' },
  { name: 'Edit', piTarget: 'edit', category: 'Files', description: 'Apply an exact string replacement to a file.' },
  { name: 'Glob', piTarget: 'find', category: 'Files', readOnly: true, description: 'Find files matching a glob pattern, sorted by modification time.' },
  { name: 'Grep', piTarget: 'grep', category: 'Files', readOnly: true, description: 'Search file contents with a regular expression (ripgrep).' },
  { name: 'Bash', piTarget: 'bash', category: 'Execution', description: 'Execute a shell command in a persistent sandboxed session.' },
  { name: 'Agent', piTarget: 'spawn_subagent', category: 'Agent', description: 'Delegate a task to a subagent (alias: Task). Returns the subagent final result.' },
  { name: 'Task', piTarget: 'spawn_subagent', category: 'Agent', description: 'Alias for Agent. Delegate a task to a subagent and return the subagent final result.' },
  { name: 'AskUserQuestion', piTarget: 'ask_user_question', category: 'Interaction', description: 'Ask the user a structured multiple-choice question and wait for their answer.' },
  // Native on Pi under the SAME name — no alias entry, hence piTarget === name.
  { name: 'TodoWrite', piTarget: 'TodoWrite', category: 'Planning', description: 'Create and manage a structured task list for the current session.' },
]

/**
 * Fail the generator if COMPAT_ALIAS_TOOLS drifts from the live alias map.
 * Without this the catalog could keep advertising a name the runtime stopped
 * translating — exactly the class of lie Task 13 removed.
 *
 * @param {Record<string, string>} runtimeAliases - CLAUDE_TO_PI_TOOLS
 * @param {Set<string>} piToolNames - real Pi tool names
 */
export function assertAliasesMatchRuntime(runtimeAliases, piToolNames) {
  // A zero-tool harvest means the Pi probe itself failed. Treat that as fatal
  // rather than "nothing to check" — a permissive escape here would silently
  // disable every assertion below, which is how a guard rots.
  if (!piToolNames || piToolNames.size === 0) {
    throw new Error(
      'compat alias check: the Pi core harvest returned no tools — refusing to verify aliases against an empty runtime',
    )
  }
  const problems = []
  const catalogNames = new Set(COMPAT_ALIAS_TOOLS.map((entry) => entry.name))

  for (const entry of COMPAT_ALIAS_TOOLS) {
    const mapped = runtimeAliases[entry.name]
    if (mapped) {
      if (mapped !== entry.piTarget) {
        problems.push(`${entry.name}: catalog says -> ${entry.piTarget}, runtime says -> ${mapped}`)
      } else if (!piToolNames.has(mapped)) {
        // The alias still exists but its TARGET vanished from Pi (e.g. a
        // pi-coding-agent rename). Without this the builtin loop would keep
        // advertising the alias while nothing can invoke it.
        problems.push(`${entry.name}: alias target '${mapped}' no longer exists on the Pi tool surface`)
      }
    } else if (entry.piTarget !== entry.name) {
      problems.push(`${entry.name}: no runtime alias, but catalog claims -> ${entry.piTarget}`)
    } else if (!piToolNames.has(entry.name)) {
      problems.push(`${entry.name}: claimed native on Pi but absent from the Pi tool set`)
    }
  }

  // Reverse direction: an alias the RUNTIME honours but the catalog omits is
  // the inverse lie — authors cannot discover it and tool_validation.rs
  // rejects it even though it would resolve.
  for (const [name, target] of Object.entries(runtimeAliases)) {
    if (catalogNames.has(name)) continue
    if (!piToolNames.has(target)) continue
    problems.push(`${name}: runtime aliases it to '${target}' but the catalog does not advertise it`)
  }

  if (problems.length > 0) {
    throw new Error(
      'compat alias drift vs engine/resolve-agent-tools.mjs::CLAUDE_TO_PI_TOOLS:\n  ' +
        problems.join('\n  '),
    )
  }
}
