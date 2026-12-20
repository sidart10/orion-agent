/**
 * Spec 9 Task 7 — interactive queries have exactly one engine path: Pi.
 *
 * routeModel is unconditionally Pi. This spec proves that the interactive
 * handler itself no longer branches on that result: every normal query
 * (including bot child-process queries) reaches the existing runPiEngine
 * adapter exactly once and cannot import Claude runtime.
 */

import { describe, it, expect } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { routeModel } from '../../../src-tauri/sidecar/engine/model-router.mjs';
import { PiModelRouteError } from '../../../src-tauri/sidecar/engine/pi-model-resolver.mjs';
import {
  _resetSessionDirCache,
  ensureRuntimeConfigDir,
} from '../../../src-tauri/sidecar/query/session-config.mjs';

const handlerSource = readFileSync(
  join(process.cwd(), 'src-tauri/sidecar/query/handler.mjs'),
  'utf8',
);
const handlerDeclarationSource = readFileSync(
  join(process.cwd(), 'src-tauri/sidecar/query/handler.d.mts'),
  'utf8',
);
const buildContextSource = readFileSync(
  join(process.cwd(), 'src-tauri/sidecar/query/build-query-context.mjs'),
  'utf8',
);
const botSource = readFileSync(
  join(process.cwd(), 'src-tauri/sidecar/bot/bot-service.mjs'),
  'utf8',
);

describe('global route is unconditionally Pi', () => {
  const ROUTE_MATRIX: Array<[string, { provider: string; modelId?: string; wants1M?: boolean }]> =
    [
      ['claude', { provider: 'orion-anthropic' }],
      [
        'claude-haiku-4-5-20251001',
        { provider: 'orion-anthropic', modelId: 'claude-haiku-4-5-20251001' },
      ],
      [
        'claude-opus-4-6[1m]',
        { provider: 'orion-anthropic', modelId: 'claude-opus-4-6', wants1M: true },
      ],
      ['google/gemini-3-pro-preview', { provider: 'google', modelId: 'gemini-3-pro-preview' }],
      ['pi:openai/gpt-4o', { provider: 'openai', modelId: 'gpt-4o' }],
    ];

  for (const [model, expected] of ROUTE_MATRIX) {
    it(`${JSON.stringify(model)} → pi/${expected.provider}`, () => {
      const route = routeModel(model);
      expect(route.engine).toBe('pi');
      expect(route.provider).toBe(expected.provider);
      if (expected.modelId) expect(route.modelId).toBe(expected.modelId);
      if (expected.wants1M) expect(route.wants1M).toBe(true);
    });
  }

  it('junk models throw PiModelRouteError', () => {
    expect(() => routeModel('totally!unroutable')).toThrow(PiModelRouteError);
    expect(() => routeModel('pi:###')).toThrow(PiModelRouteError);
  });

});

describe('interactive handler is Pi-only', () => {
  it('contains one unconditional runPiEngine dispatch and no Claude runtime import', () => {
    const internalStart = handlerSource.indexOf('async function handleQueryInternal(');
    const internalEnd = handlerSource.indexOf('export function handleInvokeMemoryResult(');
    const body = handlerSource.slice(internalStart, internalEnd);

    expect(internalStart).toBeGreaterThan(0);
    expect(internalEnd).toBeGreaterThan(internalStart);
    expect(body.match(/\brunPiEngine\s*\(/g)).toHaveLength(1);
    expect(body).not.toContain('if (route.engine === "pi")');
    expect(body).not.toContain('runClaudeEngine(');
    expect(handlerSource).not.toContain('run-claude-engine.mjs');
    expect(handlerSource).not.toContain('ORION_PI_ONLY_CLAUDE_UNREACHABLE');
    expect(handlerSource).not.toContain('_taskRunIdForCleanup');
  });

  it('removes the dead pre-created Claude export and SDK-only context assembly', () => {
    expect(handlerSource).not.toContain('runClaudeForPrecreatedRun');
    expect(handlerDeclarationSource).not.toContain('runClaudeForPrecreatedRun');
    expect(buildContextSource).not.toContain('usesPiRuntimeForQuery');
    expect(buildContextSource).not.toContain('claude-agents-map.mjs');
  });

  it('keeps bot children on the normal query IPC command', () => {
    expect(botSource).toMatch(/function buildBotQueryCommand[\s\S]*?type:\s*['"]query['"]/);
    expect(botSource).toContain('child.stdin.write(JSON.stringify(queryCommand)');
  });
});

describe('runtime-neutral interactive config directory', () => {
  it('creates fresh query config without creating sdk-sessions', () => {
    const root = mkdtempSync(join(tmpdir(), 'orion-pi-main-path-'));
    try {
      const appDataDir = join(root, 'app-data');
      const orionDir = join(root, 'orion');
      mkdirSync(join(orionDir, 'prompts', 'skills'), { recursive: true });
      writeFileSync(join(orionDir, 'prompts', 'settings.json'), '{}');
      _resetSessionDirCache();

      const result = ensureRuntimeConfigDir(appDataDir, 'conv-fresh', orionDir);

      expect(result).toBe(join(appDataDir, 'session-config', 'conv-fresh'));
      expect(existsSync(result)).toBe(true);
      expect(existsSync(join(appDataDir, 'sdk-sessions'))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('leaves a pre-existing legacy sdk-sessions directory byte-identical', () => {
    const root = mkdtempSync(join(tmpdir(), 'orion-pi-legacy-preserve-'));
    try {
      const appDataDir = join(root, 'app-data');
      const orionDir = join(root, 'orion');
      const sentinel = join(appDataDir, 'sdk-sessions', 'legacy-conv', 'receipt.bin');
      mkdirSync(join(orionDir, 'prompts', 'skills'), { recursive: true });
      mkdirSync(join(appDataDir, 'sdk-sessions', 'legacy-conv'), { recursive: true });
      writeFileSync(join(orionDir, 'prompts', 'settings.json'), '{}');
      writeFileSync(sentinel, Buffer.from([0, 1, 2, 255]));
      const before = readFileSync(sentinel);
      _resetSessionDirCache();

      ensureRuntimeConfigDir(appDataDir, 'conv-new', orionDir);

      expect(readFileSync(sentinel)).toEqual(before);
      expect(existsSync(join(appDataDir, 'sdk-sessions', 'legacy-conv'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
