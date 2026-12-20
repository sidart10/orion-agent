"use client";

/**
 * agentEdit — the bridge from the Studio Agent workspace to the agent CRUD IPC.
 *
 * The folder-per-agent backend (agents-as-first-class-entities.md) already
 * exposes a full write path: `updateAgent(slug, { agentsMd | soulMd | memoryMd })`
 * atomically replaces the markdown body files (vault-only; built-ins are
 * rejected by the Rust command), and the reconcile fires `agentsReloaded` so the
 * UI refreshes. This module wraps that path for inline editing plus a
 * "duplicate a built-in into the vault" flow so built-ins become editable.
 *
 * config.yaml is intentionally NOT writable here: the structured `content`
 * patch only carries the documented AgentContentPatch fields, so a free-form
 * YAML edit would silently drop any other key on merge. config.yaml stays
 * read-only until a structured editor lands (a later chunk).
 */

import { parse as parseYaml } from "yaml";
import {
  createAgent,
  updateAgent,
  type AgentContentPatch,
  type CreateAgentInput,
} from "@/lib/ipc/agents";
import { readCapabilityContent, listCapabilityTree } from "@/lib/ipc/capability";
import { logger } from "@/lib/logger";

// ---------------------------------------------------------------------------
// config.yaml ⇄ meta-strip parity
// ---------------------------------------------------------------------------

export type AgentVisibilityValue = "chat" | "subagent" | "both";

/** The structured subset the meta strip renders/edits, parsed from config.yaml. */
export interface ParsedAgentConfig {
  /** Specific model, or null when the agent inherits the engine default. */
  model: string | null;
  visibility: AgentVisibilityValue;
  /** Tool names (config.yaml `tools` may be a comma-string OR a YAML list). */
  tools: string[];
}

/**
 * Parse config.yaml text into the structured fields the meta strip shows.
 * Tolerant: returns sensible defaults on parse failure or missing keys so the
 * UI never throws on a half-typed raw edit.
 */
export function parseAgentConfig(yamlText: string): ParsedAgentConfig {
  try {
    const c = (parseYaml(yamlText) ?? {}) as Record<string, unknown>;
    const tools = Array.isArray(c.tools)
      ? c.tools.filter((t): t is string => typeof t === "string")
      : typeof c.tools === "string"
        ? c.tools.split(",").map((t) => t.trim()).filter(Boolean)
        : [];
    const v = c.visibility;
    const visibility: AgentVisibilityValue =
      v === "chat" || v === "subagent" || v === "both" ? v : "both";
    return {
      model: typeof c.model === "string" && c.model.trim() ? c.model : null,
      visibility,
      tools,
    };
  } catch {
    return { model: null, visibility: "both", tools: [] };
  }
}

/** Read an agent's config.yaml (folder-aware, vault-first). */
export function readAgentConfig(slug: string): Promise<string> {
  return readAgentFile(slug, "config.yaml");
}

/**
 * Persist a structured config change (model/visibility/tools/…) into config.yaml
 * via the merge path (preserves untouched keys server-side). Vault-only.
 */
export async function saveAgentConfigField(
  slug: string,
  patch: AgentContentPatch,
): Promise<void> {
  await updateAgent(slug, { content: patch });
}

/** Persist a VERBATIM config.yaml edit (raw editor). Vault-only. */
export async function saveAgentConfigYaml(
  slug: string,
  yamlText: string,
): Promise<void> {
  await updateAgent(slug, { configYaml: yamlText });
}

/** The three agent markdown bodies the frontend can edit inline. */
export const BODY_FIELD_BY_FILE = {
  "AGENTS.md": "agentsMd",
  "SOUL.md": "soulMd",
  "MEMORY.md": "memoryMd",
} as const;

type BodyField = (typeof BODY_FIELD_BY_FILE)[keyof typeof BODY_FIELD_BY_FILE];

