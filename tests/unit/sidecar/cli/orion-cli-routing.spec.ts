import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const generateModuleDocsHandlerMock = vi.fn();
const generateDddDocsHandlerMock = vi.fn();

vi.mock('../../../../src-tauri/sidecar/ccw/tools/generate-module-docs.mjs', () => ({
  handler: (...args: unknown[]) => generateModuleDocsHandlerMock(...args),
}));

vi.mock('../../../../src-tauri/sidecar/ccw/tools/generate-ddd-docs.mjs', () => ({
  handler: (...args: unknown[]) => generateDddDocsHandlerMock(...args),
}));

type OrionCliRoutingState = {
  COMMAND_GROUPS: Record<string, () => Promise<unknown>>;
  CCW_PROXY_GROUPS: string[];
};

function loadOrionCliRoutingState(): OrionCliRoutingState {
  const filePath = resolve(process.cwd(), 'src-tauri/sidecar/cli/orion-cli.mjs');
  const source = readFileSync(filePath, 'utf8');
  const start = source.indexOf('const useProxyFallback =');
  const end = source.indexOf('const ALL_GROUPS =');

  if (start === -1 || end === -1 || end <= start) {
    throw new Error('Failed to locate orion-cli routing tables');
  }

  const snippet = source.slice(start, end);
  const factory = new Function(
    'process',
    `${snippet}\nreturn { COMMAND_GROUPS, CCW_PROXY_GROUPS };`,
  ) as (processRef: NodeJS.Process) => OrionCliRoutingState;

  return factory(process);
}

let stdoutWriteSpy: ReturnType<typeof vi.spyOn>;
let stderrWriteSpy: ReturnType<typeof vi.spyOn>;
let originalProxyEnv: string | undefined;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  originalProxyEnv = process.env.ORION_CLI_PROXY;
  generateModuleDocsHandlerMock.mockResolvedValue({
    success: true,
    outputPath: '/tmp/docs.md',
  });
  generateDddDocsHandlerMock.mockResolvedValue({
    success: true,
    outputPath: '/tmp/ddd.md',
  });
  stdoutWriteSpy = vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as typeof process.stdout.write);
  stderrWriteSpy = vi.spyOn(process.stderr, 'write').mockImplementation((() => true) as typeof process.stderr.write);
});

afterEach(() => {
  if (originalProxyEnv === undefined) {
    delete process.env.ORION_CLI_PROXY;
  } else {
    process.env.ORION_CLI_PROXY = originalProxyEnv;
  }
  stdoutWriteSpy.mockRestore();
  stderrWriteSpy.mockRestore();
});

describe('orion-cli routing', () => {
  it('docs-direct run maps generate flags into the docs generator handler', async () => {
    const docsDirect = await import('../../../../src-tauri/sidecar/cli/commands/docs-direct.mjs');

    await docsDirect.run(
      'generate',
      [],
      {
        strategy: 'module-per-folder',
        source: '/repo/src',
        project: 'orion-butler',
        tool: 'codex',
        model: 'gpt-5.4',
        dir: '/repo',
      },
      false,
    );

    expect(generateModuleDocsHandlerMock).toHaveBeenCalledOnce();
    expect(generateModuleDocsHandlerMock).toHaveBeenCalledWith({
      strategy: 'module-per-folder',
      sourcePath: '/repo/src',
      projectName: 'orion-butler',
      tool: 'codex',
      model: 'gpt-5.4',
      dir: '/repo',
    });
  });

  it('includes cli and docs command groups when ORION_CLI_PROXY is unset', () => {
    delete process.env.ORION_CLI_PROXY;

    const { COMMAND_GROUPS } = loadOrionCliRoutingState();

    expect(Object.keys(COMMAND_GROUPS)).toEqual(
      expect.arrayContaining(['cli', 'docs']),
    );
  });

  it('excludes cli and docs from CCW_PROXY_GROUPS when ORION_CLI_PROXY is unset', () => {
    delete process.env.ORION_CLI_PROXY;

    const { CCW_PROXY_GROUPS } = loadOrionCliRoutingState();

    expect(CCW_PROXY_GROUPS).not.toContain('cli');
    expect(CCW_PROXY_GROUPS).not.toContain('docs');
    expect(CCW_PROXY_GROUPS).toEqual([
      'spec',
      'context',
      'index',
      'modules',
      'classify',
      'changes',
      'edit',
      'write',
      'read-many',
      'outline',
      'deepwiki',
      'graph',
    ]);
  });

  it('routes cli and docs through ccw-proxy tables when ORION_CLI_PROXY is set', () => {
    process.env.ORION_CLI_PROXY = '1';

    const { COMMAND_GROUPS, CCW_PROXY_GROUPS } = loadOrionCliRoutingState();

    expect(CCW_PROXY_GROUPS).toEqual(
      expect.arrayContaining(['cli', 'docs']),
    );
    expect(COMMAND_GROUPS.cli.toString()).toContain('ccw-proxy.mjs');
    expect(COMMAND_GROUPS.docs.toString()).toContain('ccw-proxy.mjs');
  });
});
