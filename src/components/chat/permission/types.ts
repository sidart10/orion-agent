/**
 * Permission UI Component Types
 *
 * Shared types for the permission block components.
 */

import type { PathGrantTarget, PermissionScope } from '@/lib/ipc/permission';

export type { PathGrantTarget, PermissionScope };

/**
 * #587 Phase C (D2): one local-filesystem obligation a prompt covers.
 * `scopes` is what the runtime OFFERS for this resource and `targets` the
 * grant targets it OFFERS. Only the native sandbox prompts offer a durable
 * PATH GRANT (this file, or its folder); a tool prompt that merely names
 * paths carries `once` + no targets and persists through a tool rule.
 */
export interface ResourceObligation {
  capability: 'read' | 'write' | 'delete';
  presentedPath: string;
  resolvedPath: string;
  /** Observed by the runtime at assess time; drives the file/folder wording. */
  kind?: 'file' | 'directory';
  scopes: Array<'once' | 'project' | 'global'>;
  targets?: PathGrantTarget[];
}

/**
 * Synthetic tool names raised by the sidecar's sandbox prompt bridge
 * (`engine/pi-sandbox/prompt-bridge.mjs`). Mirrors `SANDBOX_PROMPT_TOOL` in
 * `permissions/canUseTool.mjs`, which evaluates these prompts with NO saved
 * tool rules (D2). A tool-wide "Always allow" for one would be saved and then
 * never consulted, so a non-path sandbox prompt is Allow-once only; a path
 * prompt persists as a path grant instead (see `resourceObligations`).
 */
const SANDBOX_PROMPT_TOOL = /^pi-sandbox-(?:read|write|bash|network)$/;

export function isSandboxPromptTool(toolName: string): boolean {
  return SANDBOX_PROMPT_TOOL.test(toolName);
}

/**
 * The durable scopes EVERY obligation offers. Rust refuses a scope any
 * obligation did not offer, so a multi-resource prompt (copy, move) may only
 * persist scopes common to all of its resources.
 */
export function commonDurableScopes(
  obligations: ResourceObligation[] | null | undefined,
): Array<'project' | 'global'> {
  if (!obligations || obligations.length === 0) return [];
  return (['project', 'global'] as const).filter((scope) =>
    obligations.every((o) => o.scopes.includes(scope)),
  );
}

/** The grant targets EVERY obligation offers (Rust validates the same way). */
export function commonGrantTargets(
  obligations: ResourceObligation[] | null | undefined,
): PathGrantTarget[] {
  if (!obligations || obligations.length === 0) return [];
  return (['file', 'directory'] as const).filter((target) =>
    obligations.every((o) => (o.targets ?? []).includes(target)),
  );
}

/**
 * Synthetic sandbox prompts (`pi-sandbox-*`) ignore tool rules by design, so
 * the tool-wide "Always allow" must never be offered for them; only a path
 * grant (when the runtime offers one) or Allow once.
 */
export function isSandboxSyntheticTool(toolName: string): boolean {
  return /^pi-sandbox-/.test(toolName);
}

/**
 * Human label for the tool badge. The sandbox prompt bridge raises synthetic
 * tool names; users should see what they mean, not the internal id.
 */
const PERMISSION_TOOL_LABELS: Record<string, string> = {
  'pi-sandbox-read': 'File read',
  'pi-sandbox-write': 'File write',
  'pi-sandbox-bash': 'Shell command',
  'pi-sandbox-network': 'Network',
};

export function permissionToolLabel(toolName: string): string {
  return PERMISSION_TOOL_LABELS[toolName] ?? toolName;
}

export interface PermissionRequest {
  requestId: string;
  toolName: string;
  toolKey?: string;
  serverName?: string;
  projectPath?: string;
  toolId?: string;
  /** #587 Phase C: present only for local-filesystem prompts. */
  resourceObligations?: ResourceObligation[] | null;
  /** Access profile the session was in when it asked (B6, #587) */
  accessMode?: 'sandboxed' | 'unrestricted';
  input: unknown;
  dangerLevel: 'low' | 'medium' | 'high';
  dangerPatterns: string[];
  conversationId?: string;
}

export interface PermissionResponse {
  requestId: string;
  decision: 'allow' | 'deny';
  persistence: 'once' | 'always';
  scope?: PermissionScope;
  message?: string;
}
