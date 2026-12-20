/**
 * Agent Display Utilities
 * Relocated from SubAgentPanel/utils.ts (Phase 5)
 *
 * Single source of truth for turning an agent slug into its human-readable
 * display name AND its identity color. Consumed by the composer agent pill,
 * the subagent live panel, and tool "Agent:" labels.
 *
 * DF2 (chat-v3-subagent-streaming): `resolveDisplayName(slug, runtime)` is the
 * ONE runtime/vault-aware resolver (lifted from AgentPrefixPill.tsx). The older
 * static `getAgentDisplayName(slug)` now delegates to it with no runtime list
 * (build-time registry + static labels only), so existing callers are unchanged.
 *
 * DF4 (chat-v3-subagent-streaming): `resolveAgentColor(slug)` returns the agent's
 * identity color as a CSS-var string (token-compliant, applied via inline style
 * since the color is dynamic). Built-in slug→color mapping is grounded in the
 * config.yaml `color:` fields (DESIGN.md §3.5); the follow-on stages the
 * config.yaml field + DB index column + studio swatch picker.
 */

import { AGENT_REGISTRY } from '@/lib/agents/generated-agent-registry'

// Build lookup from auto-generated registry (single source of truth).
// Supplemented with non-agent display names that won't appear in the registry.
const STATIC_DISPLAY_NAMES: Record<string, string> = {
  'general-purpose': 'General',
  Explore: 'Explorer',
  agent: 'Agent',
}

const registryDisplayNames: Record<string, string> = Object.fromEntries(
  AGENT_REGISTRY.map(a => [a.slug, a.name.charAt(0).toUpperCase() + a.name.slice(1)])
)

/**
 * Minimal structural shape of a runtime agent row (a subset of `Agent` from
 * `@/lib/ipc/agents`). Typed structurally so this leaf util stays decoupled
 * from the `useAgents` hook — an `Agent[]` is assignable to it.
 */
export interface RuntimeAgentLike {
  slug: string
  name: string
}

/** Capitalize the first character for display (built-in config.yaml names are
 *  lowercase slugs, e.g. 'librarian'); multi-word user names keep their casing
 *  after the first letter ('Code Developer' stays 'Code Developer'). */
function capitalizeFirst(s: string): string {
  return s.length ? s.charAt(0).toUpperCase() + s.slice(1) : s
}

/**
 * Resolve the human-readable display name for an agent slug. Priority:
 *   1. runtime DB row (user-edited names + vault agents — authoritative)
 *   2. build-time AGENT_REGISTRY (covers cold-mount before IPC resolves)
 *   3. static non-agent labels (general-purpose / Explore / agent)
 *   4. the slug itself
 * The resolved name is first-char-capitalized for consistent display polish
 * (the registry/static branches are already proper-cased, so this is a no-op
 * for them; it lifts lowercase runtime names like 'librarian' → 'Librarian').
 *
 * Pass the `useAgents()` catalog as `runtime` to get runtime/vault resolution;
 * omit it for static-only resolution (the `getAgentDisplayName` behavior).
 */
export function resolveDisplayName(
  slug: string,
  runtime: ReadonlyArray<RuntimeAgentLike> = [],
): string {
  const runtimeHit = runtime.find(a => a.slug === slug)
  if (runtimeHit?.name) return capitalizeFirst(runtimeHit.name)
  if (registryDisplayNames[slug]) return registryDisplayNames[slug]
  if (STATIC_DISPLAY_NAMES[slug]) return STATIC_DISPLAY_NAMES[slug]
  return capitalizeFirst(slug)
}

/**
 * Static (no-runtime) display-name resolver. Thin delegation to
 * `resolveDisplayName` — preserved for existing callers that don't hold the
 * runtime catalog (e.g. ToolItemV3 "Agent:" labels).
 */
export function getAgentDisplayName(agentType: string): string {
  return resolveDisplayName(agentType)
}

// --- DF4: agent identity colors ------------------------------------------

/**
 * Built-in slug → identity-color token name. Grounded in the real config.yaml
 * `color:` fields (DESIGN.md §3.5). `general` (= the
 * default Orion identity) is gold; everything else maps into the agent palette.
 * Unmapped slugs fall through to a deterministic per-slug hash (stable color,
 * no manual setup); an empty slug yields the generic purple identity.
 */
const AGENT_COLOR_MAP: Record<string, string> = {
  general: 'gold',
  architect: 'purple',
  'memory-bridge': 'purple',
  librarian: 'red',
  seeker: 'blue',
  'code-developer': 'blue',
  scribe: 'teal',
  sorter: 'orange',
  connector: 'green',
  'universal-executor': 'green',
  postman: 'yellow',
  'generative-expression': 'yellow',
  transcriber: 'cyan',
}

/**
 * Palette for the per-slug hash fallback. Excludes `gold` — gold is reserved
 * for the default Orion identity (`general` / no agent selected).
 */
const AGENT_COLOR_PALETTE = [
  'purple',
  'red',
  'teal',
  'orange',
  'green',
  'blue',
  'yellow',
  'cyan',
  'magenta',
] as const

/** Map a palette token name to its CSS-var string (gold lives on orion-gold). */
function agentColorToken(token: string): string {
  return token === 'gold'
    ? 'var(--color-orion-gold)'
    : `var(--color-orion-agent-${token})`
}

/**
 * Resolve an agent slug to its identity color, returned as a CSS-var string
 * suitable for an inline `style` (the color is dynamic, so it cannot be a
 * static Tailwind class). Resolution: built-in mapping → per-slug hash into the
 * palette → generic purple identity (empty/missing slug).
 *
 * @example resolveAgentColor('librarian')   // 'var(--color-orion-agent-red)'
 * @example resolveAgentColor('general')     // 'var(--color-orion-gold)'
 * @example resolveAgentColor('custom-xyz')  // stable hashed palette color
 * @example resolveAgentColor('')            // 'var(--color-orion-agent-identity)'
 */
export function resolveAgentColor(slug: string): string {
  const mapped = AGENT_COLOR_MAP[slug]
  if (mapped) return agentColorToken(mapped)
  if (!slug) return 'var(--color-orion-agent-identity)'
  // Deterministic per-slug hash → same agent always gets the same color.
  let hash = 0
  for (let i = 0; i < slug.length; i++) {
    hash = (hash * 31 + slug.charCodeAt(i)) >>> 0
  }
  const token = AGENT_COLOR_PALETTE[hash % AGENT_COLOR_PALETTE.length]
  return agentColorToken(token)
}
