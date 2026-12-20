export const ACCESS_MODE_VERSION = 1 as const;
export type AccessMode = 'sandboxed' | 'unrestricted';

/** One-release compatibility parser. All callers emit only AccessMode values. */
export function normalizeAccessMode(value: unknown): AccessMode {
  return value === 'unrestricted' || value === 'yolo' || value === 'bypassPermissions'
    ? 'unrestricted'
    : 'sandboxed';
}

/** Rollout fallback and kill switch can only reduce access to Sandboxed. */
export function applyAccessPolicyRollout(
  requested: AccessMode,
  rolloutEnabled: boolean,
  forceSandboxed: boolean,
): AccessMode {
  return rolloutEnabled && !forceSandboxed ? requested : 'sandboxed';
}
