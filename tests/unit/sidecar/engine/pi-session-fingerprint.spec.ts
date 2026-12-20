/**
 * Spec 5 — dual-fingerprint session cache identity (engine/pi-session-fingerprint.mjs).
 *
 * Two versioned canonical SHA-256 fingerprints (Contract 5):
 *   - buildAuthorityFingerprint(runPolicyContext, accessProfile)
 *   - buildExecutionFingerprint(components)
 *
 * Canonicalization rules (mega-plan L902, brief §3.3 — verbatim, enforced):
 * sort object keys and set-like arrays; REJECT (typed error) undefined,
 * functions, symbols, non-finite numbers, duplicate set entries, unversioned
 * payloads; defensively reject strings matching ^sk- / ^Bearer anywhere in
 * the payload (never hash bearer tokens as identity).
 */

import { describe, it, expect } from 'vitest';

import {
  PI_FINGERPRINT_VERSION,
  PiFingerprintInputError,
  canonicalizeFingerprintPayload,
  buildAuthorityFingerprint,
  buildExecutionFingerprint,
  diffFingerprintComponents,
} from '../../../../src-tauri/sidecar/engine/pi-session-fingerprint.mjs';

const HEX64 = /^[0-9a-f]{64}$/;

function baseRunPolicyContext(overrides: Record<string, unknown> = {}) {
  return {
    policyIdentity: 'policy-identity-1',
    accessMode: 'sandboxed',
    workspaceRoot: '/vault',
    projectPath: '/vault/Projects/x',
    executionCwd: '/vault/Projects/x',
    securityRevision: 3,
    activeRules: [
      {
        toolKey: 'builtin::Bash',
        decision: 'allow',
        scopeKind: 'global',
        projectPath: '__global__',
      },
    ],
    userAvailable: true,
    ...overrides,
  };
}

function baseAccessProfile(overrides: Record<string, unknown> = {}) {
  return {
    accessMode: 'sandboxed',
    userAvailable: true,
    securityProfileRevision: 3,
    securityFingerprint: 'a'.repeat(64),
    ...overrides,
  };
}

function baseExecutionComponents(overrides: Record<string, unknown> = {}) {
  return {
    provider: 'google',
    modelId: 'gemini-3-pro-preview',
    orionModelId: 'google/gemini-3-pro-preview',
    wants1M: false,
    transportMode: 'pooled-proxy',
    accountIdentity: 'device-uuid-1',
    reasoning: 'high',
    outputLimit: null,
    agentSlug: null,
    systemPromptDigest: 'b'.repeat(64),
    packageManifestDigest: 'c'.repeat(64),
    toolProfile: 'standard',
    packageProfile: 'standard',
    hookProfile: 'standard',
    toolSurfaceDigest: null,
    mcpSurfaceDigest: 'd'.repeat(64),
    capabilityProfile: {
      codeExecutionMode: 'enabled',
      fileEditMode: 'full',
      modelSwitchMode: 'enabled',
      piSandbox: null,
      commandPrefixBypass: [],
      deniedCommandPrefixes: [],
      memoryBridgeAvailable: false,
    },
    ...overrides,
  };
}

