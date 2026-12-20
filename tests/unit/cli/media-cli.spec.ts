/**
 * Tests for orion media CLI backend (Phase 6 — Node.js rewrite)
 *
 * Covers:
 * - media-runner.mjs: runMediaCommand() credential reading, dispatch, usage reporting
 * - commands/media.mjs: run() routing, extractPaths(), static list commands, error handling
 * - handler.mjs: media credential file write/cleanup (verified via file content, not unit test)
 * - orion-cli.mjs: media group registration
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { writeFileSync, unlinkSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

// ============================================================
// Helper: create a constructable mock class
// ============================================================

/**
 * Creates a mock class that can be used with `new`. Vitest's `vi.fn().mockImplementation`
 * with arrow functions is not constructable. This helper uses a real function constructor.
 */
function createMockClass(instanceMethods: Record<string, ReturnType<typeof vi.fn>>) {
  const MockClass = vi.fn(function (this: Record<string, unknown>) {
    Object.assign(this, instanceMethods);
  });
  return MockClass;
}

// ============================================================
// media-runner: runMediaCommand
// ============================================================

describe('media-runner (runMediaCommand)', () => {
  const RUNNER_PATH = '../../../src-tauri/sidecar/cli/lib/media-runner.mjs';
  let tmpFiles: string[] = [];

  beforeEach(() => {
    vi.resetModules();
    tmpFiles = [];
  });

  afterEach(async () => {
    // Allow fire-and-forget promises (usage reporting) to settle
    await new Promise(r => setTimeout(r, 20));
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete process.env.ORION_MEDIA_CREDS;
    delete process.env.ORION_CLI_CONFIG;
    for (const f of tmpFiles) {
      try { unlinkSync(f); } catch { /* ok */ }
    }
  });

  /**
   * Helper to set up valid temp credential file.
   * Tracks the file for automatic cleanup in afterEach.
   */
  function setupCreds(suffix: string) {
    const tmpFile = join(tmpdir(), `test-creds-${suffix}-${Date.now()}.json`);
    writeFileSync(tmpFile, JSON.stringify({ proxyUrl: 'https://proxy.test', deviceId: 'dev-123' }));
    process.env.ORION_MEDIA_CREDS = tmpFile;
    tmpFiles.push(tmpFile);
    return { tmpFile, cleanup: () => { try { unlinkSync(tmpFile); } catch { /* ok */ } } };
  }

  /**
   * Helper to mock all three client modules with the given mock classes.
   */
  function mockClients(overrides: {
    ImageClient?: ReturnType<typeof vi.fn>;
    VideoClient?: ReturnType<typeof vi.fn>;
    CaptionClient?: ReturnType<typeof vi.fn>;
  } = {}) {
    vi.doMock('../../../src-tauri/sidecar/cli/lib/image-client.mjs', () => ({
      ImageClient: overrides.ImageClient ?? vi.fn(),
    }));
    vi.doMock('../../../src-tauri/sidecar/cli/lib/video-client.mjs', () => ({
      VideoClient: overrides.VideoClient ?? vi.fn(),
    }));
    vi.doMock('../../../src-tauri/sidecar/cli/lib/caption-client.mjs', () => ({
      CaptionClient: overrides.CaptionClient ?? vi.fn(),
    }));
  }

  it('throws when ORION_MEDIA_CREDS is not set', async () => {
    delete process.env.ORION_MEDIA_CREDS;
    mockClients();

    const { runMediaCommand } = await import(RUNNER_PATH);

    await expect(runMediaCommand('image', 'generate', { prompt: 'test' }))
      .rejects.toThrow('ORION_MEDIA_CREDS not set');
  });

  it('throws when credential file is missing/unreadable', async () => {
    process.env.ORION_MEDIA_CREDS = '/nonexistent/creds-12345.json';
    mockClients();

    const { runMediaCommand } = await import(RUNNER_PATH);

    await expect(runMediaCommand('image', 'generate', { prompt: 'test' }))
      .rejects.toThrow('Failed to read media credentials');
  });

  it('throws when proxyUrl or deviceId is missing from creds', async () => {
    const tmpFile = join(tmpdir(), `test-creds-empty-${Date.now()}.json`);
    writeFileSync(tmpFile, JSON.stringify({ proxyUrl: '', deviceId: '' }));
    process.env.ORION_MEDIA_CREDS = tmpFile;

    mockClients();

    const { runMediaCommand } = await import(RUNNER_PATH);

    try {
      await expect(runMediaCommand('image', 'generate', { prompt: 'test' }))
        .rejects.toThrow('proxyUrl or deviceId missing');
    } finally {
      try { unlinkSync(tmpFile); } catch { /* ok */ }
    }
  });

  it('dispatches image/generate to ImageClient.generateImage()', async () => {
    setupCreds('img');

    const mockGenerateImage = vi.fn().mockResolvedValue({
      success: true,
      image_path: '/fake/output.png',
      metadata: { model: 'gemini-3-pro-image-preview' },
    });

    mockClients({
      ImageClient: createMockClass({
        generateImage: mockGenerateImage,
        generateImages: vi.fn(),
      }),
    });

    // Stub fetch for usage reporting (fire-and-forget)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));

    const { runMediaCommand } = await import(RUNNER_PATH);
    const result = await runMediaCommand('image', 'generate', { prompt: 'a cat' });

    expect(result.success).toBe(true);
    expect(result.image_path).toBe('/fake/output.png');
    expect(mockGenerateImage).toHaveBeenCalledWith('a cat', expect.objectContaining({}));
  });

  it('dispatches video/generate to VideoClient.generateVideo()', async () => {
    setupCreds('vid');

    const mockGenerateVideo = vi.fn().mockResolvedValue({
      success: true,
      video_path: '/fake/output.mp4',
      metadata: { model: 'veo-3.1-generate-preview', duration: 8 },
    });

    mockClients({
      VideoClient: createMockClass({
        generateVideo: mockGenerateVideo,
      }),
    });

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));

    const { runMediaCommand } = await import(RUNNER_PATH);
    const result = await runMediaCommand('video', 'generate', { prompt: 'a sunset' });

    expect(result.success).toBe(true);
    expect(result.video_path).toBe('/fake/output.mp4');
    expect(mockGenerateVideo).toHaveBeenCalledWith('a sunset', expect.objectContaining({}));
  });


  it('uses generateImages (batch) when count > 1', async () => {
    setupCreds('batch');

    const mockGenerateImages = vi.fn().mockResolvedValue({
      success: true,
      images: ['/fake/1.png', '/fake/2.png', '/fake/3.png'],
      results: [
        { image_path: '/fake/1.png', metadata: { model: 'gemini-3-pro-image-preview' } },
        { image_path: '/fake/2.png', metadata: { model: 'gemini-3-pro-image-preview' } },
        { image_path: '/fake/3.png', metadata: { model: 'gemini-3-pro-image-preview' } },
      ],
      count_requested: 3,
      count_generated: 3,
    });

    mockClients({
      ImageClient: createMockClass({
        generateImage: vi.fn(),
        generateImages: mockGenerateImages,
      }),
    });

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));

    const { runMediaCommand } = await import(RUNNER_PATH);
    const result = await runMediaCommand('image', 'generate', { prompt: 'cats', count: '3' });

    expect(result.success).toBe(true);
    expect(result.images).toHaveLength(3);
    expect(mockGenerateImages).toHaveBeenCalledWith('cats', expect.objectContaining({ count: 3 }));
  });

  it('reports usage on success (fire-and-forget)', async () => {
    setupCreds('usage');

    const mockGenerateImage = vi.fn().mockResolvedValue({
      success: true,
      image_path: '/fake/output.png',
      metadata: { model: 'gemini-3-pro-image-preview' },
    });

    mockClients({
      ImageClient: createMockClass({
        generateImage: mockGenerateImage,
        generateImages: vi.fn(),
      }),
    });

    const fetchSpy = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchSpy);

    const { runMediaCommand } = await import(RUNNER_PATH);
    const result = await runMediaCommand('image', 'generate', { prompt: 'test' });
    expect(result.success).toBe(true);

    // Usage reporting is fire-and-forget, give it a tick
    await new Promise(r => setTimeout(r, 50));
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/usage/report'),
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'Authorization': 'Bearer dev-123',
        }),
      }),
    );

    // Verify payload matches UsageReportPayload schema
    const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
    expect(body).toMatchObject({
      deviceId: 'dev-123',
      provider: 'google',
      inputTokens: 0,
      outputTokens: 0,
      mediaType: 'image',
      mediaCount: 1,
    });
  });

  it('throws for unknown media type', async () => {
    setupCreds('unk');

    mockClients({
      ImageClient: createMockClass({}),
      VideoClient: createMockClass({}),
      CaptionClient: createMockClass({}),
    });

    const { runMediaCommand } = await import(RUNNER_PATH);

    await expect(runMediaCommand('audio', 'generate', { prompt: 'test' }))
      .rejects.toThrow('Unknown media type');
  });
});

