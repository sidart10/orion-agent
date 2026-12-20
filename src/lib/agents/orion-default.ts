/**
 * Orion default-identity sentinel for the chat agent picker.
 *
 * "Orion" is NOT a catalog agent — it is the default identity used when no
 * agent is bound (no folder under prompts/agents/, no DB row). The picker
 * still needs a selectable "Orion (default)" row so users can see and return
 * to the default without hunting for a clear affordance.
 *
 * The sentinel slug is deliberately NOT a valid folder slug shape so it can
 * never collide with a real built-in or vault agent. It must NEVER be
 * persisted to chatSettingsStore.selectedAgentSlug or sent over IPC —
 * selecting the Orion row clears the binding (setSelectedAgentSlug(undefined)).
 * The guard lives in AgentPrefixPill.handleSelect.
 *
 * NOTE: this is intentionally separate from ORION_ASSIGNEE_ID ('orion') in
 * src/lib/para/assignee-menu.tsx — assignee ids are namespaced 'agent_<slug>'
 * so a bare 'orion' is safe there; chat persists bare slugs, where 'orion'
 * could collide with a future vault agent.
 */

import type { AgentMention } from "@/components/chat/MentionAutocomplete";

export const ORION_DEFAULT_SLUG = "__orion-default__";

export const ORION_DEFAULT_MENTION: AgentMention = {
  slug: ORION_DEFAULT_SLUG,
  name: "Orion",
  description: "Orion itself — default identity",
};
