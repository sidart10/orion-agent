/**
 * Integration — orion-anthropic transport route separation.
 *
 * Drives the REAL pi packages (no mocks): registerOrionAnthropicProvider on a
 * real ModelRegistry, then the real pi-ai anthropic-messages streamSimple
 * against a LOCAL capturing HTTP server standing in for the Worker Anthropic
 * text proxy (ANTHROPIC_BASE_URL). Proves, at the wire level:
 *
 *   - Credits: requests hit the proxy base URL with `Authorization: Bearer
 *     <device>`; any x-api-key echo is the device id, never a real key.
 *   - BYOK: descriptor pins https://api.anthropic.com; requests authenticate
 *     via x-api-key with NO Authorization bearer.
 *   - The `[1m]` variant sends the EXACT `context-1m-2025-08-07` beta header
 *     (locks pi-ai's model.headers REPLACE semantics) and the bare variant
 *     sends no context-1m beta.
 *   - The public `[1m]` suffix NEVER reaches the wire `model` field.
 *   - The device token never appears in request bodies or in client-side
 *     error messages.
 *   - reportPiUsage never client-reports for provider orion-anthropic.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createServer, type Server, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  registerOrionAnthropicProvider,
  applyOrionAnthropicContextVariant,
  ORION_ANTHROPIC_MODEL_IDS,
  ORION_ANTHROPIC_PROVIDER,
} from '../../../src-tauri/sidecar/engine/pi-model-registry.mjs';
import {
  ORION_ANTHROPIC_BASE_CONTEXT,
  ORION_ANTHROPIC_1M_CONTEXT,
  ORION_ANTHROPIC_1M_BETA,
} from '../../../src-tauri/sidecar/config/constants.mjs';

const sidecarPackageUrl = (packageName: string, entrypoint: string) =>
  pathToFileURL(
    resolve(process.cwd(), 'src-tauri/sidecar/node_modules', packageName, 'dist', entrypoint),
  ).href;

const DEVICE = '550e8400-e29b-41d4-a716-446655440000';
const BYOK_KEY = 'sk-ant-api-test-byok-key';

interface CapturedRequest {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}

const captured: CapturedRequest[] = [];
let server: Server;
let baseUrl = '';
/** When true, the next request is answered with a 401 JSON error. */
let respondWith401 = false;

function sseBody(model: string): string {
  const events: Array<[string, object]> = [
    [
      'message_start',
      {
        type: 'message_start',
        message: {
          id: 'msg_test_1',
          type: 'message',
          role: 'assistant',
          content: [],
          model,
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 3, output_tokens: 0 },
        },
      },
    ],
    [
      'content_block_start',
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    ],
    [
      'content_block_delta',
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
    ],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    [
      'message_delta',
      {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: 1 },
      },
    ],
    ['message_stop', { type: 'message_stop' }],
  ];
  return events
    .map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    .join('');
}

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      captured.push({
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body,
      });
      if (respondWith401) {
        respondWith401 = false;
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            type: 'error',
            error: { type: 'authentication_error', message: 'invalid bearer token' },
          }),
        );
        return;
      }
      let model = 'claude-sonnet-4-6';
      try {
        model = JSON.parse(body)?.model ?? model;
      } catch {
        // keep default
      }
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
      });
      res.end(sseBody(model));
    });
  });
  await new Promise<void>((resolvePromise) => {
    server.listen(0, '127.0.0.1', () => resolvePromise());
  });
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolvePromise) => {
    server.close(() => resolvePromise());
  });
});

beforeEach(() => {
  captured.length = 0;
  respondWith401 = false;
});

async function loadRealPackages() {
  const [codingAgent, anthropicApi] = await Promise.all([
    import(/* @vite-ignore */ sidecarPackageUrl('@earendil-works/pi-coding-agent', 'index.js')),
    import(
      /* @vite-ignore */ sidecarPackageUrl('@earendil-works/pi-ai', 'api/anthropic-messages.js')
    ),
  ]);
  return { codingAgent, anthropicApi };
}

function creditsRegistry(codingAgent: any) {
  const registry = codingAgent.ModelRegistry.inMemory(codingAgent.AuthStorage.inMemory());
  registerOrionAnthropicProvider(registry, {
    ANTHROPIC_BASE_URL: baseUrl,
    ANTHROPIC_AUTH_TOKEN: DEVICE,
  });
  return registry;
}

function byokRegistry(codingAgent: any) {
  const registry = codingAgent.ModelRegistry.inMemory(codingAgent.AuthStorage.inMemory());
  registerOrionAnthropicProvider(registry, {
    ANTHROPIC_API_KEY: BYOK_KEY,
  });
  return registry;
}