describe('canonicalizeFingerprintPayload', () => {
  it('produces deterministic output regardless of object key order', () => {
    const a = canonicalizeFingerprintPayload({ v: 1, x: 1, y: { b: 2, a: 1 } });
    const b = canonicalizeFingerprintPayload({ y: { a: 1, b: 2 }, x: 1, v: 1 });
    expect(a).toBe(b);
  });

  it('sorts set-like arrays so element order does not change the output', () => {
    const a = canonicalizeFingerprintPayload({ v: 1, s: ['b', 'a', 'c'] });
    const b = canonicalizeFingerprintPayload({ v: 1, s: ['c', 'b', 'a'] });
    expect(a).toBe(b);
  });

  it('rejects unversioned payloads', () => {
    expect(() => canonicalizeFingerprintPayload({ x: 1 } as never)).toThrow(
      PiFingerprintInputError,
    );
    expect(() => canonicalizeFingerprintPayload({ v: 1.5, x: 1 } as never)).toThrow(
      PiFingerprintInputError,
    );
  });

  it('rejects undefined values', () => {
    expect(() => canonicalizeFingerprintPayload({ v: 1, x: undefined })).toThrow(
      PiFingerprintInputError,
    );
  });

  it('rejects function values', () => {
    expect(() => canonicalizeFingerprintPayload({ v: 1, x: () => 1 })).toThrow(
      PiFingerprintInputError,
    );
  });

  it('rejects symbol values', () => {
    expect(() => canonicalizeFingerprintPayload({ v: 1, x: Symbol('s') })).toThrow(
      PiFingerprintInputError,
    );
  });

  it('rejects non-finite numbers', () => {
    expect(() => canonicalizeFingerprintPayload({ v: 1, x: NaN })).toThrow(PiFingerprintInputError);
    expect(() => canonicalizeFingerprintPayload({ v: 1, x: Infinity })).toThrow(
      PiFingerprintInputError,
    );
  });

  it('rejects duplicate set entries', () => {
    expect(() => canonicalizeFingerprintPayload({ v: 1, s: ['a', 'a'] })).toThrow(
      PiFingerprintInputError,
    );
    // Object elements that canonicalize identically are duplicates too.
    expect(() =>
      canonicalizeFingerprintPayload({
        v: 1,
        s: [
          { a: 1, b: 2 },
          { b: 2, a: 1 },
        ],
      }),
    ).toThrow(PiFingerprintInputError);
  });

  it('defensively rejects credential-shaped strings (never hash bearer tokens)', () => {
    expect(() => canonicalizeFingerprintPayload({ v: 1, x: 'sk-ant-oat-123' })).toThrow(
      PiFingerprintInputError,
    );
    expect(() => canonicalizeFingerprintPayload({ v: 1, x: 'Bearer abc' })).toThrow(
      PiFingerprintInputError,
    );
    expect(() =>
      canonicalizeFingerprintPayload({ v: 1, nested: { deep: ['Bearer tok'] } }),
    ).toThrow(PiFingerprintInputError);
  });

  it('carries a typed code on every rejection', () => {
    try {
      canonicalizeFingerprintPayload({ v: 1, x: undefined });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect((err as { code?: string }).code).toBe('PI_FINGERPRINT_INPUT_INVALID');
    }
  });
});

describe('buildAuthorityFingerprint', () => {
  it('returns a sha256 hex fingerprint plus a secret-free component map', () => {
    const { fingerprint, components } = buildAuthorityFingerprint(
      baseRunPolicyContext(),
      baseAccessProfile(),
    );
    expect(fingerprint).toMatch(HEX64);
    expect(components).toMatchObject({
      policyIdentity: 'policy-identity-1',
      accessMode: 'sandboxed',
      workspaceRoot: '/vault',
      projectPath: '/vault/Projects/x',
      executionCwd: '/vault/Projects/x',
      securityProfileRevision: 3,
      userAvailable: true,
    });
    expect(components.activeRulesDigest).toMatch(HEX64);
    for (const value of Object.values(components)) {
      expect(typeof value).not.toBe('function');
    }
  });

  it('is stable for identical inputs and rule ordering', () => {
    const rules = [
      {
        toolKey: 'builtin::Bash',
        decision: 'allow',
        scopeKind: 'global',
        projectPath: '__global__',
      },
      {
        toolKey: 'builtin::Edit',
        decision: 'block',
        scopeKind: 'global',
        projectPath: '__global__',
      },
    ];
    const a = buildAuthorityFingerprint(
      baseRunPolicyContext({ activeRules: rules }),
      baseAccessProfile(),
    );
    const b = buildAuthorityFingerprint(
      baseRunPolicyContext({ activeRules: [...rules].reverse() }),
      baseAccessProfile(),
    );
    expect(a.fingerprint).toBe(b.fingerprint);
  });

  it('every authority component flips the fingerprint', () => {
    const base = buildAuthorityFingerprint(baseRunPolicyContext(), baseAccessProfile());
    const flips: Array<[Record<string, unknown>, Record<string, unknown>]> = [
      [{ policyIdentity: 'policy-identity-2' }, {}],
      [{ workspaceRoot: '/vault2' }, {}],
      [{ projectPath: null }, {}],
      [{ executionCwd: '/vault' }, {}],
      [{ activeRules: [] }, {}],
      [{}, { accessMode: 'unrestricted' }],
      [{}, { securityProfileRevision: 4 }],
      [{}, { userAvailable: false }],
    ];
    for (const [ctxOver, profOver] of flips) {
      const flipped = buildAuthorityFingerprint(
        baseRunPolicyContext(ctxOver),
        baseAccessProfile(profOver),
      );
      expect(flipped.fingerprint).not.toBe(base.fingerprint);
    }
  });

  it('rejects a context without a policyIdentity', () => {
    expect(() =>
      buildAuthorityFingerprint(
        baseRunPolicyContext({ policyIdentity: null }),
        baseAccessProfile(),
      ),
    ).toThrow(PiFingerprintInputError);
  });
});

