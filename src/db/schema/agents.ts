/**
 * Agents table — first-class entities for the Multica backend port (IMPL-000).
 *
 * Source of truth = the agent folders on disk (built-in
 * `prompts/agents/<slug>/`, plugin-contributed, and `<vault>/agents/<slug>/`).
 * This DB row is a derived index for UI name/avatar lookup and a FK target for
 * `para_task_runs`.
 *
 * `initLoader()` in `src-tauri/sidecar/agents/initLoader.mjs` reconciles the
 * table against those folders; `scripts/backfill-agents.mjs` is the CLI
 * equivalent.
 *
 * See `docs/architecture/agents-as-first-class-entities.md` (D7).
 */

import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

export const agents = sqliteTable(
  "agents",
  {
    /** Primary key, format: `agent_<slug>`. */
    id: text("id").primaryKey(),

    /** Display name ("Planner", "Scout", ...). */
    name: text("name").notNull(),

    /** Filesystem slug: the agent folder name. Unique. */
    slug: text("slug").notNull().unique(),

    /** Long-form description from the agent's `config.yaml`. */
    description: text("description").notNull().default(""),

    /** Emoji avatar (no URLs — single device). */
    avatarEmoji: text("avatar_emoji"),

    /** Path of the agent folder (not of its `AGENTS.md`). */
    sourcePath: text("source_path").notNull(),

    /** Runtime provider: `claude_sdk` | `pi` | `codex` | `gemini`. */
    provider: text("provider")
      .notNull()
      .default("claude_sdk")
      .$type<"claude_sdk" | "pi" | "codex" | "gemini">(),

    /** Model id; falls through to engine default when null. */
    model: text("model"),

    /** JSON object of custom env vars to forward to subprocess. Nullable. */
    customEnv: text("custom_env"),

    /** JSON array of CLI args. Nullable. */
    customArgs: text("custom_args"),

    /** JSON object of MCP server config (written to temp file per run). */
    mcpConfig: text("mcp_config"),

    /** Parallelism cap per-agent. */
    maxConcurrentRuns: integer("max_concurrent_runs").notNull().default(1),

    /** Archive flag (integer boolean: 0 = active, 1 = archived). */
    isArchived: integer("is_archived").notNull().default(0),

    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [
    index("idx_agents_slug").on(table.slug),
    index("idx_agents_provider").on(table.provider),
    index("idx_agents_archived").on(table.isArchived),
  ],
);

export type Agent = typeof agents.$inferSelect;
export type NewAgent = typeof agents.$inferInsert;
