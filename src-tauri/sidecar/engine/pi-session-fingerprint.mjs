/**
 * pi-session-fingerprint — dual canonical SHA-256 session-cache identity
 * (Spec 5 / mega-plan Task 7, Contract 5).
 *
 * Two versioned fingerprints gate Pi live-session reuse:
 *
 *   - AUTHORITY identity (`buildAuthorityFingerprint`): who may act —
 *     policy identity (carries the Rust authority generation), access mode,
 *     workspace/project/execution paths, security revision, active-rules
 *     digest, user availability. COMPOSED from the existing Spec 0
 *     primitives (`runPolicyContext.policyIdentity`,
 *     `buildPiAccessProfile` output) — never re-derived.
 *
 *   - EXECUTION-COMPATIBILITY identity (`buildExecutionFingerprint`): what
 *     the live session was built as — provider/model/orion route, 1M
 *     context variant, transport descriptor (mode + non-secret account
 *     identity), reasoning level, output limit, agent binding, assembled
 *     system-prompt digest, package manifest digest, host profiles, MCP
 *     surface digest, and the construction-changing capability inputs.
 *
 * Contract 5: cache reuse requires EXACT match of BOTH fingerprints;
 * provider-only or policy-only matching is insufficient.
 *
 * Canonicalization (mega-plan L902 — enforced, not advisory): object keys
 * and set-like arrays are sorted; payloads MUST be versioned; `undefined`,
 * functions, symbols, non-finite numbers, and duplicate set entries are
 * REJECTED with a typed error. FORBIDDEN inputs: raw credentials,
 * authorization headers, prompt text, user content — plus a defensive
 * reject on any string matching `^sk-` / `^Bearer ` anywhere in the
 * payload. Never hash bearer tokens as identity: transport identity is the
 * detection MODE plus a non-secret account identifier, never key material.
 *
 * This module is pure (crypto only — no fs, no env, no engine imports) so
 * both the host (engine/pi-session-host.mjs) and tests can use it without
 * pulling the pi-coding-agent import graph.
 *
 * @module engine/pi-session-fingerprint
 */

import { createHash } from 'node:crypto';

/** Payload version tag — unversioned payloads are rejected. */
export const PI_FINGERPRINT_VERSION = 1;

const FORBIDDEN_STRING = /^(sk-|Bearer )/;

export class PiFingerprintInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PiFingerprintInputError';
    this.code = 'PI_FINGERPRINT_INPUT_INVALID';
  }
}

function reject(message) {
  throw new PiFingerprintInputError(message);
}

/**
 * Canonicalize one value into a deterministic JSON string fragment.
 * @param {unknown} value
 * @param {string} path - dotted path for error messages
 * @returns {string}
 */
