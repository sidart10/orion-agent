/**
 * Autopilots IPC (WFS-multica-backend-port, IMPL-004).
 *
 * TypeScript wrappers for the Rust `commands::autopilots::*` handlers.
 *
 * AI-WITH-YOU gate: `acceptance_mode='auto'` requires `explicit_user_opt_in=
 * true`; the Rust layer rejects the combination otherwise. Keep this gate
 * visible at every call site — don't silently pass `true` in UI code.
 */

import { invoke } from "@tauri-apps/api/core";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { listen } from "@tauri-apps/api/event";

// =============================================================================
// Types
// =============================================================================

export type AutopilotStatus = "active" | "paused" | "archived";
export type AutopilotAcceptanceMode = "suggest" | "auto";
export type AutopilotConcurrencyPolicy = "skip" | "queue" | "replace";

export interface Autopilot {
  id: string;
  name: string;
  description: string | null;
  agentId: string;
  projectId: string | null;
  taskTitleTemplate: string;
  priority: number;
  status: AutopilotStatus;
  acceptanceMode: AutopilotAcceptanceMode;
  concurrencyPolicy: AutopilotConcurrencyPolicy;
  createdAt: string;
  updatedAt: string;
}

export type AutopilotTriggerKind = "schedule" | "webhook" | "mention" | "api";

export interface AutopilotTrigger {
  id: string;
  autopilotId: string;
  kind: AutopilotTriggerKind;
  enabled: boolean;
  cronExpression: string | null;
  timezone: string | null;
  nextRunAt: string | null;
  webhookToken: string | null;
  label: string | null;
  lastFiredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type AutopilotRunSource =
  | "schedule"
  | "manual"
  | "webhook"
  | "api"
  | "mention";

export type AutopilotRunStatus =
  | "proposed"
  | "accepted"
  | "dismissed"
  | "auto_enqueued"
  | "running"
  | "completed"
  | "failed"
  | "skipped";

export interface AutopilotRun {
  id: string;
  autopilotId: string;
  triggerId: string | null;
  source: AutopilotRunSource;
  status: AutopilotRunStatus;
  proposedTitle: string;
  proposedNotes: string | null;
  taskId: string | null;
  taskRunId: string | null;
  triggeredAt: string;
  decidedAt: string | null;
  completedAt: string | null;
  error: string | null;
}

export interface CreateAutopilotRequest {
  name: string;
  description?: string;
  agentId: string;
  projectId?: string;
  taskTitleTemplate: string;
  priority?: number;
  acceptanceMode?: AutopilotAcceptanceMode;
  concurrencyPolicy?: AutopilotConcurrencyPolicy;
  /** AI-WITH-YOU gate: must be `true` when `acceptanceMode='auto'`. */
  explicitUserOptIn?: boolean;
}

export interface UpdateAutopilotRequest {
  name?: string;
  description?: string;
  agentId?: string;
  projectId?: string;
  taskTitleTemplate?: string;
  priority?: number;
  status?: AutopilotStatus;
  acceptanceMode?: AutopilotAcceptanceMode;
  concurrencyPolicy?: AutopilotConcurrencyPolicy;
  /** AI-WITH-YOU gate: must be `true` when flipping to `acceptanceMode='auto'`. */
  explicitUserOptIn?: boolean;
}

// =============================================================================
// Read commands
// =============================================================================

export function listAutopilots(opts?: {
  projectId?: string;
  includeArchived?: boolean;
}): Promise<Autopilot[]> {
  return invoke<Autopilot[]>("list_autopilots", {
    projectId: opts?.projectId ?? null,
    includeArchived: opts?.includeArchived ?? false,
  });
}

export function getAutopilot(id: string): Promise<Autopilot | null> {
  return invoke<Autopilot | null>("get_autopilot", { id });
}

export function listAutopilotTriggers(
  autopilotId: string,
): Promise<AutopilotTrigger[]> {
  return invoke<AutopilotTrigger[]>("list_autopilot_triggers", {
    autopilotId,
  });
}

export function listAutopilotProposals(): Promise<AutopilotRun[]> {
  return invoke<AutopilotRun[]>("list_autopilot_proposals");
}

// =============================================================================
// Write commands
// =============================================================================

export function createAutopilot(
  req: CreateAutopilotRequest,
): Promise<Autopilot> {
  return invoke<Autopilot>("create_autopilot", { req });
}

export function updateAutopilot(
  id: string,
  req: UpdateAutopilotRequest,
): Promise<Autopilot> {
  return invoke<Autopilot>("update_autopilot", { id, req });
}

export function pauseAutopilot(id: string): Promise<void> {
  return invoke<void>("pause_autopilot", { id });
}

export function archiveAutopilot(id: string): Promise<void> {
  return invoke<void>("archive_autopilot", { id });
}

// =============================================================================
// Fire / Accept / Dismiss (correlated singleton-sidecar commands)
// =============================================================================

export function fireAutopilotNow(autopilotId: string): Promise<void> {
  return invoke<void>("fire_autopilot_now", { autopilotId });
}

export function acceptAutopilotProposal(autopilotRunId: string): Promise<void> {
  return invoke<void>("accept_autopilot_proposal", { autopilotRunId });
}

export function dismissAutopilotProposal(
  autopilotRunId: string,
  reason?: string,
): Promise<void> {
  return invoke<void>("dismiss_autopilot_proposal", {
    autopilotRunId,
    reason: reason ?? null,
  });
}

// =============================================================================
// Event subscriptions (Phase 5 TODO — events wired through routing.rs later)
// =============================================================================

export interface AutopilotRunProposedPayload {
  autopilotRunId: string;
  autopilotId: string;
  title: string;
  source: AutopilotRunSource;
  triggerId: string | null;
}

export interface AutopilotRunAcceptedPayload {
  autopilotRunId: string;
  autopilotId: string;
  taskId: string;
  taskRunId: string;
}

export interface AutopilotRunDismissedPayload {
  autopilotRunId: string;
  autopilotId: string;
  reason: string | null;
}

/**
 * Subscribe to autopilot lifecycle events. Events will flow once the
 * routing.rs / events.rs wiring lands in a follow-up; this wrapper is
 * defined now so UI code can target the final API shape.
 */
export async function subscribeAutopilotEvents(handlers: {
  onProposed?: (p: AutopilotRunProposedPayload) => void;
  onAccepted?: (p: AutopilotRunAcceptedPayload) => void;
  onDismissed?: (p: AutopilotRunDismissedPayload) => void;
}): Promise<UnlistenFn> {
  const unlisteners: UnlistenFn[] = [];
  if (handlers.onProposed) {
    unlisteners.push(
      await listen<AutopilotRunProposedPayload>(
        "orion://autopilotRun/proposed",
        (e) => handlers.onProposed!(e.payload),
      ),
    );
  }
  if (handlers.onAccepted) {
    unlisteners.push(
      await listen<AutopilotRunAcceptedPayload>(
        "orion://autopilotRun/accepted",
        (e) => handlers.onAccepted!(e.payload),
      ),
    );
  }
  if (handlers.onDismissed) {
    unlisteners.push(
      await listen<AutopilotRunDismissedPayload>(
        "orion://autopilotRun/dismissed",
        (e) => handlers.onDismissed!(e.payload),
      ),
    );
  }
  return () => {
    for (const fn of unlisteners) {
      try {
        fn();
      } catch {
        /* ignore */
      }
    }
  };
}
