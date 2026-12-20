/**
 * Agents IPC (WFS-multica-backend-port, IMPL-002 → IMPL-006)
 *
 * Typed wrappers for the agent Tauri commands. Shapes match Rust's
 * serde(rename_all = "camelCase") struct `Agent` in
 * src-tauri/src/commands/agents.rs.
 *
 * IMPL-002 surface (read-only): listAgents, getAgent.
 * IMPL-006 surface (vault CRUD): createAgent, updateAgent, archiveAgent,
 * deleteAgent. Built-in agents under prompts/agents/ stay read-only —
 * to override one, create a vault entry with the same slug.
 *
 * Folder is truth, DB is derived (D7). After every mutation the Rust
 * command broadcasts `agents_reload` to the sidecar and an
 * `agentsReloaded` event flows back to the frontend so UIs can refresh
 * without polling.
 */

import { invoke } from "@tauri-apps/api/core";
import { logger } from "@/lib/logger";

// =============================================================================
// Types
// =============================================================================

/**
 * One row from the `agents` table (migration 0045).
 *
 * Field names are camelCase; they match the Rust struct exactly. `model`,
 * `customEnv`, `customArgs`, and `mcpConfig` are nullable on the wire.
 * `customEnv` / `customArgs` / `mcpConfig` hold opaque JSON strings — parse
 * at the use site if you need structured values.
 */
export interface Agent {
  id: string;
  name: string;
  slug: string;
  description: string;
  avatarEmoji: string | null;
  sourcePath: string;
  /** 'claude_sdk' (default) | 'pi' | 'codex' | etc. */
  provider: string;
  model: string | null;
  customEnv: string | null;
  customArgs: string | null;
  mcpConfig: string | null;
  maxConcurrentRuns: number;
  isArchived: boolean;
  /** Where this agent surfaces: top-level chat, subagent dispatch, or both. DB default 'both'. */
  visibility: "chat" | "subagent" | "both";
  createdAt: string;
  updatedAt: string;
}

// =============================================================================
// IPC Functions
// =============================================================================

/**
 * List every non-archived agent, ordered by name.
 *
 * Returns an empty array if the `agents` table does not exist yet — safe
 * to call before the first vault is initialized.
 */
export async function listAgents(): Promise<Agent[]> {
  try {
    const agents = await invoke<Agent[]>("list_agents");
    return agents;
  } catch (error) {
    logger.error("[agents] Failed to list agents:", error);
    throw new Error(`Failed to list agents: ${error}`);
  }
}

/**
 * Fetch a single agent by slug. Returns `null` if no matching row.
 */
export async function getAgent(slug: string): Promise<Agent | null> {
  try {
    const agent = await invoke<Agent | null>("get_agent", { slug });
    return agent;
  } catch (error) {
    logger.error("[agents] Failed to get agent:", slug, error);
    throw new Error(`Failed to get agent: ${error}`);
  }
}

// =============================================================================
// CRUD types (IMPL-006)
// =============================================================================

/**
 * Subset of `config.yaml` fields the frontend can write.
 *
 * Field names match the Rust `AgentContentPatch` struct exactly (the
 * snake_case YAML keys like `avatar_emoji` / `fallback_models` are
 * exposed here as camelCase via serde rename).
 */
export interface AgentContentPatch {
  name?: string;
  description?: string;
  avatarEmoji?: string;
  provider?: string;
  model?: string;
  tools?: string[];
  color?: string;
  thinking?: string;
  fallbackModels?: string[];
  output?: string;
  defaultReads?: string[];
  defaultProgress?: boolean;
  maxSubagentDepth?: number;
  /** Where the agent surfaces: chat-picker, subagent-dispatch, or both. */
  visibility?: "chat" | "subagent" | "both";
}

/**
 * Subset of DB-only columns the frontend can mutate without round-tripping
 * through `config.yaml`. These columns are NOT touched by the reconcile.
 */
export interface AgentRuntimePatch {
  isArchived?: boolean;
  /** Opaque JSON string — caller serializes structured values themselves. */
  customEnv?: string;
  /** Opaque JSON string. */
  customArgs?: string;
  /** Opaque JSON string. */
  mcpConfig?: string;
  maxConcurrentRuns?: number;
}

