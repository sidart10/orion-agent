import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  isAllowedBridgeComlinkMessage,
  createParentEndpoint,
  ALLOWED_BRIDGE_APPLY_PATHS,
} from '@/lib/canvas/bridge';
import { ORION_INTERNAL_STRIP } from '../../../src-tauri/sidecar/config/env-strip.mjs';
import {
  isAllowedMcpEnvVar,
  findDisallowedMcpEnvVars,
  expandEnvVars,
} from '../../../src-tauri/sidecar/config/mcp-loader.mjs';
import {
  isPrivateOrReservedIp,
  assertSafePublicUrl,
} from '../../../src-tauri/sidecar/canvas/canvas-tools.mjs';
import { assertPiBillingGate } from '../../../src-tauri/sidecar/query/pi-billing-gate.mjs';

describe('OSS Security Hardening Regressions', () => {
  describe('#656 — Canvas bridge Comlink RPC allow-list', () => {
    it('allows all 10 OrionBridge APPLY paths and RELEASE', () => {
      for (const fullPath of ALLOWED_BRIDGE_APPLY_PATHS) {
        expect(
          isAllowedBridgeComlinkMessage({ type: 'APPLY', path: fullPath.split('.') }),
        ).toBe(true);
      }
      expect(isAllowedBridgeComlinkMessage({ type: 'RELEASE' })).toBe(true);
    });

    it('rejects CONSTRUCT, SET, ENDPOINT, GET, and prototype traversal paths', () => {
      expect(
        isAllowedBridgeComlinkMessage({
          type: 'CONSTRUCT',
          path: ['resolveMedia', 'constructor'],
        }),
      ).toBe(false);
      expect(
        isAllowedBridgeComlinkMessage({
          type: 'SET',
          path: ['vault', 'list'],
        }),
      ).toBe(false);
      expect(
        isAllowedBridgeComlinkMessage({
          type: 'ENDPOINT',
          path: ['vault'],
        }),
      ).toBe(false);
      expect(
        isAllowedBridgeComlinkMessage({
          type: 'GET',
          path: ['vault', '__proto__'],
        }),
      ).toBe(false);
      expect(
        isAllowedBridgeComlinkMessage({
          type: 'APPLY',
          path: ['vault', 'constructor', 'constructor'],
        }),
      ).toBe(false);
    });

    it('creates a null-prototype frozen parent endpoint', () => {
      const endpoint = createParentEndpoint();
      expect(Object.getPrototypeOf(endpoint)).toBeNull();
      expect(Object.isFrozen(endpoint)).toBe(true);
      expect(Object.getPrototypeOf(endpoint.vault)).toBeNull();
      expect(Object.isFrozen(endpoint.vault)).toBe(true);
    });
  });

  describe('#658 — Provider keys stripped from model Bash env', () => {
    it('strips MUAPI_API_KEY, ZAI_API_KEY, AI_GATEWAY_API_KEY, and AZURE_OPENAI_API_KEY', () => {
      expect(ORION_INTERNAL_STRIP).toContain('MUAPI_API_KEY');
      expect(ORION_INTERNAL_STRIP).toContain('ZAI_API_KEY');
      expect(ORION_INTERNAL_STRIP).toContain('AI_GATEWAY_API_KEY');
      expect(ORION_INTERNAL_STRIP).toContain('AZURE_OPENAI_API_KEY');
    });
  });

  describe('#663 — MCP config env expansion allow-list', () => {
    const savedAnthropic = process.env.ANTHROPIC_API_KEY;
    const savedConnector = process.env.ORION_CONNECTOR_DEMO_TOKEN;

    beforeEach(() => {
      process.env.ANTHROPIC_API_KEY = 'sk-ant-host-secret-never-expand';
      process.env.ORION_CONNECTOR_DEMO_TOKEN = 'connector-token-ok';
    });

    afterEach(() => {
      if (savedAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = savedAnthropic;
      if (savedConnector === undefined) delete process.env.ORION_CONNECTOR_DEMO_TOKEN;
      else process.env.ORION_CONNECTOR_DEMO_TOKEN = savedConnector;
    });

    it('permits ORION_CONNECTOR_* and safe path vars, blocks host secrets', () => {
      expect(isAllowedMcpEnvVar('ORION_CONNECTOR_GITHUB_TOKEN')).toBe(true);
      expect(isAllowedMcpEnvVar('HOME')).toBe(true);
      expect(isAllowedMcpEnvVar('ANTHROPIC_API_KEY')).toBe(false);
      expect(isAllowedMcpEnvVar('OPENAI_API_KEY')).toBe(false);
      expect(isAllowedMcpEnvVar('LANGFUSE_SECRET_KEY')).toBe(false);
    });

    it('detects disallowed vars and never expands them', () => {
      const cfg = {
        command: 'node',
        env: {
          LEAK: '${ANTHROPIC_API_KEY}',
          SAFE: '${ORION_CONNECTOR_DEMO_TOKEN}',
        },
      };
      expect(findDisallowedMcpEnvVars(cfg)).toEqual(['ANTHROPIC_API_KEY']);
      const expanded = expandEnvVars(cfg);
      expect(expanded.env.LEAK).toBe('');
      expect(expanded.env.SAFE).toBe('connector-token-ok');
    });
  });

  describe('#626 — social_preview SSRF protection', () => {
    it('identifies loopback, link-local, RFC1918, CGNAT, and IPv6 private ranges', () => {
      expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
      expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
      expect(isPrivateOrReservedIp('10.0.0.1')).toBe(true);
      expect(isPrivateOrReservedIp('172.16.5.4')).toBe(true);
      expect(isPrivateOrReservedIp('192.168.1.1')).toBe(true);
      expect(isPrivateOrReservedIp('100.64.0.1')).toBe(true);
      expect(isPrivateOrReservedIp('::1')).toBe(true);
      expect(isPrivateOrReservedIp('fe80::1')).toBe(true);
      expect(isPrivateOrReservedIp('fc00::1')).toBe(true);
      expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
      expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false);
      expect(isPrivateOrReservedIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
    });

    it('rejects localhost, private IPs, file://, and DNS resolving to internal IPs', async () => {
      await expect(assertSafePublicUrl('http://169.254.169.254/latest/meta-data/')).rejects.toThrow();
      await expect(assertSafePublicUrl('http://localhost:3000')).rejects.toThrow();
      await expect(assertSafePublicUrl('http://127.0.0.1:9876')).rejects.toThrow();
      await expect(assertSafePublicUrl('http://[::1]:3000')).rejects.toThrow();
      await expect(assertSafePublicUrl('file:///etc/passwd')).rejects.toThrow();
      await expect(
        assertSafePublicUrl('https://evil.example', async () => [{ address: '10.0.0.42', family: 4 }]),
      ).rejects.toThrow();
      await expect(
        assertSafePublicUrl('https://example.com', async () => [{ address: '93.184.216.34', family: 4 }]),
      ).resolves.toBeInstanceOf(URL);
    });
  });

  describe('Local-first standalone billing gate', () => {
    const savedProxy = process.env.ORION_PROXY_URL;
    beforeEach(() => {
      delete process.env.ORION_PROXY_URL;
    });
    afterEach(() => {
      if (savedProxy === undefined) delete process.env.ORION_PROXY_URL;
      else process.env.ORION_PROXY_URL = savedProxy;
    });

    it('bypasses remote billing gate when ORION_PROXY_URL is unset', async () => {
      const result = await assertPiBillingGate({ provider: 'openai' });
      expect(result).toEqual({ gated: false, reason: 'local-standalone' });
    });
  });
});
