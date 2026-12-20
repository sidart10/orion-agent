/**
 * Tests for buildSandboxAndEnv — sandbox/env sub-helper extracted from
 * handleQueryInternal in WFS-handler-decompose step 4.
 *
 * Coverage targets:
 *   - excludedCommands list shape (built-in 8 + user-CLI suffixes)
 *   - User-supplied options.sandbox override returned verbatim
 *   - autoMemoryDirectory branch: project-mode → userProjectDir/.orion/memory
 *                                vault-mode → ORION_VAULT_ROOT/orionHome
 *   - env strips Claude-Code chain vars (CLAUDECODE / CLAUDE_CODE_*)
 *   - additionalDirectories uses specific subdirs of ~ (NOT homedir())
 *   - filesystem.allowWrite covers ~/Desktop, ~/Documents, … and //tmp
 *
 * Process env hygiene per plan §5-T5: snapshot/restore in before/afterEach.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { buildSandboxAndEnv } from '../../../../src-tauri/sidecar/query/build-sandbox-and-env.mjs';

const HOME = homedir();

const baseCtx = {
  accessMode: 'sandboxed' as const,
  effectiveCwd: '/work/cwd',
  orionDir: '/Applications/Orion.app/Contents/Resources/orion',
  orionHome: join(HOME, 'Orion'),
  appDataDir: '/Library/Application Support/com.orion.butler',
  userProjectDir: null as string | null,
  sessionConfigDir: '/tmp/orion-session/conv_x',
  cliConfigPath: '/tmp/orion-cli-req_1.json',
  mediaCredsPath: '/tmp/orion-media-creds-req_1.json',
  enabledCliExclusions: [] as string[],
  userSandboxOverride: undefined,
};

let savedEnv: NodeJS.ProcessEnv;
beforeEach(() => {
  savedEnv = { ...process.env };
});
afterEach(() => {
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  Object.assign(process.env, savedEnv);
});

// ---------------------------------------------------------------------------
// 1. excludedCommands shape
// ---------------------------------------------------------------------------
describe('buildSandboxAndEnv (excludedCommands)', () => {
  it('does not exempt arbitrary shell strings from the sandbox', () => {
    const { settings, sandbox } = buildSandboxAndEnv(baseCtx);
    expect(settings.sandbox.excludedCommands).toEqual([]);
    expect((sandbox as { excludedCommands: string[] }).excludedCommands).toEqual([]);
  });

  it('ignores legacy enabledCliExclusions', () => {
    const { settings, sandbox } = buildSandboxAndEnv({
      ...baseCtx,
      enabledCliExclusions: ['my-cli:*', 'another:*'],
    });
    expect(settings.sandbox.excludedCommands).toEqual([]);
    expect((sandbox as { excludedCommands: string[] }).excludedCommands).toEqual(
      settings.sandbox.excludedCommands,
    );
  });
});

// ---------------------------------------------------------------------------
// 2. autoMemory directory branches
// ---------------------------------------------------------------------------
describe('buildSandboxAndEnv (autoMemoryDirectory)', () => {
  it('uses userProjectDir/.orion/memory when in project mode', () => {
    const { settings } = buildSandboxAndEnv({
      ...baseCtx,
      userProjectDir: '/Users/example/Orion/vaults/uid/Projects/foo',
    });
    expect(settings.autoMemoryDirectory).toBe(
      '/Users/example/Orion/vaults/uid/Projects/foo/.orion/memory',
    );
    expect(settings.autoMemoryEnabled).toBe(true);
  });

  it('uses ORION_VAULT_ROOT/.orion/memory when set in vault mode', () => {
    process.env.ORION_VAULT_ROOT = '/Users/example/Orion/vaults/uid';
    const { settings } = buildSandboxAndEnv(baseCtx);
    expect(settings.autoMemoryDirectory).toBe('/Users/example/Orion/vaults/uid/.orion/memory');
  });

  it('falls back to orionHome/.orion/memory when ORION_VAULT_ROOT is unset', () => {
    delete process.env.ORION_VAULT_ROOT;
    const { settings } = buildSandboxAndEnv({
      ...baseCtx,
      orionHome: '/Users/example/Orion',
    });
    expect(settings.autoMemoryDirectory).toBe('/Users/example/Orion/.orion/memory');
  });
});

// ---------------------------------------------------------------------------
// 3. env block — strips Claude-Code chain, sets Orion vars
// ---------------------------------------------------------------------------
describe('buildSandboxAndEnv (env)', () => {
  it('strips CLAUDECODE / CLAUDE_CODE_ENTRYPOINT / CLAUDE_CODE_SSE_PORT to undefined', () => {
    process.env.CLAUDECODE = '1';
    process.env.CLAUDE_CODE_ENTRYPOINT = 'cli';
    process.env.CLAUDE_CODE_SSE_PORT = '42';
    const { env } = buildSandboxAndEnv(baseCtx);
    expect(env.CLAUDECODE).toBeUndefined();
    expect(env.CLAUDE_CODE_ENTRYPOINT).toBeUndefined();
    expect(env.CLAUDE_CODE_SSE_PORT).toBeUndefined();
  });

  it('sets CLAUDE_CONFIG_DIR / ORION_CLI_CONFIG / ORION_MEDIA_CREDS from ctx', () => {
    const { env } = buildSandboxAndEnv(baseCtx);
    expect(env.CLAUDE_CONFIG_DIR).toBe('/tmp/orion-session/conv_x');
    expect(env.ORION_CLI_CONFIG).toBe('/tmp/orion-cli-req_1.json');
    expect(env.ORION_MEDIA_CREDS).toBe('/tmp/orion-media-creds-req_1.json');
    expect(env.ENABLE_TOOL_SEARCH).toBe('true');
    expect(env.ENABLE_CLAUDEAI_MCP_SERVERS).toBe('false');
  });

  it("sets ORION_SESSION_SCOPED='1' iff userProjectDir is set", () => {
    const a = buildSandboxAndEnv(baseCtx);
    expect(a.env.ORION_SESSION_SCOPED).toBe('');
    const b = buildSandboxAndEnv({ ...baseCtx, userProjectDir: '/p' });
    expect(b.env.ORION_SESSION_SCOPED).toBe('1');
  });
});

// ---------------------------------------------------------------------------
// 4. additionalDirectories — specific subdirs, NOT homedir()
// ---------------------------------------------------------------------------
describe('buildSandboxAndEnv (additionalDirectories)', () => {
  it('includes orionDir, optional appDataDir, ~/Library, ~/.local, ~/.cache, ~/Orion, ~/.agent-browser', () => {
    const { additionalDirectories } = buildSandboxAndEnv(baseCtx);
    expect(additionalDirectories).toEqual([
      baseCtx.orionDir,
      baseCtx.appDataDir,
      join(HOME, 'Library'),
      join(HOME, '.local'),
      join(HOME, '.cache'),
      join(HOME, 'Orion'),
      join(HOME, '.agent-browser'),
    ]);
  });

  it('omits appDataDir when null (offline-first / pre-app-data resolution)', () => {
    const { additionalDirectories } = buildSandboxAndEnv({
      ...baseCtx,
      appDataDir: null,
    });
    expect(additionalDirectories).not.toContain(null);
    expect(additionalDirectories[0]).toBe(baseCtx.orionDir);
    // After orionDir comes ~/Library (no appDataDir slot).
    expect(additionalDirectories[1]).toBe(join(HOME, 'Library'));
  });

  it('never includes bare homedir() — leaks ~/.claude/skills into the sandbox if it does', () => {
    const { additionalDirectories } = buildSandboxAndEnv(baseCtx);
    expect(additionalDirectories).not.toContain(HOME);
  });
});

// ---------------------------------------------------------------------------
// 5. sandbox object — default shape + user override passthrough
// ---------------------------------------------------------------------------
describe('buildSandboxAndEnv (sandbox object)', () => {
  it('default sandbox has the expected enabled flags + filesystem.allowWrite', () => {
    const { sandbox } = buildSandboxAndEnv(baseCtx);
    const s = sandbox as Record<string, unknown> & {
      filesystem: { allowWrite: string[] };
    };
    expect(s.enabled).toBe(true);
    expect(s.autoAllowBashIfSandboxed).toBe(true);
    expect(s.allowUnsandboxedCommands).toBe(false);
    expect((s.network as { allowLocalBinding: boolean }).allowLocalBinding).toBe(true);
    expect(s.filesystem.allowWrite).toContain('//tmp');
    expect(s.filesystem.allowWrite).toContain(join(HOME, 'Desktop'));
    expect(s.filesystem.allowWrite).toContain(join(HOME, 'Documents'));
    expect(s.filesystem.allowWrite).toContain(join(HOME, '.Trash'));
  });

  it('unrestricted retains only the mandatory credential sandbox floor', () => {
    const userOverride = { enabled: true, custom: 'legacy' };
    const { sandbox } = buildSandboxAndEnv({
      ...baseCtx,
      accessMode: 'unrestricted',
      userSandboxOverride: userOverride,
    } as Parameters<typeof buildSandboxAndEnv>[0] & { userSandboxOverride: unknown });
    expect(sandbox).toMatchObject({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      excludedCommands: [],
      credentials: { files: expect.arrayContaining([{ path: '.env', mode: 'deny' }]) },
    });
  });

  it('sandboxed ignores a legacy override that tries to disable containment', () => {
    const { sandbox } = buildSandboxAndEnv({
      ...baseCtx,
      userSandboxOverride: { enabled: false },
    } as Parameters<typeof buildSandboxAndEnv>[0] & { userSandboxOverride: unknown });
    expect((sandbox as { enabled: boolean }).enabled).toBe(true);
  });
});
