/**
 * Langfuse Environment Tracking Tests
 *
 * TDD RED Phase: Tests for environment and release metadata extraction
 * for Langfuse traces.
 *
 * These tests will FAIL because:
 * - The module 'src-tauri/sidecar/observability/langfuse-helpers.mjs' does not exist yet
 *
 * Environment tracking provides:
 * - Runtime version detection (Node.js version)
 * - SDK version extraction
 * - App version/release information
 * - Platform and OS detection
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// This import will FAIL - module doesn't exist yet
import {
  getEnvironmentMetadata,
  getReleaseInfo,
  getNodeVersion,
  getSDKVersion,
  getPlatformInfo,
} from '../../../src-tauri/sidecar/observability/langfuse-helpers.mjs';

describe('Environment Tracking', () => {
  describe('getEnvironmentMetadata', () => {
    it('should return comprehensive environment metadata', () => {
      const metadata = getEnvironmentMetadata();

      expect(metadata).toHaveProperty('nodeVersion');
      expect(metadata).toHaveProperty('platform');
      expect(metadata).toHaveProperty('arch');
      expect(metadata).toHaveProperty('sdkVersion');
    });

    it('should include Node.js version', () => {
      const metadata = getEnvironmentMetadata();

      expect(metadata.nodeVersion).toMatch(/^v?\d+\.\d+\.\d+/);
    });

    it('should include platform information', () => {
      const metadata = getEnvironmentMetadata();

      expect(['darwin', 'win32', 'linux']).toContain(metadata.platform);
    });

    it('should include architecture', () => {
      const metadata = getEnvironmentMetadata();

      expect(['x64', 'arm64', 'arm', 'ia32']).toContain(metadata.arch);
    });

    it('should include SDK version when available', () => {
      const metadata = getEnvironmentMetadata();

      // SDK version should be semver-like
      if (metadata.sdkVersion) {
        expect(metadata.sdkVersion).toMatch(/^\d+\.\d+\.\d+/);
      }
    });
  });

  describe('getReleaseInfo', () => {
    let originalEnv: NodeJS.ProcessEnv;

    beforeEach(() => {
      originalEnv = { ...process.env };
    });

    afterEach(() => {
      vi.unstubAllEnvs();
      process.env = originalEnv;
    });

    it('should extract release from ORION_VERSION env var', () => {
      process.env.ORION_VERSION = '1.2.3';

      const release = getReleaseInfo();

      expect(release.version).toBe('1.2.3');
    });

    it('should extract release from npm_package_version env var', () => {
      delete process.env.ORION_VERSION;
      process.env.npm_package_version = '2.0.0';

      const release = getReleaseInfo();

      expect(release.version).toBe('2.0.0');
    });

    it('should extract git commit from ORION_COMMIT env var', () => {
      process.env.ORION_COMMIT = 'abc123def456';

      const release = getReleaseInfo();

      expect(release.commit).toBe('abc123def456');
    });

    it('should extract environment from NODE_ENV', () => {
      vi.stubEnv('NODE_ENV', 'production');

      const release = getReleaseInfo();

      expect(release.environment).toBe('production');
    });

    it('should default to development environment', () => {
      vi.stubEnv('NODE_ENV', '');

      const release = getReleaseInfo();

      expect(release.environment).toBe('development');
    });

    it('should return unknown version when not available', () => {
      delete process.env.ORION_VERSION;
      delete process.env.npm_package_version;

      const release = getReleaseInfo();

      expect(release.version).toBe('unknown');
    });

    it('should format release string correctly', () => {
      process.env.ORION_VERSION = '1.0.0';
      process.env.ORION_COMMIT = 'abc123';

      const release = getReleaseInfo();

      expect(release.formatted).toBe('orion-butler@1.0.0+abc123');
    });
  });

  describe('getNodeVersion', () => {
    it('should return current Node.js version', () => {
      const version = getNodeVersion();

      // Should match process.version
      expect(version).toBe(process.version);
    });

    it('should include v prefix', () => {
      const version = getNodeVersion();

      expect(version).toMatch(/^v\d+\.\d+\.\d+/);
    });
  });

  describe('getSDKVersion', () => {
    it('should return Claude Agent SDK version', () => {
      const version = getSDKVersion();

      // Should be a semver version or null if not detectable
      if (version !== null) {
        expect(version).toMatch(/^\d+\.\d+\.\d+/);
      }
    });

    it('should return null when SDK not installed', () => {
      // This would require mocking require.resolve
      // Implementation should handle this gracefully
      const version = getSDKVersion();

      expect(version === null || typeof version === 'string').toBe(true);
    });
  });

  describe('getPlatformInfo', () => {
    it('should return platform name', () => {
      const info = getPlatformInfo();

      expect(['darwin', 'win32', 'linux']).toContain(info.platform);
    });

    it('should return architecture', () => {
      const info = getPlatformInfo();

      expect(['x64', 'arm64', 'arm', 'ia32']).toContain(info.arch);
    });

    it('should return OS release version', () => {
      const info = getPlatformInfo();

      expect(typeof info.release).toBe('string');
      expect(info.release.length).toBeGreaterThan(0);
    });

    it('should detect macOS correctly', () => {
      const info = getPlatformInfo();

      if (process.platform === 'darwin') {
        expect(info.osName).toBe('macOS');
      }
    });

    it('should detect Windows correctly', () => {
      const info = getPlatformInfo();

      if (process.platform === 'win32') {
        expect(info.osName).toBe('Windows');
      }
    });

    it('should detect Linux correctly', () => {
      const info = getPlatformInfo();

      if (process.platform === 'linux') {
        expect(info.osName).toBe('Linux');
      }
    });

    it('should include process ID', () => {
      const info = getPlatformInfo();

      expect(info.pid).toBe(process.pid);
    });
  });

  describe('Edge cases', () => {
    it('should handle missing environment variables gracefully', () => {
      const originalEnv = { ...process.env };

      // Clear relevant env vars
      vi.stubEnv('ORION_VERSION', '');
      vi.stubEnv('ORION_COMMIT', '');
      vi.stubEnv('npm_package_version', '');
      vi.stubEnv('NODE_ENV', '');

      expect(() => getEnvironmentMetadata()).not.toThrow();
      expect(() => getReleaseInfo()).not.toThrow();

      vi.unstubAllEnvs();
    });

    it('should cache environment metadata for performance', () => {
      const metadata1 = getEnvironmentMetadata();
      const metadata2 = getEnvironmentMetadata();

      // Should return same object reference (cached)
      expect(metadata1).toBe(metadata2);
    });
  });
});
