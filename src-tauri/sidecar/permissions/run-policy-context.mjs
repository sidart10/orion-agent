import { createHash } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';

import { ACCESS_POLICY_REVISION } from './access-policy-rollout.mjs';

// v2 (#587 Phase C2): adds `pathGrants` (operation-bound path grants) and
// folds them into the rule generation. Rust `RUN_POLICY_SCHEMA_VERSION`
// (sidecar/types.rs) moves together with this constant.
export const RUN_POLICY_CONTEXT_SCHEMA_VERSION = 2;
export const RULE_SNAPSHOT_REVISION = 1;
const PATH_GRANT_CAPABILITIES = new Set(['read', 'write', 'delete']);
const PATH_GRANT_KINDS = new Set(['file', 'directory']);
export const BACKGROUND_RUN_POLICY_UNAVAILABLE_CODE =
  'BACKGROUND_RUN_POLICY_UNAVAILABLE';

export class BackgroundRunPolicyUnavailableError extends Error {
  constructor(source = 'background') {
    super('Background execution requires Rust-issued permission authority');
    this.name = 'BackgroundRunPolicyUnavailableError';
    this.code = BACKGROUND_RUN_POLICY_UNAVAILABLE_CODE;
    this.source = source;
    this.recoverable = false;
  }
}

const ACCESS_MODES = new Set(['sandboxed', 'unrestricted']);
const RULE_FIELDS = new Set(['toolKey', 'decision', 'scopeKind', 'projectPath']);
const GRANT_FIELDS = new Set([
  'resourcePath',
  'capability',
  'kind',
  'recursive',
  'scopeKind',
  'projectPath',
]);
const CONTEXT_FIELDS = new Set([
  'schemaVersion',
  'processGeneration',
  'accessMode',
  'workspaceRoot',
  'containmentRoot',
  'projectPath',
  'ruleRevision',
  'ruleGeneration',
  'securityRevision',
  'activeRules',
  'pathGrants',
  'userAvailable',
]);
const trustedContexts = new WeakSet();

function fail(message) {
  throw new Error(`Invalid RunPolicyContext: ${message}`);
}

function canonicalDirectory(value, field) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) {
    fail(`${field} must be an absolute path`);
  }
  let canonical;
  try {
    canonical = realpathSync(value);
  } catch {
    fail(`${field} must exist`);
  }
  if (!statSync(canonical).isDirectory()) fail(`${field} must be a directory`);
  return canonical;
}

