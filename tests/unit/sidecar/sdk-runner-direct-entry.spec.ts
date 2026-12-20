// @vitest-environment node

import { spawn, type ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const repoRoot = process.cwd();
const runnerPath = join(repoRoot, 'src-tauri', 'sidecar', 'sdk-runner.mjs');
const roots: string[] = [];
const children = new Set<ChildProcess>();

function makeRoot(label: string) {
  const root = mkdtempSync(join(tmpdir(), `orion-sdk-runner-${label}-`));
  roots.push(root);
  return root;
}

function isolatedEnvironment(
  appDataDir: string,
  flags: Record<'VITEST' | 'NODE_TEST', string | undefined>,
) {
  const activeDatabasePublication = JSON.stringify({
    schemaVersion: 1,
    profileGeneration: '1',
    authority: {
      schemaVersion: 1,
      databasePath: join(appDataDir, 'orion.db'),
      fileIdentity: { kind: 'node-stat-v1', dev: '0', ino: '0' },
      databaseInstanceId: 'a'.repeat(64),
    },
  });
  return Object.fromEntries(
    Object.entries({
      PATH: process.env.PATH,
      TMPDIR: process.env.TMPDIR,
      LANG: process.env.LANG ?? 'en_US.UTF-8',
      NODE_ENV: 'test',
      NODE_NO_WARNINGS: '1',
      ORION_APP_DATA_DIR: appDataDir,
      ORION_PROCESS_GENERATION: '1',
      ORION_HOST_ROLE: 'manager',
      ORION_ACTIVE_DATABASE_PUBLICATION_V1: activeDatabasePublication,
      VITEST: flags.VITEST,
      NODE_TEST: flags.NODE_TEST,
    }).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  ) as NodeJS.ProcessEnv;
}

function receiveHello(label: string, flags: Record<'VITEST' | 'NODE_TEST', string | undefined>) {
  const appDataDir = makeRoot(label);

  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const child = spawn(process.execPath, [runnerPath], {
      cwd: repoRoot,
      env: isolatedEnvironment(appDataDir, flags),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    children.add(child);
    let stdout = '';
    let stderr = '';
    let hello: Record<string, unknown> | null = null;
    let settled = false;

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      children.delete(child);
      if (error) {
        reject(error);
      } else if (hello) {
        resolve(hello);
      } else {
        reject(
          new Error(`${label}: sdk-runner exited without hello; stderr=${stderr.slice(-1000)}`),
        );
      }
    };

    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      finish(
        new Error(
          `${label}: timed out waiting for sdk-runner hello; stderr=${stderr.slice(-1000)}`,
        ),
      );
    }, 15_000);

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
      for (;;) {
        const newline = stdout.indexOf('\n');
        if (newline < 0) break;
        const line = stdout.slice(0, newline).trim();
        stdout = stdout.slice(newline + 1);
        if (!line) continue;
        try {
          const event = JSON.parse(line) as Record<string, unknown>;
          if (event.type === 'hello' && !hello) {
            hello = event;
            child.kill('SIGTERM');
          }
        } catch {
          // Non-protocol stdout is diagnosed by the missing-hello failure below.
        }
      }
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.once('error', (error) => finish(error));
    child.once('exit', () => finish());
  });
}

afterEach(() => {
  for (const child of children) {
    child.kill('SIGKILL');
  }
  children.clear();
  while (roots.length > 0) {
    rmSync(roots.pop()!, { recursive: true, force: true });
  }
});

describe('sdk-runner direct entry', () => {
  it('emits hello when directly executed with VITEST-only, NODE_TEST-only, or both inherited', async () => {
    const cases = [
      { label: 'vitest-only', flags: { VITEST: '1', NODE_TEST: undefined } },
      { label: 'node-test-only', flags: { VITEST: undefined, NODE_TEST: '1' } },
      { label: 'both', flags: { VITEST: '1', NODE_TEST: '1' } },
    ] as const;

    const hellos = await Promise.all(
      cases.map(({ label, flags }) => receiveHello(label, { ...flags })),
    );

    for (const hello of hellos) {
      expect(hello).toMatchObject({
        type: 'hello',
        protocolVersion: 3,
        processGeneration: 1,
        profileGeneration: '1',
        hostRole: 'manager',
      });
    }
  }, 30_000);

  it('realpaths both sides for symlinked entry paths and has a deterministic missing-path fallback', async () => {
    const sdkRunnerModule =
      (await import('../../../src-tauri/sidecar/sdk-runner.mjs')) as typeof import('../../../src-tauri/sidecar/sdk-runner.mjs') & {
        isDirectExecution?: (moduleUrl: string, entryPath?: string) => boolean;
      };
    expect(sdkRunnerModule.isDirectExecution).toBeTypeOf('function');

    const root = makeRoot('predicate');
    const symlinkPath = join(root, 'sdk-runner-link.mjs');
    symlinkSync(runnerPath, symlinkPath);
    expect(sdkRunnerModule.isDirectExecution!(pathToFileURL(runnerPath).href, symlinkPath)).toBe(
      true,
    );

    const missingSelf = join(root, 'missing-self.mjs');
    expect(sdkRunnerModule.isDirectExecution!(pathToFileURL(missingSelf).href, missingSelf)).toBe(
      true,
    );
    expect(
      sdkRunnerModule.isDirectExecution!(pathToFileURL(missingSelf).href, join(root, 'other.mjs')),
    ).toBe(false);
    expect(sdkRunnerModule.isDirectExecution!(pathToFileURL(runnerPath).href, undefined)).toBe(
      false,
    );
  });
});
