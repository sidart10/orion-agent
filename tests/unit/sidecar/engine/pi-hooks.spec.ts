/**
 * Pi Hooks Tests — createEnvIsolationMiddleware
 *
 * Covers the ORION_CLI_CONFIG export prefix injection added in IMPL-016
 * to fix F-07: Pi Bash tool subprocesses couldn't locate the `orion` CLI
 * runtime config because the env var was only set on the Claude SDK child
 * process, not on the sidecar's own process.env (which Pi inherits).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// pi-hooks.mjs imports ORION_INTERNAL_ENV_VARS from handler.mjs, which at
// module load pulls in @earendil-works/pi-ai/compat (via pi-session) and pi-tools ->
// @earendil-works/pi-coding-agent -> pi-tui (which crashes at module scope in
// jsdom). Mock them before import, same pattern as external-mcp-manager.spec.ts.
vi.mock('@earendil-works/pi-ai/compat', () => ({
  getModel: vi.fn().mockReturnValue({ provider: 'openrouter', modelId: 'test' }),
  streamSimple: vi.fn(),
}));
vi.mock('@earendil-works/pi-coding-agent', () => ({
  createAgentSession: vi.fn(),
  codingTools: [],
  SessionManager: { inMemory: vi.fn().mockReturnValue({}) },
}));

// Import after mocks are registered
import {
  createEnvIsolationMiddleware,
  createProjectDetectMiddleware,
} from '../../../../src-tauri/sidecar/engine/pi-hooks.mjs';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

function makeBashTool(executeFn: ReturnType<typeof vi.fn>) {
  return {
    name: 'bash',
    description: 'run shell commands',
    parameters: { type: 'object', properties: {} },
    execute: executeFn,
  };
}

function makeReadTool(executeFn: ReturnType<typeof vi.fn>) {
  return {
    name: 'read',
    description: 'read a file',
    parameters: { type: 'object', properties: {} },
    execute: executeFn,
  };
}

describe('createEnvIsolationMiddleware', () => {
  it('prepends ORION_CLI_CONFIG export when cliConfigPath is provided', async () => {
    const cliConfigPath = '/tmp/orion-cli-test.json';
    const middleware = createEnvIsolationMiddleware({ cliConfigPath });

    const inner = vi.fn().mockResolvedValue({ ok: true });
    const wrapped = middleware([makeBashTool(inner)]);

    await wrapped[0].execute(
      'call-1',
      { command: 'orion para list-tasks --json' },
      undefined,
      undefined,
      undefined,
    );

    expect(inner).toHaveBeenCalledTimes(1);
    const forwardedParams = inner.mock.calls[0][1];
    const cmd: string = forwardedParams.command;

    // Export appears and is JSON-quoted (double-quoted) so the path is shell-safe.
    expect(cmd).toContain('export ORION_CLI_CONFIG="/tmp/orion-cli-test.json"');
    // Original command preserved.
    expect(cmd).toContain('orion para list-tasks --json');
    // Unset prefix still present (env isolation preserved).
    expect(cmd).toContain('unset ');
    expect(cmd).toContain('ANTHROPIC_BASE_URL');
    // Unset runs BEFORE export, export runs BEFORE user command.
    const unsetIdx = cmd.indexOf('unset ');
    const exportIdx = cmd.indexOf('export ORION_CLI_CONFIG');
    const userIdx = cmd.indexOf('orion para list-tasks');
    expect(unsetIdx).toBeGreaterThanOrEqual(0);
    expect(exportIdx).toBeGreaterThan(unsetIdx);
    expect(userIdx).toBeGreaterThan(exportIdx);
  });

  it('omits ORION_CLI_CONFIG export when cliConfigPath is not provided (backwards compat)', async () => {
    const middleware = createEnvIsolationMiddleware();

    const inner = vi.fn().mockResolvedValue({ ok: true });
    const wrapped = middleware([makeBashTool(inner)]);

    await wrapped[0].execute('call-2', { command: 'echo hello' }, undefined, undefined, undefined);

    const cmd: string = inner.mock.calls[0][1].command;
    expect(cmd).not.toContain('export ORION_CLI_CONFIG');
    // Unset prefix still applied.
    expect(cmd).toContain('unset ');
    expect(cmd).toContain('echo hello');
  });

  it('omits ORION_CLI_CONFIG export when called with empty options object', async () => {
    const middleware = createEnvIsolationMiddleware({});

    const inner = vi.fn().mockResolvedValue({ ok: true });
    const wrapped = middleware([makeBashTool(inner)]);

    await wrapped[0].execute('call-2b', { command: 'ls' }, undefined, undefined, undefined);

    const cmd: string = inner.mock.calls[0][1].command;
    expect(cmd).not.toContain('export ORION_CLI_CONFIG');
  });

  it('does not modify params for non-bash tools', async () => {
    const cliConfigPath = '/tmp/orion-cli-test.json';
    const middleware = createEnvIsolationMiddleware({ cliConfigPath });

    const inner = vi.fn().mockResolvedValue({ ok: true });
    const wrapped = middleware([makeReadTool(inner)]);

    const originalParams = { file_path: '/foo/bar.txt' };
    await wrapped[0].execute('call-3', originalParams, undefined, undefined, undefined);

    expect(inner).toHaveBeenCalledTimes(1);
    const forwardedParams = inner.mock.calls[0][1];
    // Non-bash tools pass params through untouched (no command field, no mutation).
    expect(forwardedParams).toEqual(originalParams);
    expect(forwardedParams).not.toHaveProperty('command');
  });

  it('prepends ORION_MEDIA_CREDS alongside ORION_CLI_CONFIG when both paths are provided', async () => {
    const middleware = createEnvIsolationMiddleware({
      cliConfigPath: '/tmp/orion-cli-test.json',
      mediaCredsPath: '/tmp/orion-media-creds.json',
    });

    const inner = vi.fn().mockResolvedValue({ ok: true });
    const wrapped = middleware([makeBashTool(inner)]);

    await wrapped[0].execute('call-4', { command: 'orion media image generate --json' });

    const cmd: string = inner.mock.calls[0][1].command;
    expect(cmd).toContain('export ORION_CLI_CONFIG="/tmp/orion-cli-test.json"');
    expect(cmd).toContain(
      'export ORION_MEDIA_CREDS="/tmp/orion-media-creds.json"',
    );
    expect(cmd.indexOf('export ORION_CLI_CONFIG')).toBeLessThan(
      cmd.indexOf('export ORION_MEDIA_CREDS'),
    );
  });
});

// ---------------------------------------------------------------------------
// createProjectDetectMiddleware — detectProject manifest routing (VAL-1B-HOOKS)
//
// detectProject reads the project name from the manifest (index.md / _meta.yaml)
// via the both-format reader. This Pi path must read `.name` off readManifest,
// as the legacy hooks/project-auto-detect-hook.mjs does (that hook has no
// production caller since ADR-008). It is an inner closure exercised through
// the middleware's write-tool execute wrapper, which emits projectContextChange
// with the resolved name.
// ---------------------------------------------------------------------------

function makeWriteTool(executeFn: ReturnType<typeof vi.fn>) {
  return {
    name: 'write',
    description: 'write a file',
    parameters: { type: 'object', properties: {} },
    execute: executeFn,
  };
}

describe('createProjectDetectMiddleware — manifest name routing', () => {
  let vaultRoot: string;

  beforeEach(() => {
    vaultRoot = join(
      tmpdir(),
      `orion-pi-detect-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    mkdirSync(join(vaultRoot, 'Projects'), { recursive: true });
  });

  afterEach(() => {
    rmSync(vaultRoot, { recursive: true, force: true });
  });

  function writeManifest(slug: string, filename: string, content: string): string {
    const dir = join(vaultRoot, 'Projects', slug);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, filename), content, 'utf-8');
    return join(dir, 'notes.md'); // a file path inside the project
  }

  async function runDetect(filePath: string) {
    const emit = vi.fn();
    const middleware = createProjectDetectMiddleware({
      emit,
      getRequestId: () => 'req-1',
      vaultRoot,
      log: () => {},
    });
    const inner = vi.fn().mockResolvedValue({ ok: true });
    const wrapped = middleware([makeWriteTool(inner)]);
    await wrapped[0].execute(
      'call-detect',
      { file_path: filePath },
      undefined,
      undefined,
      undefined,
    );
    return emit;
  }

  // (c) legacy _meta.yaml parses identically
  it('emits the project name from a legacy _meta.yaml', async () => {
    const filePath = writeManifest(
      'legacy-proj',
      '_meta.yaml',
      'name: Legacy Project\ntype: project\n',
    );
    const emit = await runDetect(filePath);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][0]).toMatchObject({
      type: 'projectContextChange',
      projectSlug: 'legacy-proj',
      projectName: 'Legacy Project',
    });
  });

  // (a) index.md surfaces from the fence
  it('emits the project name from an index.md frontmatter fence', async () => {
    const filePath = writeManifest(
      'new-proj',
      'index.md',
      '---\nname: New Format Project\ntype: project\n---\n\n## Body\n',
    );
    const emit = await runDetect(filePath);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][0]).toMatchObject({
      type: 'projectContextChange',
      projectSlug: 'new-proj',
      projectName: 'New Format Project',
    });
  });

  // (b) a body line is NEVER surfaced
  it('NEVER surfaces a name from the markdown body of an index.md', async () => {
    const filePath = writeManifest(
      'body-proj',
      'index.md',
      '---\nname: Real Project\n---\n\nNotes.\nname: Fake From Body\n',
    );
    const emit = await runDetect(filePath);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][0].projectName).toBe('Real Project');
    expect(emit.mock.calls[0][0].projectName).not.toBe('Fake From Body');
  });

  it('prefers index.md over a legacy _meta.yaml when both exist', async () => {
    const dir = join(vaultRoot, 'Projects', 'both-proj');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '_meta.yaml'), 'name: Legacy Name\ntype: project\n', 'utf-8');
    writeFileSync(join(dir, 'index.md'), '---\nname: New Name\n---\n\nbody\n', 'utf-8');
    const emit = await runDetect(join(dir, 'notes.md'));
    expect(emit.mock.calls[0][0].projectName).toBe('New Name');
  });
});

// ---------------------------------------------------------------------------
// createProjectDetectMiddleware — action derivation + the CLI detection path
// ---------------------------------------------------------------------------

describe('createProjectDetectMiddleware — action + CLI path', () => {
  let vaultRoot: string;

  beforeEach(() => {
    vaultRoot = join(
      tmpdir(),
      `orion-pi-detect-action-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    mkdirSync(join(vaultRoot, 'Projects'), { recursive: true });
  });

  afterEach(() => {
    rmSync(vaultRoot, { recursive: true, force: true });
  });

  function wrap(emit: ReturnType<typeof vi.fn>, tool: Record<string, unknown>) {
    const middleware = createProjectDetectMiddleware({
      emit,
      getRequestId: () => 'req-1',
      vaultRoot,
      conversationId: 'conv-1',
      log: () => {},
    });
    return middleware([tool])[0];
  }

  it("reports action 'created' when the project directory did not exist pre-write", async () => {
    const emit = vi.fn();
    const inner = vi.fn(async (_id: unknown, params: { file_path: string }) => {
      // The tool creates the project dir as a side effect, exactly like a
      // real Write. Detection must not be fooled by the post-execute state.
      mkdirSync(join(vaultRoot, 'Projects', 'fresh-proj'), { recursive: true });
      writeFileSync(params.file_path, 'x', 'utf-8');
      return { ok: true };
    });
    const wrapped = wrap(emit, makeWriteTool(inner as never));

    await wrapped.execute(
      'c1',
      { file_path: join(vaultRoot, 'Projects', 'fresh-proj', 'index.md') },
      undefined,
      undefined,
      undefined,
    );

    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][0]).toMatchObject({
      projectSlug: 'fresh-proj',
      action: 'created',
    });
  });

  it("reports action 'updated' when the project directory already existed", async () => {
    mkdirSync(join(vaultRoot, 'Projects', 'old-proj'), { recursive: true });
    const emit = vi.fn();
    const wrapped = wrap(emit, makeWriteTool(vi.fn().mockResolvedValue({ ok: true })));

    await wrapped.execute(
      'c2',
      { file_path: join(vaultRoot, 'Projects', 'old-proj', 'notes.md') },
      undefined,
      undefined,
      undefined,
    );

    expect(emit.mock.calls[0][0]).toMatchObject({
      projectSlug: 'old-proj',
      action: 'updated',
    });
  });

  it('detects a project created through `orion para create-entity` (Bash path)', async () => {
    // Path 2 parity with hooks/project-detect-hook.mjs: no file tool ever
    // touches the manifest, so path 1 cannot see a CLI-created project.
    const emit = vi.fn();
    const projectPath = join(vaultRoot, 'Projects', 'cli-proj');
    const inner = vi.fn().mockResolvedValue({
      output: `Created project: CLI Project (cli-proj) → ${projectPath}\n`,
    });
    const wrapped = wrap(emit, makeBashTool(inner));

    await wrapped.execute(
      'c3',
      { command: 'orion para create-entity --type project --name "CLI Project"' },
      undefined,
      undefined,
      undefined,
    );

    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][0]).toMatchObject({
      type: 'projectContextChange',
      projectSlug: 'cli-proj',
      projectPath,
      action: 'created',
    });
  });

  it('does not emit for unrelated Bash commands', async () => {
    const emit = vi.fn();
    const inner = vi.fn().mockResolvedValue({ output: 'total 0\n' });
    const wrapped = wrap(emit, makeBashTool(inner));

    await wrapped.execute('c4', { command: 'ls -la' }, undefined, undefined, undefined);

    expect(emit).not.toHaveBeenCalled();
  });

  it('does not emit when the create-entity command produced no parsable output', async () => {
    const emit = vi.fn();
    const inner = vi.fn().mockResolvedValue({ output: 'Error: vault not found\n' });
    const wrapped = wrap(emit, makeBashTool(inner));

    await wrapped.execute(
      'c5',
      { command: 'orion para create-entity --type project --name "Nope"' },
      undefined,
      undefined,
      undefined,
    );

    expect(emit).not.toHaveBeenCalled();
  });

  it('still returns the tool result when detection throws', async () => {
    const emit = vi.fn(() => {
      throw new Error('emit exploded');
    });
    mkdirSync(join(vaultRoot, 'Projects', 'boom-proj'), { recursive: true });
    const wrapped = wrap(emit, makeWriteTool(vi.fn().mockResolvedValue({ ok: true })));

    const result = await wrapped.execute(
      'c6',
      { file_path: join(vaultRoot, 'Projects', 'boom-proj', 'a.md') },
      undefined,
      undefined,
      undefined,
    );

    expect(result).toEqual({ ok: true });
  });
});

describe('createEnvIsolationMiddleware — turn-refreshed cliConfigPath (Spec 5 M16)', () => {
  const bashTool = () => ({
    name: 'bash',
    execute: vi.fn(async (_id: unknown, params: Record<string, unknown>) => params),
  });

  it('reads getCliConfigPath at EXECUTION time — cached turns export the CURRENT turn file', async () => {
    let activePath = '/tmp/orion-cli-turn1.json';
    const middleware = createEnvIsolationMiddleware({
      getCliConfigPath: () => activePath,
    });
    const [wrapped] = middleware([bashTool()]);

    const first = (await wrapped.execute('t1', { command: 'echo hi' })) as Record<string, string>;
    expect(first.command).toContain('export ORION_CLI_CONFIG="/tmp/orion-cli-turn1.json"');

    // The creation-turn file is unlinked by the handler finally; the next
    // (cached) turn refreshes the binding with ITS temp file — the SAME
    // factory-built middleware must now export the new path.
    activePath = '/tmp/orion-cli-turn2.json';
    const second = (await wrapped.execute('t2', { command: 'echo hi' })) as Record<string, string>;
    expect(second.command).toContain('export ORION_CLI_CONFIG="/tmp/orion-cli-turn2.json"');
    expect(second.command).not.toContain('orion-cli-turn1.json');
  });

  it('omits the export when the getter returns null (no temp file this turn)', async () => {
    const middleware = createEnvIsolationMiddleware({ getCliConfigPath: () => null });
    const [wrapped] = middleware([bashTool()]);
    const out = (await wrapped.execute('t1', { command: 'echo hi' })) as Record<string, string>;
    expect(out.command).not.toContain('ORION_CLI_CONFIG=');
  });

  it('static cliConfigPath (no getter) keeps today’s behavior (back-compat)', async () => {
    const middleware = createEnvIsolationMiddleware({ cliConfigPath: '/tmp/static.json' });
    const [wrapped] = middleware([bashTool()]);
    const out = (await wrapped.execute('t1', { command: 'echo hi' })) as Record<string, string>;
    expect(out.command).toContain('export ORION_CLI_CONFIG="/tmp/static.json"');
  });

  it('reads getMediaCredsPath at EXECUTION time so cached turns export the CURRENT creds file', async () => {
    let activePath = '/tmp/orion-media-turn1.json';
    const middleware = createEnvIsolationMiddleware({
      getMediaCredsPath: () => activePath,
    });
    const [wrapped] = middleware([bashTool()]);

    const first = (await wrapped.execute('t1', { command: 'echo hi' })) as Record<string, string>;
    expect(first.command).toContain(
      'export ORION_MEDIA_CREDS="/tmp/orion-media-turn1.json"',
    );

    activePath = '/tmp/orion-media-turn2.json';
    const second = (await wrapped.execute('t2', { command: 'echo hi' })) as Record<string, string>;
    expect(second.command).toContain(
      'export ORION_MEDIA_CREDS="/tmp/orion-media-turn2.json"',
    );
    expect(second.command).not.toContain('orion-media-turn1.json');
  });
});
