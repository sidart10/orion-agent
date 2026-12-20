"use client";

/**
 * skillEdit — the bridge from the Studio Skill workspace to the skill CRUD IPC.
 * The skill analog of agentEdit.ts.
 *
 * A skill's structured config lives in YAML FRONTMATTER inside SKILL.md (NOT a
 * separate config.yaml like agents). So:
 *   - The RAW editor writes SKILL.md byte-for-byte via `writeUserSkillFile`
 *     (the parity-equivalent of the agent `configYaml` verbatim write — it never
 *     drops `allowed-tools`/`trigger`/unknown keys the way the older
 *     `updateUserSkill` description-only path does).
 *   - The structured meta strip (Description / Trigger / Tools) parses the
 *     frontmatter and, on save, MERGES the field back into the frontmatter
 *     (preserving the body + other keys) and writes the whole SKILL.md verbatim.
 *
 * Vault skills are editable; built-ins become editable via
 * `customizeBuiltinSkillInVault` (faithful copy into `<vault>/.orion/skills/`,
 * which then overrides the bundled built-in — vault-first in capability.rs).
 */

import { parse as parseYaml } from "yaml";
import {
  writeUserSkillFile,
  customizeBuiltinSkill,
} from "@/lib/ipc/skills";
import { readCapabilityContent } from "@/lib/ipc/capability";

// ---------------------------------------------------------------------------
// SKILL.md frontmatter ⇄ meta-strip parity
// ---------------------------------------------------------------------------

/** The structured subset the meta strip renders/edits, parsed from frontmatter. */
export interface ParsedSkillConfig {
  name: string | null;
  description: string;
  /** Activation phrase / regex (`trigger:` frontmatter key). */
  trigger: string | null;
  /** Tool names from `allowed-tools` (comma-string OR list) — falls back to `tools`. */
  tools: string[];
  version: string | null;
}

interface SplitSkill {
  /** Parsed frontmatter object (empty when SKILL.md has no frontmatter). */
  frontmatter: Record<string, unknown>;
  /** Body markdown after the closing `---`. */
  body: string;
  config: ParsedSkillConfig;
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

function toToolList(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((t): t is string => typeof t === "string");
  if (typeof v === "string")
    return v
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
  return [];
}

/**
 * Parse SKILL.md into its frontmatter object, body, and the structured meta.
 * Tolerant: returns sensible defaults on parse failure or missing frontmatter
 * so the UI never throws on a half-typed raw edit.
 */
export function parseSkillMd(md: string): SplitSkill {
  const match = md.match(FRONTMATTER_RE);
  if (!match) {
    return {
      frontmatter: {},
      body: md,
      config: { name: null, description: "", trigger: null, tools: [], version: null },
    };
  }
  const [, fmBlock, body] = match;
  let fm: Record<string, unknown> = {};
  try {
    fm = (parseYaml(fmBlock) ?? {}) as Record<string, unknown>;
  } catch {
    fm = {};
  }
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
  const tools = toToolList(fm["allowed-tools"] ?? fm.tools);
  return {
    frontmatter: fm,
    body,
    config: {
      name: str(fm.name),
      description: typeof fm.description === "string" ? fm.description : "",
      trigger: str(fm.trigger),
      tools,
      version: str(fm.version),
    },
  };
}

// ---------------------------------------------------------------------------
// Read / write
// ---------------------------------------------------------------------------

/**
 * Read a file inside a skill (folder-aware, vault-first). `rel` is relative to
 * the skill folder (e.g. 'SKILL.md' or 'scripts/run.py').
 */
export function readSkillFile(slug: string, rel: string): Promise<string> {
  return readCapabilityContent("skill", slug, `${slug}/${rel}`);
}

/** Persist a VERBATIM edit to one of a skill's files. Vault-only. */
export async function saveSkillFile(
  slug: string,
  rel: string,
  content: string,
): Promise<void> {
  await writeUserSkillFile(slug, rel, content);
}

/**
 * Customize a built-in skill IN PLACE: faithfully copy it into the vault as a
 * same-slug override, then it becomes editable. Idempotent.
 */
export async function customizeBuiltinSkillInVault(
  slug: string,
): Promise<{ slug: string }> {
  await customizeBuiltinSkill(slug);
  return { slug };
}

// ---------------------------------------------------------------------------
// File-tree editability
// ---------------------------------------------------------------------------

/** Text file extensions the inline editor is allowed to write (vault skills). */
const TEXT_EDIT_EXT = new Set([
  "md", "mdx", "txt", "yaml", "yml", "json", "toml",
  "ts", "tsx", "js", "jsx", "mjs", "cjs",
  "py", "rs", "sh", "bash", "css", "html", "xml", "csv",
]);

/** True for a skill file the inline editor can write (vault-only gating done by caller). */
export function isEditableSkillFile(name: string): boolean {
  if (name === "SKILL.md") return true;
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return TEXT_EDIT_EXT.has(ext);
}