export function isPathWithin(candidate, root) {
  const relative = path.relative(root, candidate);
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

function normalizeRules(value, projectPath) {
  if (!Array.isArray(value)) fail('activeRules must be an array');
  return Object.freeze(
    value.map((rule, index) => {
      if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
        fail(`activeRules[${index}] must be an object`);
      }
      const extraFields = Object.keys(rule).filter((key) => !RULE_FIELDS.has(key));
      if (extraFields.length > 0) {
        fail(`activeRules[${index}] has unexpected fields: ${extraFields.join(', ')}`);
      }
      const normalized = {
        toolKey: rule.toolKey,
        decision: rule.decision,
        scopeKind: rule.scopeKind,
        projectPath: rule.projectPath,
      };
      if (
        typeof normalized.toolKey !== 'string' ||
        !(
          /^builtin::[A-Za-z][A-Za-z0-9_.:-]*$/.test(normalized.toolKey) ||
          /^mcp__[A-Za-z0-9][A-Za-z0-9_.-]*__[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(
            normalized.toolKey,
          )
        )
      ) {
        fail(`activeRules[${index}] has an invalid toolKey`);
      }
      if (!['allow', 'block'].includes(normalized.decision)) {
        fail(`activeRules[${index}] has an invalid decision`);
      }
      if (
        !(
          (normalized.scopeKind === 'global' && normalized.projectPath === '__global__') ||
          (normalized.scopeKind === 'project' &&
            typeof normalized.projectPath === 'string' &&
            path.isAbsolute(normalized.projectPath))
        )
      ) {
        fail(`activeRules[${index}] has an invalid scope`);
      }
      if (normalized.scopeKind === 'project') {
        const canonicalRulePath = canonicalDirectory(
          normalized.projectPath,
          `activeRules[${index}].projectPath`,
        );
        if (normalized.projectPath !== projectPath || canonicalRulePath !== projectPath) {
          fail(`activeRules[${index}] is bound to another project`);
        }
      }
      return Object.freeze(normalized);
    }),
  );
}

/**
 * #587 Phase C2 (D2): normalize + validate the operation-bound path grants
 * Rust shipped. Key ORDER is the digest contract with Rust
 * (`PathGrantSnapshot` field order): resourcePath, capability, kind,
 * recursive, scopeKind, projectPath. A project-scoped grant must be bound to
 * THIS project exactly like a project rule.
 */
function normalizeGrants(value, projectPath) {
  if (!Array.isArray(value)) fail('pathGrants must be an array');
  return Object.freeze(
    value.map((grant, index) => {
      if (!grant || typeof grant !== 'object' || Array.isArray(grant)) {
        fail(`pathGrants[${index}] must be an object`);
      }
      const extraFields = Object.keys(grant).filter((key) => !GRANT_FIELDS.has(key));
      if (extraFields.length > 0) {
        fail(`pathGrants[${index}] has unexpected fields: ${extraFields.join(', ')}`);
      }
      const normalized = {
        resourcePath: grant.resourcePath,
        capability: grant.capability,
        kind: grant.kind,
        recursive: grant.recursive,
        scopeKind: grant.scopeKind,
        projectPath: grant.projectPath,
      };
      if (typeof normalized.resourcePath !== 'string' || !path.isAbsolute(normalized.resourcePath)) {
        fail(`pathGrants[${index}] has an invalid resourcePath`);
      }
      if (!PATH_GRANT_CAPABILITIES.has(normalized.capability)) {
        fail(`pathGrants[${index}] has an invalid capability`);
      }
      if (!PATH_GRANT_KINDS.has(normalized.kind)) fail(`pathGrants[${index}] has an invalid kind`);
      if (typeof normalized.recursive !== 'boolean') {
        fail(`pathGrants[${index}] recursive must be boolean`);
      }
      if (
        !(
          (normalized.scopeKind === 'global' && normalized.projectPath === '__global__') ||
          (normalized.scopeKind === 'project' &&
            typeof normalized.projectPath === 'string' &&
            path.isAbsolute(normalized.projectPath))
        )
      ) {
        fail(`pathGrants[${index}] has an invalid scope`);
      }
      if (normalized.scopeKind === 'project') {
        const canonicalGrantProject = canonicalDirectory(
          normalized.projectPath,
          `pathGrants[${index}].projectPath`,
        );
        if (normalized.projectPath !== projectPath || canonicalGrantProject !== projectPath) {
          fail(`pathGrants[${index}] is bound to another project`);
        }
      }
      return Object.freeze(normalized);
    }),
  );
}

/**
 * The generation digest Rust computes: sha256(JSON(rules) + "\n" + JSON(grants)).
 * Byte-for-byte parity with `access_policy::compute_rule_generation`.
 */
function ruleDigest(rules, grants = []) {
  return createHash('sha256')
    .update(JSON.stringify(rules))
    .update('\n')
    .update(JSON.stringify(grants))
    .digest('hex');
}

function identityFor(context) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        schemaVersion: context.schemaVersion,
        processGeneration: context.processGeneration,
        accessMode: context.accessMode,
        workspaceRoot: context.workspaceRoot,
        containmentRoot: context.containmentRoot,
        projectPath: context.projectPath,
        sandboxProjectRoot: context.sandboxProjectRoot,
        executionCwd: context.executionCwd,
        ruleRevision: context.ruleRevision,
        ruleGeneration: context.ruleGeneration,
        securityRevision: context.securityRevision,
        userAvailable: context.userAvailable,
      }),
    )
    .digest('hex');
}

function freezeContext(fields) {
  const context = Object.freeze({ ...fields, policyIdentity: identityFor(fields) });
  trustedContexts.add(context);
  return context;
}

/**
 * Spec 6 (B3, M14): canonical ruleGeneration for sidecar-minted background
 * policies — the EXACT normalize+digest pair createRunPolicyContext
 * validates against. Rules must satisfy the same invariants (throws
 * otherwise — fail closed).
 */
export function computeRuleGeneration(rules, projectPath, grants = []) {
  return ruleDigest(normalizeRules(rules, projectPath), normalizeGrants(grants, projectPath));
}