// ============================================================
// commands/media.mjs: routing and output
// ============================================================

describe('media command routing', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows help when no args given', async () => {
    const writes: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => {
      writes.push(String(s));
      return true;
    });

    vi.doMock('../../../src-tauri/sidecar/cli/lib/media-runner.mjs', () => ({
      runMediaCommand: vi.fn(),
    }));

    const { run } = await import(
      '../../../src-tauri/sidecar/cli/commands/media.mjs'
    );

    await run({ args: [], flags: {} });
    const output = writes.join('');
    expect(output).toContain('Usage: orion media');
    expect(output).toContain('image');
    expect(output).toContain('video');
    expect(output).toContain('music');
  });

  it('shows help when --help flag is set', async () => {
    const writes: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => {
      writes.push(String(s));
      return true;
    });

    vi.doMock('../../../src-tauri/sidecar/cli/lib/media-runner.mjs', () => ({
      runMediaCommand: vi.fn(),
    }));

    const { run } = await import(
      '../../../src-tauri/sidecar/cli/commands/media.mjs'
    );

    await run({ args: [], flags: { help: true } });
    const output = writes.join('');
    expect(output).toContain('Usage: orion media');
  });

  it('returns error for unknown media type/command', async () => {
    const writes: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((s) => {
      writes.push(String(s));
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);

    vi.doMock('../../../src-tauri/sidecar/cli/lib/media-runner.mjs', () => ({
      runMediaCommand: vi.fn(),
    }));

    const { run } = await import(
      '../../../src-tauri/sidecar/cli/commands/media.mjs'
    );

    await run({ args: ['image', 'nonexistent'], flags: {} });
    const output = writes.join('');
    expect(output).toContain('Unknown media command');
  });

  it('routes image/generate -> runMediaCommand("image", "generate", flags)', async () => {
    const mockRunner = vi.fn().mockResolvedValue({
      success: true,
      image_path: '/fake/output.png',
      metadata: { model: 'gemini-3-pro-image-preview' },
    });

    vi.doMock('../../../src-tauri/sidecar/cli/lib/media-runner.mjs', () => ({
      runMediaCommand: mockRunner,
    }));

    const writes: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => {
      writes.push(String(s));
      return true;
    });

    const { run } = await import(
      '../../../src-tauri/sidecar/cli/commands/media.mjs'
    );

    await run({
      args: ['image', 'generate'],
      flags: { prompt: 'a cat', model: 'pro', json: true },
    });

    // Verify dispatch to runMediaCommand with correct args (NOT a script filename)
    expect(mockRunner).toHaveBeenCalledWith('image', 'generate', expect.objectContaining({
      prompt: 'a cat',
      model: 'pro',
    }));

    const jsonOutput = JSON.parse(writes.join(''));
    expect(jsonOutput.orion_action).toBe('media');
    expect(jsonOutput.success).toBe(true);
    expect(jsonOutput.type).toBe('image');
    expect(jsonOutput.paths).toContain('/fake/output.png');
  });

  it('routes video/generate correctly', async () => {
    const mockRunner = vi.fn().mockResolvedValue({
      success: true,
      video_path: '/fake/output.mp4',
      metadata: { model: 'veo-3.1-generate-preview', duration: 8 },
    });

    vi.doMock('../../../src-tauri/sidecar/cli/lib/media-runner.mjs', () => ({
      runMediaCommand: mockRunner,
    }));

    const writes: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => {
      writes.push(String(s));
      return true;
    });

    const { run } = await import(
      '../../../src-tauri/sidecar/cli/commands/media.mjs'
    );

    await run({
      args: ['video', 'generate'],
      flags: { prompt: 'a sunset', json: true },
    });

    expect(mockRunner).toHaveBeenCalledWith('video', 'generate', expect.objectContaining({
      prompt: 'a sunset',
    }));

    const jsonOutput = JSON.parse(writes.join(''));
    expect(jsonOutput.orion_action).toBe('media');
    expect(jsonOutput.type).toBe('video');
    expect(jsonOutput.paths).toContain('/fake/output.mp4');
  });

  it('handles runner failure gracefully (success: false)', async () => {
    const mockRunner = vi.fn().mockResolvedValue({
      success: false,
      error: 'API timeout',
    });

    vi.doMock('../../../src-tauri/sidecar/cli/lib/media-runner.mjs', () => ({
      runMediaCommand: mockRunner,
    }));

    const writes: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => {
      writes.push(String(s));
      return true;
    });

    const { run } = await import(
      '../../../src-tauri/sidecar/cli/commands/media.mjs'
    );

    await run({
      args: ['image', 'generate'],
      flags: { prompt: 'test', json: true },
    });

    const parsed = JSON.parse(writes.join(''));
    expect(parsed.orion_action).toBe('media');
    expect(parsed.success).toBe(false);
    expect(parsed.error).toBe('API timeout');
  });

  it('handles runner exception gracefully', async () => {
    const mockRunner = vi.fn().mockRejectedValue(new Error('ORION_MEDIA_CREDS not set'));

    vi.doMock('../../../src-tauri/sidecar/cli/lib/media-runner.mjs', () => ({
      runMediaCommand: mockRunner,
    }));

    const writes: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((s) => {
      writes.push(String(s));
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);

    const { run } = await import(
      '../../../src-tauri/sidecar/cli/commands/media.mjs'
    );

    await run({
      args: ['image', 'generate'],
      flags: { prompt: 'test' },
    });

    const output = writes.join('');
    expect(output).toContain('ORION_MEDIA_CREDS not set');
  });

  it('extracts multiple paths from batch results', async () => {
    const mockRunner = vi.fn().mockResolvedValue({
      success: true,
      count_generated: 3,
      results: [
        { image_path: '/fake/1.png', metadata: {} },
        { image_path: '/fake/2.png', metadata: {} },
        { image_path: '/fake/3.png', metadata: {} },
      ],
    });

    vi.doMock('../../../src-tauri/sidecar/cli/lib/media-runner.mjs', () => ({
      runMediaCommand: mockRunner,
    }));

    const writes: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => {
      writes.push(String(s));
      return true;
    });

    const { run } = await import(
      '../../../src-tauri/sidecar/cli/commands/media.mjs'
    );

    await run({
      args: ['image', 'generate'],
      flags: { prompt: 'cats', count: '3', json: true },
    });

    const parsed = JSON.parse(writes.join(''));
    expect(parsed.paths).toHaveLength(3);
    expect(parsed.paths).toContain('/fake/1.png');
    expect(parsed.paths).toContain('/fake/2.png');
    expect(parsed.paths).toContain('/fake/3.png');
  });

  it('all 9 command routes are valid (no "Unknown media command")', async () => {
    const expectedRoutes = [
      'image/generate', 'image/edit', 'image/blend', 'image/describe',
      'video/generate', 'video/animate', 'video/extend', 'video/interpolate', 'video/reference',
    ];

    const mockRunner = vi.fn().mockResolvedValue({ success: true });

    vi.doMock('../../../src-tauri/sidecar/cli/lib/media-runner.mjs', () => ({
      runMediaCommand: mockRunner,
    }));

    const writes: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => {
      writes.push(String(s));
      return true;
    });

    const stderrWrites: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((s) => {
      stderrWrites.push(String(s));
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);

    const { run } = await import(
      '../../../src-tauri/sidecar/cli/commands/media.mjs'
    );

    for (const route of expectedRoutes) {
      const [type, cmd] = route.split('/');
      writes.length = 0;
      stderrWrites.length = 0;

      await run({
        args: [type, cmd],
        flags: { prompt: 'test', input: 'test.mp4', json: true },
      });

      const stderrOutput = stderrWrites.join('');
      expect(stderrOutput, `Route ${route} should not fail`).not.toContain('Unknown media command');
    }
  });

  it('orion_action envelope has correct shape', async () => {
    const mockRunner = vi.fn().mockResolvedValue({
      success: true,
      image_path: '/fake/output.png',
      metadata: { model: 'gemini-3-pro-image-preview' },
      description: 'A beautiful image',
    });

    vi.doMock('../../../src-tauri/sidecar/cli/lib/media-runner.mjs', () => ({
      runMediaCommand: mockRunner,
    }));

    const writes: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => {
      writes.push(String(s));
      return true;
    });

    const { run } = await import(
      '../../../src-tauri/sidecar/cli/commands/media.mjs'
    );

    await run({
      args: ['image', 'generate'],
      flags: { prompt: 'test', json: true },
    });

    const parsed = JSON.parse(writes.join(''));

    // Verify envelope shape matches what frontend expects
    expect(parsed).toHaveProperty('orion_action', 'media');
    expect(parsed).toHaveProperty('success', true);
    expect(parsed).toHaveProperty('type', 'image');
    expect(parsed).toHaveProperty('paths');
    expect(parsed).toHaveProperty('metadata');
    expect(Array.isArray(parsed.paths)).toBe(true);
    // description should be forwarded if present
    expect(parsed).toHaveProperty('description', 'A beautiful image');
  });
});

