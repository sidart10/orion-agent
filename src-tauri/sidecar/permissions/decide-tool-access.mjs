/**
 * Engine-neutral access-profile resolver.
 *
 * The resolver consumes only canonical identity, a query-scoped active-rule
 * snapshot, containment classification, and execution context. It does not
 * read a database or know which engine will execute the tool.
 */

const ACCESS_MODES = new Set(['sandboxed', 'unrestricted']);
const RULE_DECISIONS = new Set(['allow', 'block']);

export const ACCESS_DECISION_REASONS = Object.freeze([
  'hard_floor',
  'project_block',
  'global_block',
  'project_allow',
  'global_allow',
  'unrestricted_default',
  'trusted_control_plane',
  'sandbox_safe',
  'sandbox_boundary',
  'user_unavailable',
  'approval_required',
]);

/** @param {unknown} value */
export function isCanonicalToolKey(value) {
  if (typeof value !== 'string') return false;
  return (
    /^builtin::[A-Za-z][A-Za-z0-9_.:-]*$/.test(value) ||
    /^mcp__[A-Za-z0-9][A-Za-z0-9_.-]*__[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(value)
  );
}

/**
 * Select an exact active rule. Explicit blocks are deny-first across scopes;
 * within the same decision project scope wins. A row from another project
 * never leaks.
 *
 * @param {unknown} rules
 * @param {string} toolKey
 * @param {string|null|undefined} projectPath
 * @returns {object|null}
 */
export function findActiveToolRule(rules, toolKey, projectPath) {
  if (!Array.isArray(rules) || !isCanonicalToolKey(toolKey)) return null;

  const isValidRule = (rule) =>
    rule &&
    rule.toolKey === toolKey &&
    RULE_DECISIONS.has(rule.decision) &&
    ((rule.scopeKind === 'global' && rule.projectPath === '__global__') ||
      (rule.scopeKind === 'project' &&
        typeof projectPath === 'string' &&
        projectPath.length > 0 &&
        rule.projectPath === projectPath));

  const candidates = rules.filter(isValidRule);
  const precedence = [
    ['project', 'block'],
    ['global', 'block'],
    ['project', 'allow'],
    ['global', 'allow'],
  ];
  for (const [scopeKind, decision] of precedence) {
    if (scopeKind === 'project' && !projectPath) continue;
    const match = candidates.find(
      (rule) => rule.scopeKind === scopeKind && rule.decision === decision,
    );
    if (match) return match;
  }
  return null;
}

function deny(reason, message) {
  return { behavior: 'deny', reason, message };
}

/**
 * Resolve one canonical tool invocation.
 *
 * An allow rule suppresses approval only. It cannot cross a Sandboxed
 * containment boundary or override a platform hard floor. Explicit blocks
 * remain effective in Unrestricted mode and for trusted control-plane tools.
 *
 * @param {object} input
 * @returns {{behavior:'allow'|'deny'|'prompt', reason:string, message?:string}}
 */
export function decideToolAccess({
  toolKey,
  accessMode,
  activeRules = [],
  projectPath = null,
  hardDenyReason = null,
  containment = 'not_applicable',
  trustedControlPlane = false,
  requiresApproval = true,
  userAvailable = true,
}) {
  if (!isCanonicalToolKey(toolKey)) {
    return deny('hard_floor', 'Malformed or missing canonical tool identity');
  }
  if (!ACCESS_MODES.has(accessMode)) {
    return deny('hard_floor', 'Missing or invalid access profile');
  }
  if (hardDenyReason) {
    return deny('hard_floor', String(hardDenyReason));
  }

  const rule = findActiveToolRule(activeRules, toolKey, projectPath);
  if (rule?.decision === 'block') {
    const reason = rule.scopeKind === 'project' ? 'project_block' : 'global_block';
    return deny(reason, `Tool "${toolKey}" is blocked by your access rules`);
  }

  if (accessMode === 'sandboxed' && containment === 'outside') {
    return deny(
      'sandbox_boundary',
      'This operation is outside the Sandboxed access boundary. Switch to Unrestricted for this operation.',
    );
  }

  if (rule?.decision === 'allow') {
    return {
      behavior: 'allow',
      reason: rule.scopeKind === 'project' ? 'project_allow' : 'global_allow',
    };
  }

  if (accessMode === 'unrestricted') {
    return { behavior: 'allow', reason: 'unrestricted_default' };
  }

  if (trustedControlPlane) {
    return { behavior: 'allow', reason: 'trusted_control_plane' };
  }
  if (!requiresApproval) {
    return { behavior: 'allow', reason: 'sandbox_safe' };
  }
  if (!userAvailable) {
    return deny(
      'user_unavailable',
      `Tool "${toolKey}" requires approval, but no user is available for this execution`,
    );
  }

  return { behavior: 'prompt', reason: 'approval_required' };
}
