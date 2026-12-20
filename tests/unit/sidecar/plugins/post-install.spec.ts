/**
 * Post-Install Runner Tests
 *
 * Tests for src-tauri/sidecar/plugins/post-install.mjs
 * Verifies auto-detection, env allowlist security, and execution guardrails.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import {
  detectPostInstall,
  buildPostInstallEnv,
  runPostInstall,
} from '../../../../src-tauri/sidecar/plugins/post-install.mjs';

// =============================================================================
// detectPostInstall
// =============================================================================

describe('detectPostInstall', () => {
  it('should detect package.json and return npm install command', () => {
    const result = detectPostInstall('/fake/plugin', {
      existsSync: (p: string) => p === '/fake/plugin/package.json',
    });
    expect(result).not.toBeNull();
    // T-transitive: the auto-detected npm path must disable lifecycle scripts.
    expect(result!.command).toBe('npm install --production --ignore-scripts');
    expect(result!.command).toContain('--ignore-scripts');
    expect(result!.description).toContain('npm');
  });

  it('should detect requirements.txt and return uv pip install command', () => {
    const result = detectPostInstall('/fake/plugin', {
      existsSync: (p: string) => p === '/fake/plugin/requirements.txt',
    });
    expect(result).not.toBeNull();
    expect(result!.command).toBe('uv pip install -r requirements.txt');
    expect(result!.description).toContain('Python');
  });

  it('should detect pyproject.toml and return uv pip install command', () => {
    const result = detectPostInstall('/fake/plugin', {
      existsSync: (p: string) => p === '/fake/plugin/pyproject.toml',
    });
    expect(result).not.toBeNull();
    expect(result!.command).toBe('uv pip install .');
    expect(result!.description).toContain('Python');
  });

  it('should return null for empty directory (no dependency files)', () => {
    const result = detectPostInstall('/fake/plugin', {
      existsSync: () => false,
    });
    expect(result).toBeNull();
  });

  it('should prioritize package.json over requirements.txt', () => {
    // If both exist, package.json wins (checked first)
    const result = detectPostInstall('/fake/plugin', {
      existsSync: () => true, // all files "exist"
    });
    expect(result).not.toBeNull();
    expect(result!.command).toBe('npm install --production --ignore-scripts');
  });
});

// =============================================================================
// buildPostInstallEnv
// =============================================================================

describe('buildPostInstallEnv', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    // Save and replace process.env with a controlled copy.
    // Cast to avoid ProcessEnv requiring NODE_ENV -- we intentionally omit it
    // to test that only allowlisted vars pass through.
    process.env = {
      PATH: '/usr/bin:/bin',
      HOME: '/Users/test',
      TMPDIR: '/tmp',
      UV_CACHE_DIR: '/cache/uv',
      UV_PYTHON_INSTALL_DIR: '/cache/python',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'en_US.UTF-8',
      // Sensitive vars that MUST NOT leak:
      ANTHROPIC_API_KEY: 'sk-ant-secret',
      ANTHROPIC_BASE_URL: 'https://proxy.example.com',
      ANTHROPIC_AUTH_TOKEN: 'auth-token-secret',
      LANGFUSE_PUBLIC_KEY: 'lf-pk-secret',
      LANGFUSE_SECRET_KEY: 'lf-sk-secret',
      OPENAI_API_KEY: 'openai-secret',
      GOOGLE_API_KEY: 'google-secret',
      ORION_PROXY_URL: 'https://proxy.orion.com',
      AWS_SECRET_ACCESS_KEY: 'aws-secret',
      DATABASE_URL: 'postgres://secret',
      npm_config_registry: 'https://registry.npmjs.org/',
    } as unknown as NodeJS.ProcessEnv;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('should include allowlisted PATH', () => {
    const env = buildPostInstallEnv();
    expect(env.PATH).toBe('/usr/bin:/bin');
  });

  it('should include allowlisted HOME', () => {
    const env = buildPostInstallEnv();
    expect(env.HOME).toBe('/Users/test');
  });

  it('should include allowlisted TMPDIR', () => {
    const env = buildPostInstallEnv();
    expect(env.TMPDIR).toBe('/tmp');
  });

  it('should include allowlisted UV_CACHE_DIR', () => {
    const env = buildPostInstallEnv();
    expect(env.UV_CACHE_DIR).toBe('/cache/uv');
  });

  it('should include allowlisted UV_PYTHON_INSTALL_DIR', () => {
    const env = buildPostInstallEnv();
    expect(env.UV_PYTHON_INSTALL_DIR).toBe('/cache/python');
  });

  it('should include allowlisted LANG', () => {
    const env = buildPostInstallEnv();
    expect(env.LANG).toBe('en_US.UTF-8');
  });

  it('should include allowlisted LC_ALL', () => {
    const env = buildPostInstallEnv();
    expect(env.LC_ALL).toBe('en_US.UTF-8');
  });

  it('should NOT include ANTHROPIC_API_KEY', () => {
    const env = buildPostInstallEnv();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it('should NOT include ANTHROPIC_BASE_URL', () => {
    const env = buildPostInstallEnv();
    expect(env.ANTHROPIC_BASE_URL).toBeUndefined();
  });

  it('should NOT include ANTHROPIC_AUTH_TOKEN', () => {
    const env = buildPostInstallEnv();
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
  });

  it('should NOT include LANGFUSE keys', () => {
    const env = buildPostInstallEnv();
    expect(env.LANGFUSE_PUBLIC_KEY).toBeUndefined();
    expect(env.LANGFUSE_SECRET_KEY).toBeUndefined();
  });

  it('should NOT include OPENAI_API_KEY', () => {
    const env = buildPostInstallEnv();
    expect(env.OPENAI_API_KEY).toBeUndefined();
  });

  it('should NOT include GOOGLE_API_KEY', () => {
    const env = buildPostInstallEnv();
    expect(env.GOOGLE_API_KEY).toBeUndefined();
  });

  it('should NOT include AWS_SECRET_ACCESS_KEY', () => {
    const env = buildPostInstallEnv();
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
  });

  it('should NOT include DATABASE_URL', () => {
    const env = buildPostInstallEnv();
    expect(env.DATABASE_URL).toBeUndefined();
  });

  it('should NOT include ORION_PROXY_URL', () => {
    const env = buildPostInstallEnv();
    expect(env.ORION_PROXY_URL).toBeUndefined();
  });

  it('should only contain allowlisted keys (no extras)', () => {
    const env = buildPostInstallEnv();
    const allowedKeys = ['PATH', 'HOME', 'TMPDIR', 'UV_CACHE_DIR', 'UV_PYTHON_INSTALL_DIR', 'LANG', 'LC_ALL'];
    for (const key of Object.keys(env)) {
      expect(allowedKeys).toContain(key);
    }
  });

  it('should provide fallback HOME when missing from env', () => {
    delete process.env.HOME;
    const env = buildPostInstallEnv();
    // Should use os.homedir() fallback
    expect(env.HOME).toBeDefined();
    expect(typeof env.HOME).toBe('string');
    expect(env.HOME.length).toBeGreaterThan(0);
  });

  it('should provide fallback TMPDIR when missing from env', () => {
    delete process.env.TMPDIR;
    const env = buildPostInstallEnv();
    // Should use os.tmpdir() fallback
    expect(env.TMPDIR).toBeDefined();
    expect(typeof env.TMPDIR).toBe('string');
    expect(env.TMPDIR.length).toBeGreaterThan(0);
  });
});

// =============================================================================
// runPostInstall
// =============================================================================

describe('runPostInstall', () => {
  it('should return success when command succeeds', () => {
    const mockExecSync = vi.fn().mockReturnValue('install complete\n');
    const log = vi.fn();

    const result = runPostInstall('/fake/plugin', 'echo hello', {
      log,
      timeout: 5000,
      execSync: mockExecSync,
      buildEnv: () => ({ PATH: '/usr/bin', HOME: '/tmp' }),
    });

    expect(result.success).toBe(true);
    expect(result.output).toContain('install complete');
    expect(result.error).toBeUndefined();
  });

  it('should pass cwd as plugin directory', () => {
    const mockExecSync = vi.fn().mockReturnValue('');
    const log = vi.fn();

    runPostInstall('/my/plugin/dir', 'npm install', {
      log,
      execSync: mockExecSync,
      buildEnv: () => ({ PATH: '/usr/bin' }),
    });

    expect(mockExecSync).toHaveBeenCalledWith(
      'npm install',
      expect.objectContaining({ cwd: '/my/plugin/dir' }),
    );
  });

  it('should use stripped environment from buildPostInstallEnv', () => {
    const strippedEnv = { PATH: '/usr/bin', HOME: '/safe' };
    const mockExecSync = vi.fn().mockReturnValue('');
    const log = vi.fn();

    runPostInstall('/fake/plugin', 'npm install', {
      log,
      execSync: mockExecSync,
      buildEnv: () => strippedEnv,
    });

    expect(mockExecSync).toHaveBeenCalledWith(
      'npm install',
      expect.objectContaining({ env: strippedEnv }),
    );
  });

  it('should pass timeout to execSync', () => {
    const mockExecSync = vi.fn().mockReturnValue('');
    const log = vi.fn();

    runPostInstall('/fake/plugin', 'npm install', {
      log,
      timeout: 60000,
      execSync: mockExecSync,
      buildEnv: () => ({}),
    });

    expect(mockExecSync).toHaveBeenCalledWith(
      'npm install',
      expect.objectContaining({ timeout: 60000 }),
    );
  });

  it('should default timeout to 120000ms', () => {
    const mockExecSync = vi.fn().mockReturnValue('');
    const log = vi.fn();

    runPostInstall('/fake/plugin', 'npm install', {
      log,
      execSync: mockExecSync,
      buildEnv: () => ({}),
    });

    expect(mockExecSync).toHaveBeenCalledWith(
      'npm install',
      expect.objectContaining({ timeout: 120_000 }),
    );
  });

  it('should return failure on command error', () => {
    const error = new Error('command failed');
    (error as any).stderr = 'npm ERR! missing package.json';
    const mockExecSync = vi.fn().mockImplementation(() => { throw error; });
    const log = vi.fn();

    const result = runPostInstall('/fake/plugin', 'npm install', {
      log,
      execSync: mockExecSync,
      buildEnv: () => ({}),
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('npm ERR!');
    expect(result.output).toBeUndefined();
  });

  it('should truncate long output to 2000 chars', () => {
    const longOutput = 'x'.repeat(5000);
    const mockExecSync = vi.fn().mockReturnValue(longOutput);
    const log = vi.fn();

    const result = runPostInstall('/fake/plugin', 'npm install', {
      log,
      execSync: mockExecSync,
      buildEnv: () => ({}),
    });

    expect(result.success).toBe(true);
    expect(result.output!.length).toBeLessThanOrEqual(2000);
  });

  it('should truncate long error to 2000 chars', () => {
    const longError = 'E'.repeat(5000);
    const error = new Error('fail');
    (error as any).stderr = longError;
    const mockExecSync = vi.fn().mockImplementation(() => { throw error; });
    const log = vi.fn();

    const result = runPostInstall('/fake/plugin', 'npm install', {
      log,
      execSync: mockExecSync,
      buildEnv: () => ({}),
    });

    expect(result.success).toBe(false);
    expect(result.error!.length).toBeLessThanOrEqual(2000);
  });

  it('should log the command being run', () => {
    const mockExecSync = vi.fn().mockReturnValue('');
    const log = vi.fn();

    runPostInstall('/fake/plugin', 'npm install --production', {
      log,
      execSync: mockExecSync,
      buildEnv: () => ({}),
    });

    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('npm install --production'),
    );
  });

  it('should handle error without stderr (fallback to message)', () => {
    const error = new Error('ETIMEDOUT');
    const mockExecSync = vi.fn().mockImplementation(() => { throw error; });
    const log = vi.fn();

    const result = runPostInstall('/fake/plugin', 'npm install', {
      log,
      execSync: mockExecSync,
      buildEnv: () => ({}),
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('ETIMEDOUT');
  });
});

// =============================================================================
// Schema Integration — postInstall field
// =============================================================================

describe('PluginManifestSchema postInstall field', () => {
  // Import schema to verify the field was added
  let PluginManifestSchema: any;

  beforeEach(async () => {
    const schemas = await import('../../../../src-tauri/sidecar/plugins/schemas.mjs');
    PluginManifestSchema = schemas.PluginManifestSchema;
  });

  it('should accept manifest without postInstall (optional)', () => {
    const result = PluginManifestSchema.safeParse({
      name: 'test-plugin',
      description: 'A test plugin',
    });
    expect(result.success).toBe(true);
  });

  it('should accept manifest with postInstall command', () => {
    const result = PluginManifestSchema.safeParse({
      name: 'test-plugin',
      description: 'A test plugin',
      postInstall: {
        command: 'npm install --production',
      },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.postInstall.command).toBe('npm install --production');
    }
  });

  it('should accept manifest with postInstall command and cwd', () => {
    const result = PluginManifestSchema.safeParse({
      name: 'test-plugin',
      description: 'A test plugin',
      postInstall: {
        command: 'pip install -r requirements.txt',
        cwd: 'python/',
      },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.postInstall.cwd).toBe('python/');
    }
  });

  it('should reject postInstall without command', () => {
    const result = PluginManifestSchema.safeParse({
      name: 'test-plugin',
      description: 'A test plugin',
      postInstall: {
        cwd: 'python/',
      },
    });
    expect(result.success).toBe(false);
  });

  it('should make postInstall.cwd optional', () => {
    const result = PluginManifestSchema.safeParse({
      name: 'test-plugin',
      description: 'A test plugin',
      postInstall: {
        command: 'npm install',
      },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.postInstall.cwd).toBeUndefined();
    }
  });
});