/** Map a file name to its updateAgent body field, or null if not editable. */
export function bodyFieldForFile(name: string): BodyField | null {
  return (
    (BODY_FIELD_BY_FILE as Record<string, BodyField | undefined>)[name] ?? null
  );
}

/** True for any agent file the inline editor is allowed to write. */
export function isEditableAgentFile(name: string): boolean {
  return bodyFieldForFile(name) !== null;
}

/**
 * Mirror of Rust `is_builtin_source_path` (commands/agents.rs) so the UI gates
 * editability identically to what the backend will accept.
 */
export function isBuiltinSourcePath(sourcePath: string): boolean {
  const n = (sourcePath ?? "").replace(/\\/g, "/");
  return n.includes("/prompts/agents/") || n.startsWith("prompts/agents/");
}

/** Read an agent file via the folder-aware capability IPC path. */
export function readAgentFile(slug: string, file: string): Promise<string> {
  return readCapabilityContent("agent", slug, `${slug}/${file}`);
}

/**
 * Persist an edit to one of an agent's markdown bodies. Vault-only — callers
 * gate built-ins (the Rust command also rejects them with a clear error).
 */
export async function saveAgentBody(
  slug: string,
  file: string,
  content: string,
): Promise<void> {
  const field = bodyFieldForFile(file);
  if (!field) throw new Error(`"${file}" is not an editable agent body`);
  await updateAgent(slug, { [field]: content });
}

/** snake_case config.yaml → camelCase AgentContentPatch (known fields only). */
function configToPatch(raw: unknown): AgentContentPatch {
  const c = (raw ?? {}) as Record<string, unknown>;
  const patch: AgentContentPatch = {};
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const strArr = (v: unknown) =>
    Array.isArray(v)
      ? v.filter((x): x is string => typeof x === "string")
      : undefined;

  const avatar = str(c.avatar_emoji);
  const provider = str(c.provider);
  const model = str(c.model);
  const tools = strArr(c.tools);
  const color = str(c.color);
  const thinking = str(c.thinking);
  const fallback = strArr(c.fallback_models);
  const output = str(c.output);
  const reads = strArr(c.default_reads);
  const vis = str(c.visibility);

  if (avatar) patch.avatarEmoji = avatar;
  if (provider) patch.provider = provider;
  if (model) patch.model = model;
  if (tools) patch.tools = tools;
  if (color) patch.color = color;
  if (thinking) patch.thinking = thinking;
  if (fallback) patch.fallbackModels = fallback;
  if (output) patch.output = output;
  if (reads) patch.defaultReads = reads;
  if (vis === "chat" || vis === "subagent" || vis === "both") patch.visibility = vis;
  if (typeof c.default_progress === "boolean")
    patch.defaultProgress = c.default_progress;
  if (typeof c.max_subagent_depth === "number")
    patch.maxSubagentDepth = c.max_subagent_depth;
  return patch;
}

export interface DuplicateResult {
  slug: string;
  name: string;
}

/**
 * Duplicate an agent into the vault as an editable copy. Reads AGENTS.md +
 * config.yaml (+ SOUL/MEMORY when present), then creates `<slug>-copy`
 * (deduped) under `<vault>/agents/`. Returns the new slug + display name.
 *
 * Built-in config fields beyond the documented AgentContentPatch (e.g.
 * `visibility`) reset to vault defaults on the copy — the copy is a fresh,
 * editable agent, not a byte-identical clone.
 */
