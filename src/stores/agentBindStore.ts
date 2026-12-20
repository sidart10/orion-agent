/**
 * agentBindStore — last agent-bind resolution outcome per conversation.
 *
 * Stage D of PLAN-agent-picker-selection-fix-2026-06-10. Fed by the
 * `orion://agent/bind-result` listener in useStreamingSession (the
 * `agentBindResult` sidecar event, emitted by BOTH engines' VAL-A5 blocks).
 *
 * Two consumers:
 *   1. The listener itself — dedupe: a broken slug stays bound across sends
 *      and the Claude path re-emits per send; only toast when the
 *      (agentSlug, resolved) tuple actually changes.
 *   2. AgentPrefixPill — provenance in the pill tooltip ("Applied from
 *      vault" / "built-in"), the AI-WITH-YOU provenance seam without new
 *      chrome.
 *
 * Ephemeral, in-memory only — bind results are per-process feedback, not
 * state to persist.
 */

import { create } from "zustand";

export interface AgentBindResult {
  agentSlug: string;
  resolved: boolean;
  /** 'builtin' | 'vault' when resolved; null on failure. */
  sourceLayer: string | null;
  /** Failure diagnostics from the sidecar; null on success. */
  reason: string | null;
}

interface AgentBindState {
  byConversation: Record<string, AgentBindResult>;
  setBindResult: (conversationId: string, result: AgentBindResult) => void;
  clearConversation: (conversationId: string) => void;
}

export const useAgentBindStore = create<AgentBindState>((set) => ({
  byConversation: {},
  setBindResult: (conversationId, result) =>
    set((s) => ({
      byConversation: { ...s.byConversation, [conversationId]: result },
    })),
  clearConversation: (conversationId) =>
    set((s) => {
      if (!(conversationId in s.byConversation)) return s;
      const next = { ...s.byConversation };
      delete next[conversationId];
      return { byConversation: next };
    }),
}));