/**
 * Aggregate update payload — populate the slices you want to mutate.
 *
 * `agentsMd` / `soulMd` / `memoryMd` are full-replacement bodies. For
 * SOUL.md and MEMORY.md, an empty string DELETES the optional file; for
 * AGENTS.md an empty string is rejected (the file is required).
 */
export interface AgentUpdatePatch {
  content?: AgentContentPatch;
  runtime?: AgentRuntimePatch;
  agentsMd?: string;
  soulMd?: string;
  memoryMd?: string;
  /**
   * VERBATIM replacement of config.yaml (raw editor). Validated server-side to
   * parse as a YAML mapping with non-empty name + description. Vault-only.
   * Takes precedence over `content` when both are set.
   */
  configYaml?: string;
}

/**
 * Payload for `createAgent`. `vaultLocal` MUST be `true` in v1 — built-in
 * authoring is reserved for a future release.
 */
export interface CreateAgentInput {
  slug: string;
  name: string;
  description: string;
  agentsMd: string;
  soulMd?: string;
  memoryMd?: string;
  config?: AgentContentPatch;
  runtime?: AgentRuntimePatch;
  vaultLocal: true;
}

// =============================================================================
// CRUD wrappers (IMPL-006)
// =============================================================================

/**
 * Create a new vault-local agent. Writes AGENTS.md + config.yaml (and
 * optionally SOUL.md / MEMORY.md) into `<vault>/agents/<slug>/` with
 * atomic tempfile+rename.
 *
 * The DB row is populated by the next reconcile (triggered automatically
 * via the `agents_reload` IPC broadcast). The returned `Agent` is
 * whatever the DB has at call return — listen for the `agentsReloaded`
 * event to get the freshly-reconciled row.
 *
 * @throws if the slug already exists, the slug is invalid, or
 *         `vaultLocal` is `false`.
 */
export async function createAgent(input: CreateAgentInput): Promise<Agent | null> {
  try {
    const agent = await invoke<Agent | null>("create_agent", { input });
    return agent;
  } catch (error) {
    logger.error("[agents] Failed to create agent:", input.slug, error);
    throw new Error(`Failed to create agent: ${error}`);
  }
}

/**
 * Update an existing agent.
 *
 * Routing:
 *   - `patch.content` → merged into `config.yaml` atomically (vault-only).
 *   - `patch.runtime` → applied directly to the DB row (built-in OR vault).
 *   - `patch.agentsMd` / `soulMd` / `memoryMd` → atomic write to disk
 *     (vault-only). Empty SOUL/MEMORY deletes the file.
 *
 * Built-in agents (`sourcePath` under `prompts/agents/`) reject any
 * disk-touching change with a clear error message. Their runtime fields
 * (archive, custom_env, mcp_config, …) remain mutable.
 */
export async function updateAgent(
  slug: string,
  patch: AgentUpdatePatch,
): Promise<Agent | null> {
  try {
    const agent = await invoke<Agent | null>("update_agent", { slug, patch });
    return agent;
  } catch (error) {
    logger.error("[agents] Failed to update agent:", slug, error);
    throw new Error(`Failed to update agent: ${error}`);
  }
}

/**
 * Toggle an agent's archive flag. Convenience wrapper around the
 * runtime-patch path of `updateAgent`. Allowed for both built-in and
 * vault agents — archive only hides the agent from active pickers.
 */
export async function archiveAgent(
  slug: string,
  archived: boolean,
): Promise<Agent | null> {
  try {
    const agent = await invoke<Agent | null>("archive_agent", { slug, archived });
    return agent;
  } catch (error) {
    logger.error("[agents] Failed to archive agent:", slug, error);
    throw new Error(`Failed to archive agent: ${error}`);
  }
}

/**
 * Delete a vault-local agent — both the DB row and the
 * `<vault>/agents/<slug>/` folder. Built-in agents are protected with a
 * clear error.
 *
 * The Rust side runs the DB DELETE inside a transaction, then
 * `fs::remove_dir_all`. If the FS removal fails the DB rolls back so
 * folder + row stay consistent.
 */
export async function deleteAgent(slug: string): Promise<void> {
  try {
    await invoke<void>("delete_agent", { slug });
  } catch (error) {
    logger.error("[agents] Failed to delete agent:", slug, error);
    throw new Error(`Failed to delete agent: ${error}`);
  }
}