const context = () => ({
  messages: [{ role: 'user' as const, content: 'hi', timestamp: Date.now() }],
});

describe('orion-anthropic transport — Credits (Worker proxy + device bearer)', () => {
  it('registers all reachable claude ids with configured auth and proxy base URL', async () => {
    const { codingAgent } = await loadRealPackages();
    const registry = creditsRegistry(codingAgent);

    for (const id of ORION_ANTHROPIC_MODEL_IDS) {
      const model = registry.find(ORION_ANTHROPIC_PROVIDER, id);
      expect(model, id).toBeTruthy();
      expect(model.baseUrl, id).toBe(baseUrl);
      expect(model.api, id).toBe('anthropic-messages');
      expect(model.contextWindow, id).toBe(ORION_ANTHROPIC_BASE_CONTEXT);
      expect(registry.hasConfiguredAuth(model), id).toBe(true);
    }
  });

  it('bare request: device bearer on the wire, no context-1m beta, suffix-free model field, token not in body', async () => {
    const { codingAgent, anthropicApi } = await loadRealPackages();
    const registry = creditsRegistry(codingAgent);
    const model = registry.find(ORION_ANTHROPIC_PROVIDER, 'claude-sonnet-4-6');
    const auth = await registry.getApiKeyAndHeaders(model);
    expect(auth.ok).toBe(true);
    expect(auth.apiKey).toBe(DEVICE);
    expect(auth.headers?.Authorization).toBe(`Bearer ${DEVICE}`);

    const result = await anthropicApi
      .streamSimple(model, context(), { apiKey: auth.apiKey, headers: auth.headers })
      .result();
    expect(result.stopReason).toBe('stop');

    expect(captured).toHaveLength(1);
    const request = captured[0];
    expect(request.method).toBe('POST');
    expect(request.url).toBe('/v1/messages');
    expect(request.headers.authorization).toBe(`Bearer ${DEVICE}`);
    // The Anthropic client also stages its apiKey as x-api-key. In Credits
    // mode that value IS the device id (never a real Anthropic key) — the
    // Worker authenticates the Authorization bearer and ignores x-api-key.
    if (request.headers['x-api-key'] !== undefined) {
      expect(request.headers['x-api-key']).toBe(DEVICE);
    }
    expect(String(request.headers['x-api-key'] ?? '')).not.toMatch(/sk-ant/);
    // Bare variant: no context-1m beta on the wire.
    expect(String(request.headers['anthropic-beta'] ?? '')).not.toContain('context-1m');

    const body = JSON.parse(request.body);
    expect(body.model).toBe('claude-sonnet-4-6');
    expect(request.body.includes('[1m]')).toBe(false);
    // The device token authenticates via headers ONLY — never in the body.
    expect(request.body.includes(DEVICE)).toBe(false);
  });

  it('[1m] request: EXACT context-1m-2025-08-07 beta header, 1M descriptor, suffix-free wire model', async () => {
    const { codingAgent, anthropicApi } = await loadRealPackages();
    const registry = creditsRegistry(codingAgent);
    const base = registry.find(ORION_ANTHROPIC_PROVIDER, 'claude-sonnet-4-6');
    const route = {
      engine: 'pi',
      provider: ORION_ANTHROPIC_PROVIDER,
      modelId: 'claude-sonnet-4-6',
      wants1M: true,
    };
    const model = applyOrionAnthropicContextVariant(base, route);
    expect(model.contextWindow).toBe(ORION_ANTHROPIC_1M_CONTEXT);
    // Shared registry descriptor untouched by the clone.
    expect(base.contextWindow).toBe(ORION_ANTHROPIC_BASE_CONTEXT);

    const auth = await registry.getApiKeyAndHeaders(model);
    expect(auth.ok).toBe(true);
    const result = await anthropicApi
      .streamSimple(model, context(), { apiKey: auth.apiKey, headers: auth.headers })
      .result();
    expect(result.stopReason).toBe('stop');

    expect(captured).toHaveLength(1);
    const request = captured[0];
    // Exact value — locks the model.headers REPLACE semantics on pi-ai's
    // API-key branch: a future pi-ai change that drops or rewrites the
    // model-owned beta list fails loudly here instead of silently losing 1M.
    expect(request.headers['anthropic-beta']).toBe(ORION_ANTHROPIC_1M_BETA);
    const body = JSON.parse(request.body);
    expect(body.model).toBe('claude-sonnet-4-6');
    expect(request.body.includes('[1m]')).toBe(false);
    expect(request.body.includes(DEVICE)).toBe(false);
  });

  it('client-side error messages never leak the device token', async () => {
    const { codingAgent, anthropicApi } = await loadRealPackages();
    const registry = creditsRegistry(codingAgent);
    const model = registry.find(ORION_ANTHROPIC_PROVIDER, 'claude-sonnet-4-6');
    const auth = await registry.getApiKeyAndHeaders(model);

    respondWith401 = true;
    const result = await anthropicApi
      .streamSimple(model, context(), { apiKey: auth.apiKey, headers: auth.headers })
      .result();
    expect(result.stopReason).toBe('error');
    expect(typeof result.errorMessage).toBe('string');
    expect(result.errorMessage.includes(DEVICE)).toBe(false);
  });
});

