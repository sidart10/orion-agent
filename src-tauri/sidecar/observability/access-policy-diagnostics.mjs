import { getAccessPolicyRolloutState } from '../permissions/access-policy-rollout.mjs';

const counters = new Map();
let lastProfile = null;
// Pi-only diagnostics: the engine set is ['pi', 'unknown'] — 'claude' is no
// longer a runtime, so a decision tagged 'claude' collapses to 'unknown'.
const ENGINES = new Set(['pi', 'unknown']);
const MODES = new Set(['sandboxed', 'unrestricted']);

export function recordAccessDecision({ engine, accessMode, userAvailable, reason }) {
  const safeEngine = ENGINES.has(engine) ? engine : 'unknown';
  const safeMode = MODES.has(accessMode) ? accessMode : 'sandboxed';
  const safeReason = typeof reason === 'string' && /^[a-z_]+$/.test(reason)
    ? reason.slice(0, 64)
    : 'invalid_reason';
  const interactivity = userAvailable === true ? 'interactive' : 'non_interactive';
  const key = `${safeEngine}|${safeMode}|${interactivity}|${safeReason}`;
  counters.set(key, (counters.get(key) ?? 0) + 1);
}

export function recordAccessProfile({
  engine,
  accessMode,
  sandboxEnabled,
  securityProfileRevision,
  cacheIdentity = null,
}) {
  lastProfile = Object.freeze({
    engine: ENGINES.has(engine) ? engine : 'unknown',
    accessMode: MODES.has(accessMode) ? accessMode : 'sandboxed',
    sandboxEnabled: sandboxEnabled === true,
    securityProfileRevision: Number.isInteger(securityProfileRevision)
      ? securityProfileRevision
      : getAccessPolicyRolloutState().revision,
    cacheIdentity:
      typeof cacheIdentity === 'string' && /^[A-Za-z0-9_.:|-]{1,160}$/.test(cacheIdentity)
        ? cacheIdentity
        : null,
  });
}

export function getAccessPolicyDiagnostics() {
  return {
    rollout: getAccessPolicyRolloutState(),
    counters: [...counters.entries()].map(([key, count]) => {
      const [engine, accessMode, interactivity, reason] = key.split('|');
      return { engine, accessMode, interactivity, reason, count };
    }),
    lastProfile,
  };
}

export function resetAccessPolicyDiagnosticsForTests() {
  counters.clear();
  lastProfile = null;
}
