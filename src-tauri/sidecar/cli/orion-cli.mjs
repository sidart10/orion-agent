#!/usr/bin/env node
/**
 * Orion CLI — Lightweight command-line interface for Orion Agent.
 *
 * Runs inside the SDK Bash sandbox. Reads runtime config from a JSON file
 * (ORION_CLI_CONFIG env var) written by handler.mjs at query start.
 *
 * Usage: orion <group> <command> [args...] [--json]
 *
 * Groups:
 *   session   Session management (list, history, context)
 *   para      PARA entity & task management (list, create, update, complete, status)
 *   cron      Cron job management (list, create, update, delete)
 *   agent     Agent index management (sync, list)
 *   media     Media generation (image, video, music, enhance, effects, avatar)
 *   knowledge Knowledge base (search, store, list, get, delete, status, graph)
 *   spec, context, index, modules, classify, changes, edit, write,
 *   read-many, outline, deepwiki, graph — CCW tools (via proxy)
 *
 * Global flags:
 *   --json    Output as machine-readable JSON
 *   --help    Show help
 */

import { exitWithError } from "./errors.mjs";

const useProxyFallback = process.env.ORION_CLI_PROXY === "1";

// Command group imports (lazy — only loaded when needed)
const COMMAND_GROUPS = {
  session: () => import("./commands/session.mjs"),
  para: () => import("./commands/para.mjs"),
  cron: () => import("./commands/cron.mjs"),
  agent: () => import("./commands/agent.mjs"),
  media: () => import("./commands/media.mjs"),
  knowledge: () => import("./commands/knowledge.mjs"),
  // Wave 1 (WFS-mcp-server-catalog): `orion mcp audit` — read-only MCP
  // inventory/health report, all secret values redacted.
  mcp: () => import("./commands/mcp.mjs"),
  // Wave C — brand importer: `orion design import --from <url|file|dir|github>`
  // builds a live design-system folder in the vault. Deterministic (no model).
  design: () => import("./commands/design.mjs"),
  // IMPL-012: top-level `orion feed` — cross-project unified activity timeline.
  // Top-level (not under `orion session feed`) because the feed is its own
  // concept (cross-project + cross-source: tasks/sessions/cron), not bound to
  // a single session. Mirrors the mcp__orion__cross_project_feed MCP tool.
  feed: () => import("./commands/feed.mjs"),
  // Direct handlers for terminal usage. Roll back to ccw-proxy by setting
  // ORION_CLI_PROXY=1.
  ...(!useProxyFallback
    ? {
        cli: () => import("./commands/cli-direct.mjs"),
        docs: () => import("./commands/docs-direct.mjs"),
      }
    : {}),
  // Phase 4: Background delegation — returns immediately with delegationId
  delegate: () => import("./commands/delegate.mjs"),
};

// CCW proxy groups — delegate to `ccw` binary via subprocess (see ccw-proxy.mjs)
// Each group gets a dedicated factory-bound run function (no shared mutable state).
const CCW_PROXY_GROUPS = [
  // `cli` and `docs` stay direct unless ORION_CLI_PROXY=1 is set.
  ...(useProxyFallback ? ["cli", "docs"] : []),
  "spec",
  "context",
  "index",
  "modules",
  "classify",
  "changes",
  "edit",
  "write",
  "read-many",
  "outline",
  "deepwiki",
  "graph",
];
for (const group of CCW_PROXY_GROUPS) {
  COMMAND_GROUPS[group] = async () => {
    const { createRun } = await import("./commands/ccw-proxy.mjs");
    return { run: createRun(group) };
  };
}

const ALL_GROUPS = Object.keys(COMMAND_GROUPS).join(", ");

