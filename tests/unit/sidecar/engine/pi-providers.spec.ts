/**
 * Pi provider constants — exclusion locks.
 *
 * PROVIDER_ENV_MAP deliberately excludes BOTH Anthropic-shaped slugs:
 *   - 'anthropic': in Orion, ANTHROPIC_API_KEY is either a direct SDK key or
 *     absent in proxy mode — registering it in Pi's ModelRegistry causes 401s
 *     (the documented 401 trap in pi-providers.mjs). Pi-routed anthropic/
 *     models are OAuth-only via AuthStorage.
 *   - 'orion-anthropic': the internal bare-claude transport has its OWN
 *     registration function (registerOrionAnthropicProvider) with typed
 *     transport detection — an env-map entry would bypass it.
 *
 * PI_PROVIDERS excludes 'orion-anthropic' because it is not user-selectable
 * (M2): only the resolver may produce it (plus idempotent re-entry).
 */

import { describe, it, expect } from 'vitest';

import { PROVIDER_ENV_MAP } from '../../../../src-tauri/sidecar/engine/pi-providers.mjs';
import { PI_PROVIDERS } from '../../../../src-tauri/sidecar/config/constants.mjs';

describe('pi-providers exclusion locks', () => {
  it('PROVIDER_ENV_MAP has NO anthropic entry (the 401-trap exclusion)', () => {
    expect(Object.keys(PROVIDER_ENV_MAP)).not.toContain('anthropic');
  });

  it('PROVIDER_ENV_MAP has NO orion-anthropic entry (own registration function)', () => {
    expect(Object.keys(PROVIDER_ENV_MAP)).not.toContain('orion-anthropic');
  });

  it('no PROVIDER_ENV_MAP entry points at ANTHROPIC_API_KEY', () => {
    // Even under a renamed slug, mapping ANTHROPIC_API_KEY into Pi env-key
    // registration would re-open the 401 trap when the key is absent in
    // Credits mode.
    expect(Object.values(PROVIDER_ENV_MAP)).not.toContain('ANTHROPIC_API_KEY');
  });

  it('PI_PROVIDERS does NOT contain orion-anthropic (not user-selectable)', () => {
    expect(PI_PROVIDERS.has('orion-anthropic')).toBe(false);
  });
});