function canonicalizeValue(value, path) {
  if (value === undefined) reject(`undefined is not a valid fingerprint input (${path})`);
  if (typeof value === 'function') reject(`functions are not valid fingerprint inputs (${path})`);
  if (typeof value === 'symbol') reject(`symbols are not valid fingerprint inputs (${path})`);
  if (typeof value === 'number' && !Number.isFinite(value)) {
    reject(`non-finite numbers are not valid fingerprint inputs (${path})`);
  }
  if (typeof value === 'string' && FORBIDDEN_STRING.test(value)) {
    reject(`credential-shaped string rejected (${path}) — never hash tokens as identity`);
  }
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    // Set-like semantics: element order must not change identity, and
    // duplicate entries indicate a caller bug (a set has no duplicates).
    const serialized = value.map((entry, i) => canonicalizeValue(entry, `${path}[${i}]`));
    const sorted = [...serialized].sort();
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i] === sorted[i - 1]) {
        reject(`duplicate set entry rejected (${path}): ${sorted[i]}`);
      }
    }
    return `[${sorted.join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  const parts = keys.map(
    (key) => `${JSON.stringify(key)}:${canonicalizeValue(value[key], `${path}.${key}`)}`,
  );
  return `{${parts.join(',')}}`;
}

/**
 * Canonicalize a VERSIONED payload object into a deterministic JSON string.
 * The payload must carry a positive-integer `v` version tag.
 *
 * @param {object} payload
 * @returns {string}
 */
export function canonicalizeFingerprintPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    reject('fingerprint payload must be a plain object');
  }
  if (!Number.isInteger(payload.v) || payload.v < 1) {
    reject('fingerprint payload must carry a positive-integer version tag `v`');
  }
  return canonicalizeValue(payload, '$');
}

function sha256Hex(input) {
  return createHash('sha256').update(input).digest('hex');
}

/** Hash a versioned payload → lowercase sha256 hex. */
function hashPayload(payload) {
  return sha256Hex(canonicalizeFingerprintPayload(payload));
}

/**
 * Digest the (already-normalized, run-policy-validated) active rules set.
 * Order-insensitive: the canonicalizer sorts set-like arrays.
 */
function activeRulesDigest(activeRules) {
  const rules = Array.isArray(activeRules) ? [...activeRules] : [];
  return hashPayload({
    v: PI_FINGERPRINT_VERSION,
    rules: rules.map((rule) => ({
      toolKey: rule?.toolKey ?? null,
      decision: rule?.decision ?? null,
      scopeKind: rule?.scopeKind ?? null,
      projectPath: rule?.projectPath ?? null,
    })),
  });
}

/**
 * AUTHORITY fingerprint — composed from the Spec 0 primitives.
 *
 * `policyIdentity` remains the Contract 3 anchor: the branded object itself
 * is never hashed and never enters this module — ONLY its identity string
 * does. The Rust authority generation is a component of `policyIdentity`
 * (do not re-derive it).
 *
 * @param {{ policyIdentity: string, workspaceRoot?: string,
 *   projectPath?: string|null, executionCwd?: string,
 *   activeRules?: Array<object> }} runPolicyContext - trusted context
 *   (the HOST runs assertTrustedRunPolicyContext BEFORE calling this)
 * @param {{ accessMode: string, userAvailable: boolean,
 *   securityProfileRevision: number }} accessProfile - buildPiAccessProfile output
 * @returns {{ fingerprint: string, components: object }}
 */
export function buildAuthorityFingerprint(runPolicyContext, accessProfile) {
  if (
    !runPolicyContext ||
    typeof runPolicyContext.policyIdentity !== 'string' ||
    runPolicyContext.policyIdentity.length === 0
  ) {
    reject('buildAuthorityFingerprint requires a runPolicyContext with a policyIdentity');
  }
  if (!accessProfile || typeof accessProfile !== 'object') {
    reject('buildAuthorityFingerprint requires the access profile');
  }
  const components = Object.freeze({
    policyIdentity: runPolicyContext.policyIdentity,
    accessMode: accessProfile.accessMode ?? null,
    workspaceRoot: runPolicyContext.workspaceRoot ?? null,
    projectPath: runPolicyContext.projectPath ?? null,
    executionCwd: runPolicyContext.executionCwd ?? null,
    securityProfileRevision: accessProfile.securityProfileRevision ?? null,
    activeRulesDigest: activeRulesDigest(runPolicyContext.activeRules),
    userAvailable: accessProfile.userAvailable === true,
  });
  return {
    fingerprint: hashPayload({ v: PI_FINGERPRINT_VERSION, ...components }),
    components,
  };
}

/**
 * Execution-compatibility component keys (strict — missing or unknown keys
 * are rejected so a new construction input can never silently skip the
 * fingerprint).
 *
 * `capabilityProfile` is an OBJECT of construction-changing capability
 * inputs; it is digested for the payload but preserved as inputs in the
 * component map so an invalidation reason can name the exact flag
 * (e.g. `execution:capabilityProfile.memoryBridgeAvailable`).
 *
 * `toolSurfaceDigest` and `outputLimit` are reserved-null on the host path
 * today (see pi-session-host.mjs) but remain first-class inputs.
 */
const EXECUTION_COMPONENT_KEYS = Object.freeze([
  'provider',
  'modelId',
  'orionModelId',
  'wants1M',
  'transportMode',
  'accountIdentity',
  'reasoning',
  'outputLimit',
  'agentSlug',
  'systemPromptDigest',
  'packageManifestDigest',
  'toolProfile',
  'packageProfile',
  'hookProfile',
  'toolSurfaceDigest',
  'mcpSurfaceDigest',
  'capabilityProfile',
]);

/**
 * EXECUTION-COMPATIBILITY fingerprint.
 *
 * @param {object} components - exactly the EXECUTION_COMPONENT_KEYS set
 * @returns {{ fingerprint: string, components: object }}
 */
export function buildExecutionFingerprint(components) {
  if (!components || typeof components !== 'object' || Array.isArray(components)) {
    reject('buildExecutionFingerprint requires a components object');
  }
  for (const key of EXECUTION_COMPONENT_KEYS) {
    if (!(key in components)) {
      reject(`buildExecutionFingerprint missing component "${key}"`);
    }
  }
  for (const key of Object.keys(components)) {
    if (!EXECUTION_COMPONENT_KEYS.includes(key)) {
      reject(`buildExecutionFingerprint received unknown component "${key}"`);
    }
  }
  const capability = components.capabilityProfile ?? null;
  const frozen = Object.freeze({
    ...Object.fromEntries(
      EXECUTION_COMPONENT_KEYS.filter((k) => k !== 'capabilityProfile').map((k) => [
        k,
        components[k],
      ]),
    ),
    capabilityProfile:
      capability && typeof capability === 'object' ? Object.freeze({ ...capability }) : capability,
  });
  const payload = {
    v: PI_FINGERPRINT_VERSION,
    ...frozen,
    capabilityProfile: undefined,
    capabilityProfileDigest: hashPayload({
      v: PI_FINGERPRINT_VERSION,
      inputs: capability ?? null,
    }),
  };
  delete payload.capabilityProfile;
  return { fingerprint: hashPayload(payload), components: frozen };
}

/**
 * Map Orion effort levels to Pi ThinkingLevel names — the CANONICAL copy
 * (Spec 5 M11: the MAPPED value is the fingerprint's `reasoning` input, so
 * the mapping must live in this pure leaf; pi-session.mjs's
 * `mapEffortToThinking` delegates here).
 *
 * Orion uses: 'low' | 'medium' | 'high' | 'max' (default 'medium').
 * Pi uses:    'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh'.
 *
 * @param {string|undefined} effort
 * @returns {string}
 */
export function mapEffortToReasoningLevel(effort) {
  switch (effort) {
    case 'low':
      return 'low';
    case 'medium':
      return 'medium';
    case 'high':
      return 'high';
    case 'max':
      return 'xhigh';
    default:
      return 'medium';
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Name the FIRST differing component between two component maps, prefixed
 * (`execution:` / `authority:`). Recurses into nested plain objects so a
 * capability-input change names the exact flag. Returns null when the maps
 * canonicalize identically.
 *
 * @param {string} prefix
 * @param {object|null|undefined} cached
 * @param {object|null|undefined} next
 * @returns {string|null}
 */
export function diffFingerprintComponents(prefix, cached, next) {
  const a = cached ?? {};
  const b = next ?? {};
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  for (const key of keys) {
    const av = a[key];
    const bv = b[key];
    let same;
    try {
      same =
        canonicalizeValue(av ?? null, '$') === canonicalizeValue(bv ?? null, '$');
    } catch {
      same = av === bv;
    }
    if (same) continue;
    if (isPlainObject(av) && isPlainObject(bv)) {
      const nested = diffFingerprintComponents(`${prefix}.${key}`, av, bv);
      if (nested) {
        // Re-shape "prefix.key:child" → "prefix:key.child".
        const [, child] = nested.split(`${prefix}.${key}:`);
        return `${prefix}:${key}.${child}`;
      }
    }
    return `${prefix}:${key}`;
  }
  return null;
}
