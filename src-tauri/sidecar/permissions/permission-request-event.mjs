import { parseMcpToolName } from '../tool-naming.mjs';

const PI_BUILTIN_NAMES = Object.freeze({
  read: 'Read',
  write: 'Write',
  edit: 'Edit',
  bash: 'Bash',
  grep: 'Grep',
  find: 'Find',
  ls: 'Ls',
});

export function canonicalBuiltinToolName(toolName) {
  const raw = String(toolName || '');
  return PI_BUILTIN_NAMES[raw.toLowerCase()] || raw;
}

/**
 * Build the engine-neutral permission request wire payload.
 *
 * Wire contract (asserted from both sides by the fixtures under
 * `tests/fixtures/permission-wire/`): every optional field is emitted as an
 * explicit `null`, never `undefined`, so the Rust deserializer sees a stable
 * key set. `toolId` is the Pi tool-call id when the prompt is raised inside a
 * tool execution (so the transcript card can show "awaiting permission");
 * genuinely uncorrelated prompts pass `null` and claim no card.
 */
export function buildPermissionRequestEvent({
  id,
  requestId,
  toolId,
  toolName,
  input,
  dangerLevel,
  dangerPatterns,
  conversationId,
  projectPath,
  accessMode,
  resourceObligations,
}) {
  const parsed = parseMcpToolName(toolName);
  const canonicalName = parsed ? String(toolName) : canonicalBuiltinToolName(toolName);
  return {
    type: 'permissionRequest',
    id,
    requestId,
    toolId: toolId || null,
    toolName: canonicalName,
    toolKey: parsed ? String(toolName) : `builtin::${canonicalName}`,
    serverName: parsed?.server || null,
    projectPath: projectPath || null,
    accessMode,
    input,
    dangerLevel,
    dangerPatterns,
    conversationId: conversationId || null,
    // #587 Phase C (D2): the ordered local-filesystem obligations this prompt
    // covers (capability + presented/resolved path + observed kind + OFFERED
    // scopes + OFFERED grant targets). Null for non-path prompts. Additive;
    // a durable path grant is offered only when `scopes` names project/global
    // AND `targets` is non-empty (native sandbox prompts); tool prompts stay
    // `once` here and persist through tool rules instead.
    resourceObligations:
      Array.isArray(resourceObligations) && resourceObligations.length > 0
        ? resourceObligations.map((o) => ({
            capability: o.capability,
            presentedPath: o.presentedPath,
            resolvedPath: o.resolvedPath,
            kind: o.kind === 'directory' ? 'directory' : 'file',
            scopes: Array.isArray(o.scopes) && o.scopes.length > 0 ? [...o.scopes] : ['once'],
            targets: Array.isArray(o.targets) ? [...o.targets] : [],
          }))
        : null,
  };
}