// The second argument is internal minting metadata, never part of the IPC payload.
// A background scope fallback is useful for rule identity but grants no write root.
export function createRunPolicyContext(raw, { allowProjectWriteRoot = true } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('authority is missing');
  const extraFields = Object.keys(raw).filter((key) => !CONTEXT_FIELDS.has(key));
  if (extraFields.length > 0) fail(`unexpected fields: ${extraFields.join(', ')}`);
  if (raw.schemaVersion !== RUN_POLICY_CONTEXT_SCHEMA_VERSION) {
    fail('schemaVersion mismatch');
  }
  if (!Number.isSafeInteger(raw.processGeneration) || raw.processGeneration <= 0) {
    fail('processGeneration must be a positive safe integer');
  }
  if (!ACCESS_MODES.has(raw.accessMode)) fail('accessMode is invalid');
  if (raw.ruleRevision !== RULE_SNAPSHOT_REVISION) fail('ruleRevision mismatch');
  if (raw.securityRevision !== ACCESS_POLICY_REVISION) fail('securityRevision mismatch');
  if (typeof raw.userAvailable !== 'boolean') fail('userAvailable must be boolean');

  const workspaceRoot = canonicalDirectory(raw.workspaceRoot, 'workspaceRoot');
  const containmentRoot = canonicalDirectory(raw.containmentRoot, 'containmentRoot');
  const projectPath = canonicalDirectory(raw.projectPath, 'projectPath');
  if (!isPathWithin(containmentRoot, workspaceRoot)) {
    fail('containmentRoot cannot widen workspaceRoot');
  }
  if (!isPathWithin(projectPath, workspaceRoot)) {
    fail('projectPath cannot widen workspaceRoot');
  }
  if (!isPathWithin(containmentRoot, projectPath)) {
    fail('containmentRoot must be within projectPath');
  }

  const activeRules = normalizeRules(raw.activeRules, projectPath);
  // #587 Phase C2: grants are part of the authority and of the generation.
  const pathGrants = normalizeGrants(raw.pathGrants, projectPath);
  const computedGeneration = ruleDigest(activeRules, pathGrants);
  if (
    typeof raw.ruleGeneration !== 'string' ||
    !/^[a-f0-9]{64}$/.test(raw.ruleGeneration) ||
    raw.ruleGeneration !== computedGeneration
  ) {
    fail('ruleGeneration does not match activeRules and pathGrants');
  }

  return freezeContext({
    schemaVersion: raw.schemaVersion,
    processGeneration: raw.processGeneration,
    accessMode: raw.accessMode,
    workspaceRoot,
    containmentRoot,
    projectPath,
    sandboxProjectRoot: allowProjectWriteRoot === true ? projectPath : null,
    executionCwd: containmentRoot,
    ruleRevision: raw.ruleRevision,
    ruleGeneration: raw.ruleGeneration,
    securityRevision: raw.securityRevision,
    activeRules,
    pathGrants,
    userAvailable: raw.userAvailable,
  });
}

export function assertTrustedRunPolicyContext(context) {
  if (!trustedContexts.has(context)) fail('context is not trusted');
  return context;
}

export function isTrustedRunPolicyContext(context) {
  return trustedContexts.has(context);
}

export function bindRunPolicyContextOptions(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    fail('query options are missing');
  }
  if (!options.runPolicyContext && options.sessionType === 'cron') {
    throw new BackgroundRunPolicyUnavailableError(
      typeof options.runSource === 'string' ? options.runSource : 'background',
    );
  }
  const context = trustedContexts.has(options.runPolicyContext)
    ? options.runPolicyContext
    : createRunPolicyContext(options.runPolicyContext);

  options.runPolicyContext = context;
  options.accessMode = context.accessMode;
  options.projectPath = context.projectPath;
  options.cwd = context.executionCwd;
  options.toolAccessRules = context.activeRules;
  // #587 Phase C2: the sandbox wrappers, canUseTool, the middleware and the
  // proxy gate all read grants from here — never from the payload.
  options.pathGrants = context.pathGrants;
  options.userAvailable = context.userAvailable;
  delete options.permissionMode;
  return context;
}

export function deriveChildRunPolicyContext(parent, options = {}) {
  assertTrustedRunPolicyContext(parent);
  const extraFields = Object.keys(options).filter((key) => key !== 'requestedCwd');
  if (extraFields.length > 0) fail(`child cannot override: ${extraFields.join(', ')}`);
  const requestedCwd = canonicalDirectory(options.requestedCwd, 'requestedCwd');
  if (
    !isPathWithin(requestedCwd, parent.workspaceRoot) ||
    !isPathWithin(requestedCwd, parent.containmentRoot) ||
    !isPathWithin(requestedCwd, parent.executionCwd)
  ) {
    fail('child workspace cannot widen parent workspace');
  }

  return freezeContext({
    schemaVersion: parent.schemaVersion,
    processGeneration: parent.processGeneration,
    accessMode: parent.accessMode,
    workspaceRoot: parent.workspaceRoot,
    containmentRoot: parent.containmentRoot,
    projectPath: parent.projectPath,
    sandboxProjectRoot: parent.sandboxProjectRoot,
    executionCwd: requestedCwd,
    ruleRevision: parent.ruleRevision,
    ruleGeneration: parent.ruleGeneration,
    securityRevision: parent.securityRevision,
    activeRules: parent.activeRules,
    // Children retain the parent's grants by reference; they can never add
    // or widen one (the override allowlist above admits only requestedCwd).
    pathGrants: parent.pathGrants,
    userAvailable: parent.userAvailable,
  });
}

