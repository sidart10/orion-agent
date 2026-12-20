import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  getAccessPolicyDiagnostics,
  recordAccessProfile,
  resetAccessPolicyDiagnosticsForTests,
} from '../../../../src-tauri/sidecar/observability/access-policy-diagnostics.mjs';
import { resolveAndRecordToolAccess } from '../../../../src-tauri/sidecar/permissions/resolve-and-record-tool-access.mjs';
import { resolveEffectiveAccessMode } from '../../../../src-tauri/sidecar/permissions/access-policy-rollout.mjs';

describe('access-policy rollout and observability', () => {
  beforeEach(() => {
    resetAccessPolicyDiagnosticsForTests();
    delete process.env.ORION_ACCESS_POLICY_ENABLED;
    delete process.env.ORION_ACCESS_POLICY_FORCE_SANDBOXED;
  });
  afterEach(() => {
    delete process.env.ORION_ACCESS_POLICY_ENABLED;
    delete process.env.ORION_ACCESS_POLICY_FORCE_SANDBOXED;
  });

  it('rollout disable and kill switch can only fall back to sandboxed', () => {
    expect(resolveEffectiveAccessMode('unrestricted')).toBe('unrestricted');
    process.env.ORION_ACCESS_POLICY_ENABLED = 'false';
    expect(resolveEffectiveAccessMode('unrestricted')).toBe('sandboxed');
    process.env.ORION_ACCESS_POLICY_ENABLED = 'true';
    process.env.ORION_ACCESS_POLICY_FORCE_SANDBOXED = 'true';
    expect(resolveEffectiveAccessMode('unrestricted')).toBe('sandboxed');
  });

  it('counts privacy-safe decisions by engine, mode, interactivity, and reason', () => {
    resolveAndRecordToolAccess({
      engine: 'claude', toolKey: 'builtin::Bash', accessMode: 'sandboxed',
      requiresApproval: true, userAvailable: false,
    });
    resolveAndRecordToolAccess({
      engine: 'claude', toolKey: 'builtin::Bash', accessMode: 'sandboxed',
      requiresApproval: true, userAvailable: false,
    });
    // 'claude' is not a recordable engine (the recordable set is
    // ['pi','unknown']) so it coerces to 'unknown'.
    const expectedEngine = 'unknown';
    expect(getAccessPolicyDiagnostics().counters).toContainEqual({
      engine: expectedEngine, accessMode: 'sandboxed', interactivity: 'non_interactive',
      reason: 'user_unavailable', count: 2,
    });
  });

  it('keeps the pure resolver free of observational side effects', async () => {
    const { decideToolAccess } = await import(
      '../../../../src-tauri/sidecar/permissions/decide-tool-access.mjs'
    );
    expect(decideToolAccess({
      toolKey: 'builtin::Bash',
      accessMode: 'sandboxed',
      requiresApproval: true,
      userAvailable: false,
    })).toMatchObject({ behavior: 'deny', reason: 'user_unavailable' });
    expect(getAccessPolicyDiagnostics().counters).toEqual([]);
  });

  it('exposes effective profile, sandbox state, revision, and bounded cache identity', () => {
    recordAccessProfile({
      engine: 'pi', accessMode: 'unrestricted', sandboxEnabled: false,
      securityProfileRevision: 2, cacheIdentity: 'pi-access:unrestricted:r2',
    });
    expect(getAccessPolicyDiagnostics().lastProfile).toEqual({
      engine: 'pi', accessMode: 'unrestricted', sandboxEnabled: false,
      securityProfileRevision: 2, cacheIdentity: 'pi-access:unrestricted:r2',
    });
  });
});

// ─── diagnostics engine set is Pi-only (['pi','unknown']) ───
describe('diagnostics engine set is Pi-only', () => {
  it("coerces 'claude' to 'unknown' (claude is not a recordable engine)", async () => {
    const mod = await import(
      '../../../../src-tauri/sidecar/observability/access-policy-diagnostics.mjs'
    );
    mod.resetAccessPolicyDiagnosticsForTests();
    mod.recordAccessDecision({
      engine: 'claude',
      accessMode: 'sandboxed',
      userAvailable: true,
      reason: 'spec_probe',
    });
    const snapshot = mod.getAccessPolicyDiagnostics();
    const flat = JSON.stringify(snapshot);
    expect(flat).not.toContain('"engine":"claude"');
    expect(flat).toContain('"engine":"unknown"');
    mod.resetAccessPolicyDiagnosticsForTests();
  });
});
