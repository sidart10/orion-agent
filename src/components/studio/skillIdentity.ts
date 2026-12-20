/**
 * Skill identity helpers for the Studio Skills tab — the skill analog of
 * agentIdentity.ts.
 *
 * Skills have NO derived DB table (unlike agents). The catalog is the static
 * built-in registry (`COMMAND_REGISTRY`, source 'skill') merged with the vault's
 * user skills (`listUserSkills` → `{vault}/.orion/skills/`). `resourceConfigStore`
 * already performs that merge into `ManagedSkill[]`, so the Skills tab reads from
 * there and maps onto `StudioSkill` here.
 *
 * `editable` is derived from `source` exactly as the Rust backend gates writes:
 * vault ('user') skills are inline-editable; built-ins ('bundled') are read-only
 * until customized into the vault. `identityColor` reuses the per-slug hash from
 * agentIdentity so dots stay consistent across Studio surfaces.
 */

import type { ManagedSkill } from "@/stores/resourceConfigStore";
import { deriveIdentityColor } from "./agentIdentity";

/** The view-model the Studio Skills rows + workspace render. */
export interface StudioSkill {
  /** Skill directory slug (e.g. 'deep-research'). Also its `/command` name. */
  slug: string;
  /** Display name — the slug (skills are referenced by slug / `/command`). */
  name: string;
  description: string;
  /** 'bundled' (prompts/skills) vs 'user' (vault). */
  source: "bundled" | "user";
  /** True when this skill lives in the vault (inline-editable). */
  editable: boolean;
  /** Whether the skill is currently invocable. */
  enabled: boolean;
  /** Resolved identity color (hex). */
  identityColor: string;
  /** Frontmatter version when known (built-ins carry it in the registry). */
  version?: string;
}

/** Map a `ManagedSkill` (resourceConfigStore) onto the Studio view-model. */
export function skillToStudio(s: ManagedSkill): StudioSkill {
  const user = s.source === "user";
  return {
    slug: s.name,
    name: s.name,
    description: s.description,
    source: s.source,
    editable: user,
    enabled: s.enabled,
    identityColor: deriveIdentityColor(s.name),
    version: s.version,
  };
}