// --- Descendant environment floor -------------------------------------------
//
// Sidecar-spawned children (hook scripts, sandboxed bash) must never inherit
// the ambient process environment: it carries provider API keys, auth tokens,
// connector secrets, and loader-injection vectors. Children start from a
// deterministic non-secret base; credentials reach a child ONLY through a
// trusted-orchestrator grant minted in-process.

const FORBIDDEN_CHILD_ENV_KEYS = new Set([
  'PATH', 'HOME', 'SHELL', 'NODE_OPTIONS', 'PYTHONPATH', 'IFS',
  'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT',
]);

const TRUSTED_GRANTS = new WeakSet();
const CREDENTIAL_GRANT_KINDS = new Set(['selected_engine', 'selected_connector']);

/**
 * No public grant constructor is exported. Trusted orchestrator integration
 * may register a grant only through the module-private producer below;
 * caller-shaped objects and purpose strings can never mint authority.
 */
export function isTrustedCredentialGrant(value) {
  return !!value && typeof value === 'object' && TRUSTED_GRANTS.has(value);
}

/**
 * High-trust orchestrator grant issuer. The resulting value is branded in a
 * private WeakSet, purpose-bound, generation-bound, immutable, and cannot be
 * reproduced with a caller-shaped object. This function must never be exposed
 * as a model/tool surface.
 */
export function issueTrustedCredentialGrant({
  kind,
  purpose,
  generation,
  credentials,
} = {}) {
  if (!CREDENTIAL_GRANT_KINDS.has(kind)) {
    throw new TypeError('credential grant kind must be selected_engine or selected_connector');
  }
  if (typeof purpose !== 'string' || purpose.length === 0) {
    throw new TypeError('credential grant purpose must be a non-empty string');
  }
  if ((typeof generation !== 'string' || generation.length === 0) &&
      !Number.isSafeInteger(generation)) {
    throw new TypeError('credential grant generation is required');
  }
  if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials)) {
    throw new TypeError('credential grant credentials must be an exact object');
  }
  const entries = [];
  for (const [key, value] of Object.entries(credentials)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key) ||
        FORBIDDEN_CHILD_ENV_KEYS.has(key) ||
        key.startsWith('DYLD_') ||
        key.startsWith('LD_')) {
      throw new TypeError(`credential grant contains forbidden environment key: ${key}`);
    }
    if (typeof value !== 'string' || value.length === 0) {
      throw new TypeError(`credential grant value must be a non-empty string: ${key}`);
    }
    entries.push(Object.freeze([key, value]));
  }
  const grant = Object.freeze({
    kind: 'TrustedOrchestratorCredentialGrantV1',
    grantKind: kind,
    purpose,
    generation,
    entries: Object.freeze(entries),
  });
  TRUSTED_GRANTS.add(grant);
  return grant;
}

function safeBaseEnv() {
  if (process.platform === 'win32') {
    return {
      PATH: 'C:\\Windows\\System32;C:\\Windows',
      SystemRoot: 'C:\\Windows',
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
      PATHEXT: '.COM;.EXE;.BAT;.CMD',
      TEMP: 'C:\\Windows\\Temp',
      TMP: 'C:\\Windows\\Temp',
    };
  }
  return {
    PATH: '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    TMPDIR: '/tmp',
  };
}

/**
 * Sole public descendant-environment builder.
 *
 * It never spreads or clones process.env. With no trusted grant (the normal
 * hook/plugin/lookup case) it returns only a deterministic non-secret base.
 * A non-null forged grant is rejected rather than silently widened.
 */
export function buildSafeChildEnv(purpose = null, credentialGrant = null) {
  if (purpose !== null && purpose !== undefined && typeof purpose !== 'string') {
    throw new TypeError('child purpose must be a string or null');
  }
  if (credentialGrant != null && !isTrustedCredentialGrant(credentialGrant)) {
    throw new TypeError('credentialGrant is not a trusted-orchestrator grant');
  }
  if (credentialGrant && credentialGrant.purpose !== purpose) {
    throw new TypeError('credentialGrant is not bound to this child purpose');
  }
  const env = safeBaseEnv();
  if (credentialGrant) {
    for (const [key, value] of credentialGrant.entries) {
      env[key] = value;
    }
  }
  return Object.freeze(env);
}
