import contract from '../config/access-policy-contract.json' with { type: 'json' };

export const ACCESS_POLICY_REVISION = contract.revision;

function envEnabled(name, defaultValue) {
  const value = process.env[name];
  if (value == null) return defaultValue;
  return value === '1' || value === 'true';
}

export function getAccessPolicyRolloutState() {
  return Object.freeze({
    enabled: envEnabled('ORION_ACCESS_POLICY_ENABLED', true),
    forceSandboxed: envEnabled('ORION_ACCESS_POLICY_FORCE_SANDBOXED', false),
    revision: ACCESS_POLICY_REVISION,
  });
}

/** The fallback is intentionally one-way: disabled/kill-switch => sandboxed. */
export function resolveEffectiveAccessMode(requested) {
  const rollout = getAccessPolicyRolloutState();
  const normalized = requested === 'unrestricted' ? 'unrestricted' : 'sandboxed';
  return rollout.enabled && !rollout.forceSandboxed ? normalized : 'sandboxed';
}
