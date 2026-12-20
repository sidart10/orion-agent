import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  buildSafeChildEnv,
  issueTrustedCredentialGrant,
} from '../../../../src-tauri/sidecar/permissions/run-policy-context.mjs';

let savedEnv: NodeJS.ProcessEnv;
beforeEach(() => {
  savedEnv = { ...process.env };
});
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
});

describe('descendant environment floor runtime', () => {
  it.each(['sandboxed', 'unrestricted'])('%s zero-grant child omits provider, connector, prefix, and sentinel secrets', (profile) => {
    process.env.ANTHROPIC_API_KEY = 'provider';
    process.env.FIREBASE_TOKEN = 'auth-token';
    process.env.ORION_CONNECTOR_FAKE_TOKEN = 'connector';
    process.env.LD_PRELOAD = '/tmp/evil.so';
    process.env.IMPL003_SENTINEL = 'sentinel';
    const env = buildSafeChildEnv(`pi-bash-${profile}`);
    expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(env).not.toHaveProperty('FIREBASE_TOKEN');
    expect(env).not.toHaveProperty('ORION_CONNECTOR_FAKE_TOKEN');
    expect(env).not.toHaveProperty('LD_PRELOAD');
    expect(env).not.toHaveProperty('IMPL003_SENTINEL');
  });

  it('injects credentials only through a trusted purpose-bound grant', () => {
    const grant = issueTrustedCredentialGrant({
      kind: 'selected_engine',
      purpose: 'pi-hook',
      generation: 7,
      credentials: { FAKE_PROVIDER_KEY: 'secret-value' },
    });
    const env = buildSafeChildEnv('pi-hook', grant);
    expect(env.FAKE_PROVIDER_KEY).toBe('secret-value');
    expect(Object.isFrozen(env)).toBe(true);
  });

  it('rejects a caller-shaped forged grant', () => {
    const forged = {
      kind: 'TrustedOrchestratorCredentialGrantV1',
      grantKind: 'selected_engine',
      purpose: 'pi-hook',
      generation: 7,
      entries: [['FAKE_PROVIDER_KEY', 'stolen']],
    };
    expect(() => buildSafeChildEnv('pi-hook', forged as never)).toThrow(
      /not a trusted-orchestrator grant/,
    );
  });

  it('rejects a grant bound to a different child purpose', () => {
    const grant = issueTrustedCredentialGrant({
      kind: 'selected_connector',
      purpose: 'pi-hook',
      generation: 'gen-a',
      credentials: { FAKE_CONNECTOR_TOKEN: 'v' },
    });
    expect(() => buildSafeChildEnv('pi-bash', grant)).toThrow(/not bound to this child purpose/);
  });

  it('refuses grants carrying loader-injection or floor-reserved keys', () => {
    for (const key of ['LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'PATH', 'NODE_OPTIONS']) {
      expect(() =>
        issueTrustedCredentialGrant({
          kind: 'selected_engine',
          purpose: 'pi-hook',
          generation: 1,
          credentials: { [key]: 'v' },
        }),
      ).toThrow(/forbidden environment key/);
    }
  });
});