const HELP_TEXT = `Usage: orion <group> <command> [args...] [--json]

Groups:
  session   Session management
    list      List recent sessions [--limit N] [--type daily|project|inbox|adhoc]
    history   Show session messages <session-id> [--limit N] [--offset N]
    context   Show session summary <session-id>
    peek      Snapshot a live session <session-id>
    active    What's running right now [--limit N] [--freshness-minutes N]
    spawn     Delegate work to a new session
              --agent <id> --prompt '...' [--project <id>] [--display-name '...'] [--dry-run]

  para      PARA entity & task management
    list-entities  List entities [--type project|area|resource] [--status active]
    list-tasks     List tasks [--project-id X] [--status todo|doing|done|blocked] [--today]
    list-inbox     List inbox items [--limit N] [--processed]
    create-task    Create task --title "..." (--entity-path /path | --auto-project) [--priority X]
    update-task    Update task <taskId> [--title X] [--status X] [--priority X]
    complete-task  Complete task <taskId> [--completed-by X]
    delete-task    Delete task <taskId>
    add-note       Add note <taskId> --message "..."
    add-activity   Add activity <taskId> --action X [--detail '{...}']
    task-status    Get enriched task status <taskId>
    index          Vault Index Maintenance doctor/propose/repair [--path <bundle>]
    add-solution   Add solution proposal <taskId> --detail '{...}' [--by X]
    list-solutions List solutions for <taskId>
    bind-solution  Bind solution <taskId> --solution-id <solId>
    task-solution  Get bound solution for <taskId>
    discover       Scan codebase → create tasks --project <path> [--scope X] [--perspectives N]
    plan-task      Plan a task <taskId> [--tool gemini|codex|claude] [--review] [--force]
    plan-tasks     Plan all tasks --project <path> [--status todo] [--limit 10] [--tool gemini]
    queue          Build execution DAG --project <path> [--max-concurrency N]
    execute        Dispatch queued tasks --project <path> [--max-concurrency 2] [--tool X]
    auto           Full pipeline: discover → plan → queue → execute --project <path>

  cron      Cron job management
    list      List enabled jobs
    create    Create a new job --name "..." --kind every|at|cron --config '{...}' --message "..."
    update    Update a job <job-id> [--enabled true|false] [--name "..."]
    delete    Delete a job <job-id>

  agent     Agent index management (cache-warms the derived agents DB index)
    sync <slug>   Sync the agents DB row for a vault agent folder (<vault>/agents/<slug>/)
    list          List non-archived agents [--json]

  media     Media generation (image, video, music, enhance, effects, avatar)
    image generate   Generate images --prompt "..." [--model pro|fast] [--count N]
    image edit       Edit image --input file --instruction "..."
    image blend      Blend images --inputs file1 file2 --instruction "..."
    image describe   Describe image --input file [--question "..."]
    video generate   Generate video --prompt "..." [--model quality|fast]
    video animate    Image to video --image file --prompt "..."
    video extend     Extend video --input file --prompt "..."

  knowledge Knowledge base operations
    search <query>       Search knowledge [--limit N] [--source X] [--entity-id X]
    store <text>         Store a learning [--type X] [--tags X] [--entity-id X]
    list                 Browse stored knowledge [--type X] [--tags X] [--limit N] [--offset N]
    get <chunkId>        Retrieve a specific entry
    delete <chunkId>     Delete a specific entry
    status               Show knowledge base stats (counts, embedding coverage)
    doctor               Read-only index health report (orphans, stale embeddings, double-PDF)
    graph link <fromId> <toId> <edgeType> [--strength N]   Write a semantic edge (source='agent')
    graph query <entityId> [--depth 1|2]                   Read 1/2-hop edge neighbors

  mcp       MCP server inventory
    audit                Read-only inventory + health report for every MCP source
                         (redacted — safe to share) [--json] [--dev]
    probe <server...>    Probe installed MCP server health and tools/list metadata
                         [--json] [--dev] [--timeout-ms N]
    probe --all          Probe all installed remote servers; add --stdio to also
                         spawn local stdio command servers

  feed      Cross-project unified activity timeline (tasks, sessions, cron)
            [--project <id>] [--since <epoch-ms>] [--before <epoch-ms>]
            [--provenance user|agent|cron] [--limit N] [--scope current|global]
            Note: --scope current REQUIRES --project (CLI has no registry).

  spec      Project specs (constraints & conventions)
    load                 Load specs [--category X]
    init                 Initialize spec files for project
    index                Build/update spec index
    keywords             Extract spec keywords

  context   Codebase context tools
    pack <path>          Pack file context for LLM consumption
    smart <path>         Smart context selection (relevance-ranked)
    keywords             Extract codebase keywords

  index     CodexLens code index
    init                 Initialize code index for project
    sync                 Sync index with file changes
    search <query>       Semantic code search [--json]
    status               Show index status
    models               List available embedding models
    rebuild              Rebuild index from scratch

  modules   Workspace module analysis [--format list|grouped|json]
  classify  Classify files/directories [--input X] [--path X]
  changes   List recent changes [--format list|grouped|paths]
  outline   Code structure outline <file-path> [--language X]
  edit      Edit file content --path <file> --old-text "..." --new-text "..."
              [--mode update|line] [--operation insert|delete|replace] [--line N] [--text "..."]
  write     Write file content --path <file> --content "..."
  read-many Read multiple files <file1> <file2> ... [--paths '["f1","f2"]']
  docs      Documentation tools
    generate   Generate module docs --strategy <s> --source <path> --project <name>
    ddd        Generate DDD domain docs --strategy <s> [--entity <id>]
  deepwiki  Code documentation analysis
    symbols <paths>      Analyze symbol documentation
    stale                Find stale documentation
  graph     Dependency graph analysis
    nodes                List graph nodes
    edges                List graph edges
    files                File-level dependencies
    impact               Impact analysis

Flags:
  --json    Machine-readable JSON output
  --help    Show this help`;

