import { afterEach, describe, expect, it } from 'vitest';

import {
  assertPiProviderAllowed,
  isPiProviderContained,
  PI_PROVIDER_CONTAINMENT_ERROR_CODE,
} from '../../../../src-tauri/sidecar/engine/pi-provider-containment.mjs';

const originalSmoke = process.env.ORION_CODEX_LIVE_SMOKE;
const originalContain = process.env.ORION_CONTAIN_CODEX;

afterEach(() => {
  if (originalSmoke === undefined) delete process.env.ORION_CODEX_LIVE_SMOKE;
  else process.env.ORION_CODEX_LIVE_SMOKE = originalSmoke;
  if (originalContain === undefined) delete process.env.ORION_CONTAIN_CODEX;
  else process.env.ORION_CONTAIN_CODEX = originalContain;
});

describe('Pi provider containment', () => {
  it('allows the live-proven Codex route by default', () => {
    delete process.env.ORION_CODEX_LIVE_SMOKE;
    delete process.env.ORION_CONTAIN_CODEX;
    expect(isPiProviderContained('openai-codex')).toBe(false);
    expect(isPiProviderContained('openai')).toBe(false);
    expect(isPiProviderContained('google')).toBe(false);
  });

  it('supports a centralized emergency containment switch at every runtime boundary', () => {
    delete process.env.ORION_CODEX_LIVE_SMOKE;
    process.env.ORION_CONTAIN_CODEX = '1';
    expect(() =>
      assertPiProviderAllowed('openai-codex', { contextLabel: 'pi-subagent:test' }),
    ).toThrowError(expect.objectContaining({
      code: PI_PROVIDER_CONTAINMENT_ERROR_CODE,
      contextLabel: 'pi-subagent:test',
    }));
  });

  it('allows only the explicit protected live-smoke escape hatch', () => {
    process.env.ORION_CONTAIN_CODEX = '1';
    process.env.ORION_CODEX_LIVE_SMOKE = '1';
    expect(isPiProviderContained('openai-codex')).toBe(false);
    expect(() => assertPiProviderAllowed('openai-codex')).not.toThrow();
  });
});
