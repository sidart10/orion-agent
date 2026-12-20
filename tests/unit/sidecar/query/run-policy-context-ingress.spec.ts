// @vitest-environment node

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dispatchQueryCommand } from '../../../../src-tauri/sidecar/query/query-profile-authority-ingress.mjs';

const source = readFileSync(join(process.cwd(), 'src-tauri/sidecar/query/handler.mjs'), 'utf8');
const runnerSource = readFileSync(join(process.cwd(), 'src-tauri/sidecar/sdk-runner.mjs'), 'utf8');

function functionBody(name: string, nextMarker: string) {
  const start = source.indexOf(name);
  const end =
    nextMarker.length === 0 ? source.length : source.indexOf(nextMarker, start + name.length);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

describe('query RunPolicyContext ingress', () => {
  it('binds Rust authority before tracing or dispatch in the public handler', () => {
    const body = functionBody(
      'export async function handleQuery(',
      'async function handleQueryInternal(',
    );
    const bind = body.indexOf('bindRunPolicyContextOptions(options)');
    expect(bind).toBeGreaterThanOrEqual(0);
    expect(bind).toBeLessThan(body.indexOf('resetFilesTracking()'));
    expect(body).not.toContain('normalizeAccessPolicy(');
  });

  it('also fails closed for direct internal callers before query setup', () => {
    const body = functionBody(
      'async function handleQueryInternal(',
      'export function handleInvokeMemoryResult(',
    );
    const bind = body.indexOf('bindRunPolicyContextOptions(options)');
    expect(bind).toBeGreaterThanOrEqual(0);
    expect(bind).toBeLessThan(body.indexOf('acquireConversationLock('));
    expect(body).toContain('runPolicyContext,');
  });

  it('forwards mediaCredsPath into the Pi engine dispatch payload', () => {
    const body = functionBody(
      'async function handleQueryInternal(',
      'export function handleInvokeMemoryResult(',
    );
    expect(body).toMatch(/cliConfigPath,\s+mediaCredsPath,\s+\/\/ P1\.5\/P5\.4/);
  });

  it('delegates invokeMemoryResult fan-out through the shared enrichment forwarder', () => {
    const body = functionBody('export function handleInvokeMemoryResult(', '');
    expect(body).toContain('forwardMemoryEnrichmentResult(command, _activeMemoryBridges)');
  });

  it('transports the typed missing-background-authority blocker to the host', () => {
    expect(runnerSource).toContain(
      'import { dispatchQueryCommand } from "./query/query-profile-authority-ingress.mjs";',
    );
    expect(runnerSource).toMatch(
      /dispatchQueryCommand\(command, \{[\s\S]*?backgroundRunPolicyUnavailableCode:\s+BACKGROUND_RUN_POLICY_UNAVAILABLE_CODE,[\s\S]*?adoptQueryProfileAuthorityFn,[\s\S]*?\}\);/,
    );
  });

  it('emits the typed missing-background-authority blocker from the extracted ingress', async () => {
    const emitted: Array<Record<string, unknown>> = [];
    const logs: string[] = [];
    const blocker = Object.assign(new Error('Background policy authority is unavailable'), {
      code: 'BACKGROUND_RUN_POLICY_UNAVAILABLE',
    });

    const accepted = dispatchQueryCommand(
      { id: 'query-background-blocked', options: { preferences: {} } },
      {
        emitFn: (event: Record<string, unknown>) => emitted.push(event),
        handleQueryFn: () => Promise.reject(blocker),
        logFn: (message: string) => logs.push(message),
        langfuseState: { sampleRate: -1 },
        getLangfuseSampleRateFn: () => 1,
        isLangfuseEnabledFn: () => false,
        getLangfuseProcessorFn: () => null,
        getLangfuseClientFn: () => null,
        startActiveObservation: () => undefined,
        startObservation: () => undefined,
        propagateAttributes: () => undefined,
        getActiveTraceId: () => undefined,
        getActiveToolSpansFn: () => new Map(),
        oauthSingleton: null,
        getContinuityRoot: () => null,
        backgroundRunPolicyUnavailableCode: 'BACKGROUND_RUN_POLICY_UNAVAILABLE',
        adoptQueryProfileAuthorityFn: () => undefined,
      },
    );

    expect(accepted).toBe(true);
    await Promise.resolve();
    expect(emitted).toEqual([
      {
        type: 'error',
        id: 'query-background-blocked',
        code: 'BACKGROUND_RUN_POLICY_UNAVAILABLE',
        message: 'Background policy authority is unavailable',
        recoverable: false,
      },
    ]);
    expect(logs).toEqual([]);
  });
});