/**
 * Parse argv into { group, command, positional, flags }.
 *
 * Multi-value flags (e.g., --inputs a.png b.png --refs x.png y.png) accumulate
 * into arrays. A flag with a single value stays a string. Boolean flags (no
 * following value) are set to true.
 */
function parseArgs(argv) {
  const args = argv.slice(2); // skip node + script path
  const flags = {};
  const positional = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json") {
      flags.json = true;
    } else if (arg === "--help" || arg === "-h") {
      flags.help = true;
    } else if (arg.startsWith("--")) {
      const key = arg.slice(2);
      // Collect all non-flag values after this flag
      const values = [];
      while (i + 1 < args.length && !args[i + 1].startsWith("-")) {
        values.push(args[i + 1]);
        i++;
      }
      if (values.length === 0) {
        flags[key] = true;
      } else if (values.length === 1) {
        flags[key] = values[0];
      } else {
        // Multi-value: accumulate into array
        flags[key] = values;
      }
    } else if (arg.startsWith("-") && arg.length === 2) {
      // Short flag: -p, -t, -m, etc.
      const key = arg.slice(1);
      const values = [];
      while (i + 1 < args.length && !args[i + 1].startsWith("-")) {
        values.push(args[i + 1]);
        i++;
      }
      if (values.length === 0) {
        flags[key] = true;
      } else if (values.length === 1) {
        flags[key] = values[0];
      } else {
        flags[key] = values;
      }
    } else {
      positional.push(arg);
    }
  }

  return {
    group: positional[0] || null,
    command: positional[1] || null,
    positional: positional.slice(2),
    flags,
  };
}

async function main() {
  const { group, command, positional, flags } = parseArgs(process.argv);
  const jsonMode = !!flags.json;

  if (!group) {
    if (jsonMode) {
      exitWithError(`No command group specified. Groups: ${ALL_GROUPS}`, true);
    }
    process.stdout.write(HELP_TEXT + "\n");
    process.exit(0);
  }

  // IMPL-012: top-level commands without subcommands (currently just `orion
  // feed`) accept positional args differently — `orion feed` has no
  // subcommand, so the first positional should not be treated as one. We
  // route via the same COMMAND_GROUPS lookup but normalize the call so the
  // handler sees command=null when the user types just `orion feed [flags]`.
  let effectiveCommand = command;
  let effectivePositional = positional;
  switch (group) {
    case "feed":
      // Top-level no-subcommand command: shift any "command" back into
      // positional so feed.mjs's run() sees the original argv layout.
      if (effectiveCommand && !effectiveCommand.startsWith("-")) {
        effectivePositional = [effectiveCommand, ...effectivePositional];
        effectiveCommand = null;
      }
      break;
    default:
      // Other groups keep <group> <command> [args...] semantics.
      break;
  }

  const loader = COMMAND_GROUPS[group];
  if (!loader) {
    exitWithError(
      `Unknown command group: ${group}. Groups: ${ALL_GROUPS}`,
      jsonMode,
    );
  }

  try {
    const mod = await loader();
    await mod.run(command, positional, flags, jsonMode);
  } catch (err) {
    exitWithError(err.message || String(err), jsonMode);
  }
}

main();
