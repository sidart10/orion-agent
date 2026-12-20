/**
 * Pi's engine-adapter view of Orion's access contract.
 * Access mode controls containment; user availability is orthogonal.
 */

import { isCanonicalToolKey } from '../permissions/decide-tool-access.mjs';
import { resolveEffectiveAccessMode } from '../permissions/access-policy-rollout.mjs';
import { recordAccessProfile } from '../observability/access-policy-diagnostics.mjs';
import { ACCESS_POLICY_REVISION } from '../permissions/access-policy-rollout.mjs';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';

export const PI_SECURITY_PROFILE_REVISION = ACCESS_POLICY_REVISION;

function canonicalPath(value) {
  if (typeof value !== 'string' || value.length === 0) return null;
  const absolute = resolve(value);
  try {
    return realpathSync.native(absolute);
  } catch {
    return absolute;
  }
}

function normalizedRules(activeRules) {
  if (!Array.isArray(activeRules)) return [];
  const serialized = activeRules
    .filter((rule) =>
      isCanonicalToolKey(rule?.toolKey) &&
      (rule?.decision === 'allow' || rule?.decision === 'block') &&
      (rule?.scopeKind === 'project' || rule?.scopeKind === 'global'))
    .map((rule) => ({
      toolKey: rule.toolKey,
      decision: rule.decision,
      scopeKind: rule.scopeKind,
      projectPath: rule.scopeKind === 'global'
        ? '__global__'
        : canonicalPath(rule.projectPath),
    }))
    .filter((rule) => rule.scopeKind === 'global' || rule.projectPath)
    .map((rule) => JSON.stringify(rule));
  return [...new Set(serialized)].sort();
}

export function buildPiSecurityFingerprint({
  accessMode,
  securityProfileRevision = PI_SECURITY_PROFILE_REVISION,
  projectPath = null,
  effectiveCwd = null,
  activeRules = [],
  userAvailable = true,
} = {}) {
  const payload = {
    accessMode,
    securityProfileRevision,
    projectPath: canonicalPath(projectPath),
    effectiveCwd: canonicalPath(effectiveCwd),
    activeRules: normalizedRules(activeRules),
    userAvailable: userAvailable === true,
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function normalizePiAccessMode(accessMode, legacyPermissionMode) {
  if (accessMode === 'sandboxed' || accessMode === 'unrestricted') {
    return resolveEffectiveAccessMode(accessMode);
  }
  // One-release compatibility adapter. Product state emits accessMode only.
  return resolveEffectiveAccessMode(legacyPermissionMode === 'bypassPermissions'
    ? 'unrestricted'
    : 'sandboxed');
}

export function buildPiAccessProfile({
  accessMode,
  permissionMode,
  userAvailable = true,
  securityProfileRevision = PI_SECURITY_PROFILE_REVISION,
  projectPath = null,
  effectiveCwd = null,
  activeRules = [],
} = {}) {
  const effectiveAccessMode = normalizePiAccessMode(accessMode, permissionMode);
  const profile = Object.freeze({
    accessMode: effectiveAccessMode,
    userAvailable: userAvailable === true,
    securityProfileRevision,
    securityFingerprint: buildPiSecurityFingerprint({
      accessMode: effectiveAccessMode,
      securityProfileRevision,
      projectPath,
      effectiveCwd,
      activeRules,
      userAvailable,
    }),
  });
  recordAccessProfile({
    engine: 'pi',
    accessMode: effectiveAccessMode,
    sandboxEnabled: effectiveAccessMode === 'sandboxed',
    securityProfileRevision,
    cacheIdentity: profile.securityFingerprint,
  });
  return profile;
}

export function buildPiInternalAccessProfile({
  securityProfileRevision = PI_SECURITY_PROFILE_REVISION,
} = {}) {
  return buildPiAccessProfile({
    accessMode: 'sandboxed',
    userAvailable: false,
    securityProfileRevision,
  });
}

export function buildPreapprovedToolRules(approvedTools, projectPath = null) {
  let values = approvedTools;
  if (typeof values === 'string') {
    try {
      values = JSON.parse(values);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(values)) return [];
  const scopeKind = projectPath ? 'project' : 'global';
  const rulePath = projectPath || '__global__';
  return [...new Set(values.filter(isCanonicalToolKey))].map((toolKey) => ({
    toolKey,
    decision: 'allow',
    scopeKind,
    projectPath: rulePath,
  }));
}
