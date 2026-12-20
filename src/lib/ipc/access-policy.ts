import { invoke } from '@tauri-apps/api/core';
import type { AccessMode } from '@/lib/access-mode';

/**
 * Spec 9 Task 15: Pi-only. The sidecar's diagnostics recorder collapses any
 * non-'pi' engine tag to 'unknown' (observability/access-policy-diagnostics.mjs),
 * so 'claude' was already unreachable here.
 */
export type AccessDecisionEngine = 'pi' | 'unknown';

export interface AccessDecisionCounter {
  engine: AccessDecisionEngine;
  accessMode: AccessMode;
  interactivity: 'interactive' | 'non_interactive';
  reason: string;
  count: number;
}

export interface AccessPolicyDiagnostics {
  rollout: { enabled: boolean; forceSandboxed: boolean; revision: number };
  counters: AccessDecisionCounter[];
  lastProfile: null | {
    engine: AccessDecisionEngine;
    accessMode: AccessMode;
    sandboxEnabled: boolean;
    securityProfileRevision: number;
    cacheIdentity: string | null;
  };
}

export interface AccessPolicyRollout {
  enabled: boolean;
  forceSandboxed: boolean;
  revision: number;
}

export function getAccessPolicyRollout(): Promise<AccessPolicyRollout> {
  return invoke('get_access_policy_rollout');
}

export function getAccessPolicyDiagnostics(conversationId: string): Promise<AccessPolicyDiagnostics> {
  return invoke('get_access_policy_diagnostics', { conversationId });
}
