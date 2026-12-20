/**
 * Agent identity helpers for the Studio Agents tab.
 *
 * The Studio surfaces read the REAL runtime agent catalog (`useAgents` →
 * `list_agents`), which carries `visibility`, `model`, `provider`, `sourcePath`,
 * and `isArchived`. The desktop app is the source of truth; the browser/Storybook
 * preview (no Tauri backend) renders an empty list, which is acceptable.
 *
 * `StudioAgent` is the view-model the rows + workspace consume. `agentToStudio`
 * maps a DB `Agent` onto it: `source` (bundled vs vault) is derived from the
 * source path exactly as the Rust backend gates editability; `identityColor` is
 * a stable per-slug hash (the DB row carries no color); `tools` comes from the
 * build-time registry when known.
 */

import type { Agent } from "@/lib/ipc/agents";
import { isBuiltinSourcePath } from "@/lib/studio/agentEdit";

export type AgentVisibility = "chat" | "subagent" | "both";

/** The view-model the Studio Agents rows + workspace render. */
export interface StudioAgent {
  slug: string;
  name: string;
  description: string;
  /** Derived from sourcePath: 'bundled' (prompts/agents) vs 'user' (vault). */
  source: "bundled" | "user";
  /** Absolute folder path from the runtime DB (gates inline editability). */
  sourcePath: string;
  visibility: AgentVisibility;
  /** Resolved identity color (hex). */
  identityColor: string;
  /** Real model from the DB; null when the agent inherits the engine default. */
  model: string | null;
  /** Raw provider slug from the DB (e.g. 'claude_sdk', 'pi'). */
  provider: string;
  /** True when this agent lives in the vault (inline-editable). */
  editable: boolean;
  /** Tools from the build-time registry, when known. */
  tools?: string[];
  isArchived: boolean;
}

/**
 * The built-in chat personas (visibility 'both'). Mirrors the sidecar
 * CHAT_ALLOWLIST in src-tauri/sidecar/agents/visibility.mjs (source of truth:
 * agents-as-first-class-entities.md § "Agent visibility model"). Retained as a
 * fallback for derivations when a DB visibility is absent. Culled 2026-06-17
 * (Phase 5.3a) from 12 → 2 alongside the sidecar set.
 */
export const CHAT_ALLOWLIST: ReadonlySet<string> = new Set([
  "general",
  "generative-expression",
]);

/** Identity palette — mirrors the mockup's `--c-*` colors. Gold is excluded. */
const IDENTITY_PALETTE = [
  "#8B7EC8", // purple
  "#5BA3CF", // blue
  "#6EC8C0", // teal
  "#D4A574", // orange
  "#6ECF8E", // green
  "#CF6B6B", // red
  "#6EC8D4", // cyan
  "#C87EC0", // magenta
  "#D4C574", // yellow
] as const;

/** Stable per-slug identity color (deterministic hash → palette). */
export function deriveIdentityColor(slug: string): string {
  let hash = 0;
  for (let i = 0; i < slug.length; i++) {
    hash = (hash * 31 + slug.charCodeAt(i)) >>> 0;
  }
  return IDENTITY_PALETTE[hash % IDENTITY_PALETTE.length];
}

function normalizeVisibility(v: string | null | undefined, slug: string): AgentVisibility {
  if (v === "chat" || v === "subagent" || v === "both") return v;
  // Defensive fallback if the DB column is somehow absent.
  return CHAT_ALLOWLIST.has(slug) ? "both" : "subagent";
}

/** Human-readable provider label. */
export function displayProvider(provider: string): string {
  switch (provider) {
    case "claude_sdk":
      return "Claude SDK";
    case "pi":
      return "Pi";
    case "codex":
      return "Codex";
    default:
      return provider
        ? provider.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
        : "—";
  }
}

/** Map a runtime DB Agent onto the Studio view-model. */
export function agentToStudio(a: Agent, tools?: string[]): StudioAgent {
  const builtin = isBuiltinSourcePath(a.sourcePath);
  return {
    slug: a.slug,
    name: a.name,
    description: a.description,
    source: builtin ? "bundled" : "user",
    sourcePath: a.sourcePath,
    visibility: normalizeVisibility(a.visibility, a.slug),
    identityColor: deriveIdentityColor(a.slug),
    model: a.model,
    provider: a.provider,
    editable: !builtin,
    tools,
    isArchived: a.isArchived,
  };
}