// ============================================================
// orion-cli.mjs: media group registration
// ============================================================

describe('orion-cli media group registration', () => {
  it('has media in COMMAND_GROUPS', async () => {
    const fs = await import('fs');
    const content = fs.readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/cli/orion-cli.mjs'),
      'utf-8'
    );
    expect(content).toContain('media:');
    expect(content).toContain('commands/media.mjs');
  });

  it('has media in HELP_TEXT', async () => {
    const fs = await import('fs');
    const content = fs.readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/cli/orion-cli.mjs'),
      'utf-8'
    );
    expect(content).toContain('media');
    expect(content).toContain('image generate');
    expect(content).toContain('video generate');
    expect(content).toContain('video extend');
  });
});

// ============================================================
// handler.mjs: media credential file integration
// ============================================================

describe('handler.mjs media credential file', () => {
  // Use __dirname-relative paths — NEVER hardcoded worktree paths.
  // The media-creds lifecycle was split across query/ modules by the F-007
  // handler decomposition: build-query-context.mjs writes the file,
  // build-sandbox-and-env.mjs sets ORION_MEDIA_CREDS, and the unlink/cleanup
  // lives in finalize-query-success.mjs + handler.mjs.
  const queryDir = join(__dirname, '../../../src-tauri/sidecar/query');
  const handlerPath = join(queryDir, 'handler.mjs');

  it('writes media credential file alongside CLI config', async () => {
    const fs = await import('fs');
    const buildCtx = fs.readFileSync(join(queryDir, 'build-query-context.mjs'), 'utf-8');
    const sandboxEnv = fs.readFileSync(join(queryDir, 'build-sandbox-and-env.mjs'), 'utf-8');
    expect(buildCtx).toContain('orion-media-creds-');
    expect(buildCtx).toContain('mediaCredsPath');
    expect(sandboxEnv).toContain('ORION_MEDIA_CREDS');
  });

  it('has media creds cleanup (unlinkSync calls)', async () => {
    const fs = await import('fs');
    const handler = fs.readFileSync(join(queryDir, 'handler.mjs'), 'utf-8');
    // Spec 9 Task 12: the Claude success path (finalize-query-success.mjs) is
    // deleted — handler.mjs now owns every unlink site.
    const handlerUnlinks = handler.match(/unlinkSync\(\s*queryContext\.mediaCredsPath\s*\)/g) ?? [];
    expect(handlerUnlinks.length).toBeGreaterThanOrEqual(1);
  });

  it('cleans up orphaned media cred files in startup loop', async () => {
    const fs = await import('fs');
    const content = fs.readFileSync(handlerPath, 'utf-8');
    // The orphan cleanup loop should handle orion-media-creds- prefix
    expect(content).toContain('orion-media-creds-');
    // Both cleanup prefixes should be present
    expect(content).toMatch(/orion-cli-/);
    expect(content).toMatch(/orion-media-creds-/);
  });

  it('ORION_MEDIA_CREDS is NOT in ORION_INTERNAL_ENV_VARS', async () => {
    // VAL-A2: env strip list moved to config/env-strip.mjs; assert against the
    // exported constant directly instead of regex-scanning handler.mjs source.
    const { ENV_STRIP_LIST } = await import(
      '../../../src-tauri/sidecar/config/env-strip.mjs'
    );
    // ORION_MEDIA_CREDS must NOT be in the strip list — the CLI needs it
    expect(ENV_STRIP_LIST).not.toContain('ORION_MEDIA_CREDS');
  });
});
