"use client";

/**
 * studioActions — the bridge from Studio create/edit affordances to chat.
 *
 * Product model (locked by Sid 2026-06-08): creating and editing agents/skills
 * is SKILL-DRIVEN, not inline. Clicking "New agent" / "New skill" / "Edit with
 * Orion" opens a fresh chat session and AUTO-STARTS the relevant skill — the
 * button click is the user's explicit move (the AI-WITH-YOU seam); the skill
 * then runs its own accept/finalize seams from there.
 *
 * Mechanism: mirror the Automations "+ New" flow — create an adhoc session, set
 * a pending prompt, switch to the chat view. ChatColumn consumes the pending
 * prompt and sends it once the session is ready (see pendingPromptStore +
 * ChatColumn).
 *
 * ┌─────────────────────────────────────────────────────────────────────────┐
 * │ STUDIO_SKILLS maps each action to a slash-command skill. Both `/create-agent` │
 * │ and `/skill-creator` are real registered runtime skills (bundled at          │
 * │ prompts/skills/; the CCW `/skill-generator` was archived 2026-06-18).         │
 * │ Update ONLY this table — every Studio button routes through it.             │
 * └─────────────────────────────────────────────────────────────────────────┘
 */

import { createSession } from "@/lib/ipc/conversation";
import { useSessionStore } from "@/stores/sessionStore";
import { usePendingPromptStore } from "@/stores/pendingPromptStore";
import { useLayoutStore } from "@/stores/layoutStore";
import { useProjectStore } from "@/stores/projectStore";
import { RECENT_SESSIONS_LIMIT } from "@/hooks/useSessionLoader";
import { logger } from "@/lib/logger";
import {
  buildDesignTemplateUsePrompt,
  type StudioDesignTemplate,
} from "@/lib/studio/designTemplates";

/**
 * The single source of truth for Studio action → skill mapping. Each target is
 * a real registered runtime skill. Args are appended after the command so the
 * skill can target a specific agent/skill on edit flows.
 */
export const STUDIO_SKILLS = {
  newAgent: "/create-agent",
  newSkill: "/skill-creator",
  editAgent: (slug: string) => `/create-agent ${slug}`,
  duplicateAgent: (slug: string) => `/create-agent duplicate ${slug}`,
  editSkill: (name: string) => `/skill-creator ${name}`,
} as const;

/**
 * Open a fresh chat session and auto-start a skill with `message`.
 * `displayName` labels the session row in the sidebar.
 */
export async function startSkillInChat(
  message: string,
  displayName = "Studio",
): Promise<void> {
  try {
    const { sessionId, conversationId } = await createSession("adhoc");

    const newSession = {
      id: sessionId,
      displayName,
      type: "adhoc" as const,
      lastActive: new Date().toISOString(),
      messageCount: 0,
      conversationId,
      messages: [],
    };

    // Stage the auto-send AFTER the session exists, BEFORE switching views.
    usePendingPromptStore.getState().setPending({ message, source: "selection" });

    const store = useSessionStore.getState();
    store.setActiveSession(newSession);
    const { messages: _messages, ...metadataOnly } = newSession;
    store.setRecentSessions([
      metadataOnly,
      ...(store.recentSessions || [])
        .filter((s) => s.id !== sessionId)
        .slice(0, RECENT_SESSIONS_LIMIT - 1),
    ]);

    useProjectStore.getState().exitProjectView();
    useLayoutStore.getState().setViewMode("chat");
  } catch (err) {
    logger.error("[studio] Failed to start skill in chat:", err);
    const { toast } = await import("sonner");
    toast.error("Couldn't open a chat to start that — please try again.");
  }
}

export async function startDesignTemplateInChat(
  template: StudioDesignTemplate,
): Promise<void> {
  await startSkillInChat(buildDesignTemplateUsePrompt(template), template.name);
}