describe('orion-anthropic transport — BYOK (Anthropic API + user key)', () => {
  it('descriptor pins api.anthropic.com and auth resolves to the raw key with NO bearer header', async () => {
    const { codingAgent } = await loadRealPackages();
    const registry = byokRegistry(codingAgent);
    const model = registry.find(ORION_ANTHROPIC_PROVIDER, 'claude-sonnet-4-6');
    expect(model.baseUrl).toBe('https://api.anthropic.com');
    expect(registry.hasConfiguredAuth(model)).toBe(true);

    const auth = await registry.getApiKeyAndHeaders(model);
    expect(auth.ok).toBe(true);
    expect(auth.apiKey).toBe(BYOK_KEY);
    // No authHeader in BYOK registration -> no Authorization bearer injected.
    expect(auth.headers?.Authorization).toBeUndefined();
  });

  it('BYOK wire shape: x-api-key auth, no Authorization bearer, suffix-free model', async () => {
    const { codingAgent, anthropicApi } = await loadRealPackages();
    const registry = byokRegistry(codingAgent);
    const real = registry.find(ORION_ANTHROPIC_PROVIDER, 'claude-opus-4-8');
    // Wire-shape probe: point the (per-test clone of the) descriptor at the
    // local capture server. Production BYOK talks to api.anthropic.com — the
    // baseUrl pin is asserted above; this clone ONLY redirects the socket so
    // the header shape can be captured without touching the real API.
    const model = { ...real, baseUrl: baseUrl };
    const auth = await registry.getApiKeyAndHeaders(model);

    const result = await anthropicApi
      .streamSimple(model, context(), { apiKey: auth.apiKey, headers: auth.headers })
      .result();
    expect(result.stopReason).toBe('stop');

    expect(captured).toHaveLength(1);
    const request = captured[0];
    expect(request.headers['x-api-key']).toBe(BYOK_KEY);
    expect(request.headers.authorization).toBeUndefined();
    expect(JSON.parse(request.body).model).toBe('claude-opus-4-8');
    expect(request.body.includes('[1m]')).toBe(false);
  });
});

describe('orion-anthropic billing — no client usage report', () => {
  it('reportPiUsage performs zero POSTs for orion-anthropic even when fully initialized', async () => {
    vi.resetModules();
    const savedFetch = globalThis.fetch;
    const savedBase = process.env.ANTHROPIC_BASE_URL;
    const savedToken = process.env.ANTHROPIC_AUTH_TOKEN;
    const fetchSpy = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => '' });
    try {
      globalThis.fetch = fetchSpy as unknown as typeof fetch;
      process.env.ANTHROPIC_BASE_URL = 'https://worker.example.com';
      process.env.ANTHROPIC_AUTH_TOKEN = DEVICE;
      const reporter = await import('../../../src-tauri/sidecar/usage-reporter.mjs');
      reporter.initUsageReporter();

      await reporter.reportPiUsage({
        model: 'claude-sonnet-4-6',
        provider: ORION_ANTHROPIC_PROVIDER,
        inputTokens: 10,
        outputTokens: 5,
        costUsd: 0.001,
      });
      expect(fetchSpy).not.toHaveBeenCalled();

      // Sanity: the reporter IS live — a direct pooled provider still reports.
      await reporter.reportPiUsage({
        model: 'gemini-2.5-flash',
        provider: 'google',
        inputTokens: 1,
      });
      expect(fetchSpy).toHaveBeenCalledOnce();
    } finally {
      globalThis.fetch = savedFetch;
      if (savedBase !== undefined) process.env.ANTHROPIC_BASE_URL = savedBase;
      else delete process.env.ANTHROPIC_BASE_URL;
      if (savedToken !== undefined) process.env.ANTHROPIC_AUTH_TOKEN = savedToken;
      else delete process.env.ANTHROPIC_AUTH_TOKEN;
      vi.resetModules();
    }
  });
});