describe('buildExecutionFingerprint', () => {
  it('returns a sha256 hex fingerprint plus the component map (capability inputs preserved)', () => {
    const { fingerprint, components } = buildExecutionFingerprint(baseExecutionComponents());
    expect(fingerprint).toMatch(HEX64);
    expect(components.provider).toBe('google');
    expect(components.capabilityProfile).toMatchObject({ memoryBridgeAvailable: false });
  });

  it('rejects missing components (strict input coverage)', () => {
    const partial = baseExecutionComponents() as Record<string, unknown>;
    delete partial.mcpSurfaceDigest;
    expect(() => buildExecutionFingerprint(partial)).toThrow(PiFingerprintInputError);
  });

  it('rejects unknown extra components', () => {
    expect(() => buildExecutionFingerprint({ ...baseExecutionComponents(), rogue: 1 })).toThrow(
      PiFingerprintInputError,
    );
  });

  it('every execution component flips the fingerprint', () => {
    const base = buildExecutionFingerprint(baseExecutionComponents());
    const flips: Array<Record<string, unknown>> = [
      { provider: 'orion-anthropic' },
      { modelId: 'gemini-3-flash' },
      { orionModelId: 'google/gemini-3-flash' },
      { wants1M: true },
      { transportMode: 'byok' },
      { accountIdentity: null },
      { reasoning: 'low' },
      { outputLimit: 4096 },
      { agentSlug: 'zoe' },
      { systemPromptDigest: 'e'.repeat(64) },
      { packageManifestDigest: null },
      { toolProfile: 'none' },
      { packageProfile: 'none' },
      { hookProfile: 'none' },
      { toolSurfaceDigest: 'f'.repeat(64) },
      { mcpSurfaceDigest: '0'.repeat(64) },
      {
        capabilityProfile: {
          ...(baseExecutionComponents().capabilityProfile as Record<string, unknown>),
          memoryBridgeAvailable: true,
        },
      },
    ];
    for (const over of flips) {
      const flipped = buildExecutionFingerprint(baseExecutionComponents(over));
      expect(flipped.fingerprint).not.toBe(base.fingerprint);
    }
  });

  it('never accepts credential-shaped identity values', () => {
    expect(() =>
      buildExecutionFingerprint(baseExecutionComponents({ accountIdentity: 'sk-live-abc' })),
    ).toThrow(PiFingerprintInputError);
  });

  it('exposes the payload version', () => {
    expect(PI_FINGERPRINT_VERSION).toBe(1);
  });
});

describe('diffFingerprintComponents', () => {
  it('returns null when component maps are identical', () => {
    const a = buildExecutionFingerprint(baseExecutionComponents()).components;
    const b = buildExecutionFingerprint(baseExecutionComponents()).components;
    expect(diffFingerprintComponents('execution', a, b)).toBeNull();
  });

  it('names the first differing component with the prefix', () => {
    const a = buildExecutionFingerprint(baseExecutionComponents()).components;
    const b = buildExecutionFingerprint(
      baseExecutionComponents({ modelId: 'gemini-3-flash' }),
    ).components;
    expect(diffFingerprintComponents('execution', a, b)).toBe('execution:modelId');
  });

  it('descends into nested capability inputs so the reason names the exact flag', () => {
    const a = buildExecutionFingerprint(baseExecutionComponents()).components;
    const b = buildExecutionFingerprint(
      baseExecutionComponents({
        capabilityProfile: {
          ...(baseExecutionComponents().capabilityProfile as Record<string, unknown>),
          memoryBridgeAvailable: true,
        },
      }),
    ).components;
    expect(diffFingerprintComponents('execution', a, b)).toBe(
      'execution:capabilityProfile.memoryBridgeAvailable',
    );
  });

  it('names authority components with the authority prefix', () => {
    const a = buildAuthorityFingerprint(baseRunPolicyContext(), baseAccessProfile()).components;
    const b = buildAuthorityFingerprint(
      baseRunPolicyContext(),
      baseAccessProfile({ securityProfileRevision: 9 }),
    ).components;
    expect(diffFingerprintComponents('authority', a, b)).toBe('authority:securityProfileRevision');
  });
});
