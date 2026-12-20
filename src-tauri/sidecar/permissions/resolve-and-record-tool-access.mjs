import { recordAccessDecision } from '../observability/access-policy-diagnostics.mjs';
import { decideToolAccess } from './decide-tool-access.mjs';

/**
 * Observable orchestration adapter around the pure policy resolver.
 * Diagnostics must never influence or interrupt an authorization decision.
 */
export function resolveAndRecordToolAccess({ engine = 'unknown', ...input }) {
  const decision = decideToolAccess(input);
  try {
    recordAccessDecision({
      engine,
      accessMode: input.accessMode,
      userAvailable: input.userAvailable,
      reason: decision.reason,
    });
  } catch {
    // Observability is deliberately best-effort at the policy boundary.
  }
  return decision;
}