export async function duplicateAgentToVault(
  slug: string,
  displayName: string,
): Promise<DuplicateResult> {
  const [agentsMd, tree] = await Promise.all([
    readAgentFile(slug, "AGENTS.md").catch(() => ""),
    listCapabilityTree("agent", slug).catch(() => [] as never[]),
  ]);
  if (!agentsMd.trim()) {
    throw new Error("Could not read this agent's AGENTS.md to duplicate it.");
  }

  const names = new Set(
    (Array.isArray(tree) ? tree : [])
      .filter((e) => !e.isDirectory)
      .map((e) => e.name),
  );

  let configPatch: AgentContentPatch = {};
  if (names.has("config.yaml")) {
    try {
      configPatch = configToPatch(parseYaml(await readAgentFile(slug, "config.yaml")));
    } catch (err) {
      logger.warn("[studio] config.yaml parse failed on duplicate; using defaults", err);
    }
  }
  const soulMd = names.has("SOUL.md")
    ? await readAgentFile(slug, "SOUL.md").catch(() => undefined)
    : undefined;
  const memoryMd = names.has("MEMORY.md")
    ? await readAgentFile(slug, "MEMORY.md").catch(() => undefined)
    : undefined;

  const name = `${displayName || slug} (copy)`;
  const description = "Copied agent — edit me.";

  let lastErr: unknown;
  for (let i = 0; i < 6; i++) {
    const candidate = i === 0 ? `${slug}-copy` : `${slug}-copy-${i + 1}`;
    const input: CreateAgentInput = {
      slug: candidate,
      name,
      description,
      agentsMd,
      soulMd: soulMd && soulMd.trim() ? soulMd : undefined,
      memoryMd: memoryMd && memoryMd.trim() ? memoryMd : undefined,
      config: configPatch,
      vaultLocal: true,
    };
    try {
      await createAgent(input);
      return { slug: candidate, name };
    } catch (err) {
      lastErr = err;
      if (!String(err).includes("already exists")) throw err;
    }
  }
  throw lastErr ?? new Error("Could not allocate a copy slug for this agent.");
}

/**
 * Customize a built-in agent IN PLACE: create a SAME-SLUG vault override
 * (`<vault>/agents/<slug>/`) that faithfully replicates the built-in (name,
 * description, config, AGENTS.md, SOUL/MEMORY), then it becomes editable. The
 * vault entry overrides the bundled built-in (D4) — the agent keeps its slug
 * and name, the user just edits "it". Idempotent: if the override already
 * exists, resolves without error (it's already editable).
 */
export async function customizeBuiltinInVault(
  slug: string,
  displayName: string,
): Promise<DuplicateResult> {
  const [agentsMd, tree] = await Promise.all([
    readAgentFile(slug, "AGENTS.md").catch(() => ""),
    listCapabilityTree("agent", slug).catch(() => [] as never[]),
  ]);
  if (!agentsMd.trim()) {
    throw new Error("Could not read this agent's AGENTS.md to customize it.");
  }
  const names = new Set(
    (Array.isArray(tree) ? tree : [])
      .filter((e) => !e.isDirectory)
      .map((e) => e.name),
  );

  let configPatch: AgentContentPatch = {};
  let name = displayName || slug;
  let description = "Customized agent.";
  if (names.has("config.yaml")) {
    try {
      const raw = await readAgentFile(slug, "config.yaml");
      const c = (parseYaml(raw) ?? {}) as Record<string, unknown>;
      if (typeof c.name === "string" && c.name.trim()) name = c.name;
      if (typeof c.description === "string" && c.description.trim())
        description = c.description;
      configPatch = configToPatch(c);
    } catch (err) {
      logger.warn("[studio] config.yaml parse failed on customize; using defaults", err);
    }
  }
  const soulMd = names.has("SOUL.md")
    ? await readAgentFile(slug, "SOUL.md").catch(() => undefined)
    : undefined;
  const memoryMd = names.has("MEMORY.md")
    ? await readAgentFile(slug, "MEMORY.md").catch(() => undefined)
    : undefined;

  try {
    await createAgent({
      slug, // SAME slug — overrides the built-in
      name,
      description,
      agentsMd,
      soulMd: soulMd && soulMd.trim() ? soulMd : undefined,
      memoryMd: memoryMd && memoryMd.trim() ? memoryMd : undefined,
      config: configPatch,
      vaultLocal: true,
    });
  } catch (err) {
    // Already overridden in the vault → it's editable; nothing to do.
    if (!String(err).includes("already exists")) throw err;
  }
  return { slug, name };
}
