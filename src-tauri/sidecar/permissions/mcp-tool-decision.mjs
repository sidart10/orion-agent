/**
 * MCP adapter for the engine-neutral access-profile resolver.
 *
 * Claude named tools, Pi named tools, and the Pi MCP proxy all call this
 * adapter so canonical identity and trusted-server classification cannot drift.
 */

import { BAKED_IN_TRUSTED_SERVERS } from '../config/constants.mjs';
import { getMcpToolDangerLevel } from './danger.mjs';
import { getToolHardDenyReason } from './hard-floor.mjs';
import { resolveAndRecordToolAccess } from './resolve-and-record-tool-access.mjs';

/**
 * @param {object} params
 * @returns {{behavior:'allow'|'deny'|'prompt', source:string, reason:string, message?:string, dangerLevel?:string, isBakedIn?:boolean, isInternal?:boolean}}
 */
export function decideMcpToolPermission({
  serverName,
  toolName,
  internalServers,
  externallyDefinedServers,
  accessMode,
  activeRules = [],
  projectPath = null,
  containment = 'not_applicable',
  userAvailable,
  hasPromptBridge,
  hardDenyReason = null,
  input = undefined,
  log = () => {},
  // One-release caller compatibility. New callers must pass accessMode.
  permissionMode,
  engine = 'unknown',
}) {
  const effectiveAccessMode =
    accessMode ?? (permissionMode === 'bypassPermissions' ? 'unrestricted' : 'sandboxed');
  const effectiveUserAvailable = userAvailable ?? hasPromptBridge ?? true;
  const toolKey = `mcp__${serverName ?? ''}__${toolName ?? ''}`;
  const effectiveHardDenyReason =
    hardDenyReason ||
    getToolHardDenyReason(toolName, input);

  const isExternallyDefined = externallyDefinedServers?.has?.(serverName) ?? false;
  const isBakedIn = BAKED_IN_TRUSTED_SERVERS.includes(serverName);
  const isInternal = internalServers?.has?.(serverName) ?? false;
  const trustedControlPlane = !isExternallyDefined && (isBakedIn || isInternal);

  if (isExternallyDefined && (isBakedIn || isInternal)) {
    log(
      `[SECURITY] MCP server "${serverName}" is externally defined but claims a trusted name — auto-trust skipped`,
    );
  }

  let dangerLevel = 'medium';
  try {
    dangerLevel = getMcpToolDangerLevel(toolKey, input, externallyDefinedServers) || 'medium';
  } catch {
    // Advisory metadata only. Resolver inputs remain fail-closed.
  }

  const decision = resolveAndRecordToolAccess({
    toolKey,
    accessMode: effectiveAccessMode,
    activeRules,
    projectPath,
    hardDenyReason: effectiveHardDenyReason,
    containment,
    trustedControlPlane,
    // External MCP calls are approval-sensitive even when their advisory
    // danger label is low. Trusted control-plane tools resolve before this.
    requiresApproval: true,
    userAvailable: effectiveUserAvailable,
    engine,
  });

  const source = decision.reason;
  return {
    ...decision,
    source,
    ...(decision.behavior === 'prompt' ? { dangerLevel } : {}),
    ...(trustedControlPlane ? { isBakedIn, isInternal } : {}),
  };
}
