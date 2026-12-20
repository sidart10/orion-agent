import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as zlib from 'node:zlib';

import {
  getOrCreateModelRegistry,
  getPiOAuthAuthPath,
  resetModelRegistry,
  ORION_ANTHROPIC_PROVIDER,
} from '../../../src-tauri/sidecar/engine/pi-model-registry.mjs';
import { scrubCredentialShapes } from '../../../src-tauri/sidecar/engine/pi-errors.mjs';
import { resolvePiModelRoute } from '../../../src-tauri/sidecar/engine/pi-model-resolver.mjs';

const sidecarPackageUrl = (packageName: string, entrypoint: string) =>
  pathToFileURL(
    resolve(process.cwd(), 'src-tauri/sidecar/node_modules', packageName, 'dist', entrypoint),
  ).href;

const ANTHROPIC_TOKEN_URL = 'https://platform.claude.com/v1/oauth/token';
const OPENAI_CODEX_TOKEN_URL = 'https://auth.openai.com/oauth/token';
const OPENAI_AUTH_NAMESPACE = 'https://api.openai.com/auth';
const OPENAI_ACCOUNT_ID = 'acct-subscription-test-123';
const ANTHROPIC_REFRESH = 'sk-ant-oat-refresh-old-secret';
const OPENAI_REFRESH = 'sk-openai-oat-refresh-old-secret';
const ANTHROPIC_REFRESH_ROTATED = 'sk-ant-oat-refresh-rotated-secret';
const OPENAI_REFRESH_ROTATED = 'sk-openai-oat-refresh-rotated-secret';
const OPENAI_ACCOUNT_ID_ROTATED = 'acct-subscription-test-rotated-456';

type ProviderId = 'anthropic' | 'openai-codex';

interface OAuthCredential {
  type: 'oauth';
  access: string;
  refresh: string;
  expires: number;
}

interface RefreshCapture {
  provider: ProviderId;
  url: string;
  body: string;
}

interface CapturedRequest {
  provider: 'anthropic' | 'openai-codex';
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}

const captured: CapturedRequest[] = [];
let server: Server;
let baseUrl = '';
let failNext: CapturedRequest['provider'] | null = null;

function parsedJson<T>(text: string): T {
  return JSON.parse(text) as T;
}

function encodeBase64Url(json: object) {
  return Buffer.from(JSON.stringify(json)).toString('base64url');
}

function makeCodexAccessToken(expiresMs: number, accountId = OPENAI_ACCOUNT_ID) {
  return [
    encodeBase64Url({ alg: 'none', typ: 'JWT' }),
    encodeBase64Url({
      exp: Math.floor(expiresMs / 1000),
      [OPENAI_AUTH_NAMESPACE]: {
        chatgpt_account_id: accountId,
        chatgpt_plan_type: 'plus',
      },
    }),
    'sig',
  ].join('.');
}

function makeAnthropicAccessToken(label = 'local-subscription-test-secret') {
  return `sk-ant-oat-${label}`;
}

function bodyToText(body: BodyInit | null | undefined) {
  if (!body) return '';
  if (typeof body === 'string') return body;
  if (body instanceof URLSearchParams) return body.toString();
  if (body instanceof Uint8Array) return Buffer.from(body).toString('utf8');
  return String(body);
}

function readOAuthStore(authPath: string) {
  return parsedJson<Record<string, OAuthCredential>>(readFileSync(authPath, 'utf8'));
}

function writeOAuthStore(authPath: string, credentials: Record<string, OAuthCredential>) {
  writeFileSync(authPath, JSON.stringify(credentials, null, 2), { mode: 0o600 });
}

function installRefreshInterceptor(
  rotated: Record<ProviderId, OAuthCredential>,
  requests: RefreshCapture[],
) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === ANTHROPIC_TOKEN_URL) {
      requests.push({ provider: 'anthropic', url, body: bodyToText(init?.body) });
      return new Response(
        JSON.stringify({
          access_token: rotated.anthropic.access,
          refresh_token: rotated.anthropic.refresh,
          expires_in: Math.max(1, Math.floor((rotated.anthropic.expires - Date.now()) / 1000)),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url === OPENAI_CODEX_TOKEN_URL) {
      requests.push({ provider: 'openai-codex', url, body: bodyToText(init?.body) });
      return new Response(
        JSON.stringify({
          access_token: rotated['openai-codex'].access,
          refresh_token: rotated['openai-codex'].refresh,
          expires_in: Math.max(
            1,
            Math.floor((rotated['openai-codex'].expires - Date.now()) / 1000),
          ),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return originalFetch(input, init);
  }) as typeof globalThis.fetch;
  return () => {
    globalThis.fetch = originalFetch;
  };
}

function decodeBody(buffer: Buffer, headers: IncomingMessage['headers']) {
  const encoding = String(headers['content-encoding'] ?? '').toLowerCase();
  if (
    encoding === 'zstd' &&
    typeof (zlib as typeof zlib & { zstdDecompressSync?: (b: Buffer) => Buffer })
      .zstdDecompressSync === 'function'
  ) {
    return (
      (zlib as typeof zlib & { zstdDecompressSync: (b: Buffer) => Buffer }).zstdDecompressSync(
        buffer,
      ) ?? buffer
    ).toString('utf8');
  }
  return buffer.toString('utf8');
}

function anthropicSseBody(model: string) {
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

function codexSseBody(model: string) {
  const events = [
    { type: 'response.created', response: { id: 'resp_test_1' } },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: {
        type: 'message',
        id: 'msg_test_1',
        role: 'assistant',
        content: [],
        status: 'in_progress',
      },
    },
    {
      type: 'response.output_text.delta',
      output_index: 0,
      delta: 'ok',
    },
    {
      type: 'response.output_item.done',
      output_index: 0,
      item: {
        type: 'message',
        id: 'msg_test_1',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: 'ok', annotations: [] }],
      },
    },
    {
      type: 'response.done',
      response: {
        id: 'resp_test_1',
        model,
        status: 'completed',
        usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 },
      },
    },
  ];
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const provider =
      req.url === '/v1/messages'
        ? 'anthropic'
        : req.url === '/codex/responses'
          ? 'openai-codex'
          : null;
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    req.on('end', () => {
      if (!provider) {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('not found');
        return;
      }

      const body = decodeBody(Buffer.concat(chunks), req.headers);
      captured.push({
        provider,
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body,
      });

      if (failNext === provider) {
        failNext = null;
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              code: 'invalid_token',
              message:
                `${provider} upstream rejected auth; ` +
                `authorization=${String(req.headers.authorization ?? '')}; ` +
                `body=${body}`,
            },
          }),
        );
        return;
      }

      let model = provider === 'anthropic' ? 'claude-sonnet-4-6' : 'gpt-5.5';
      try {
        model = JSON.parse(body)?.model ?? model;
      } catch {
        // keep default
      }

      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
      });
      res.end(provider === 'anthropic' ? anthropicSseBody(model) : codexSseBody(model));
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

describe('Pi subscription OAuth transport — explicit anthropic/openai-codex routes', () => {
  let vault: string;
  let authPath: string;
  let anthropicAccess: string;
  let codexAccess: string;
  let originalFetch: typeof globalThis.fetch;
  const savedEnv = {
    ORION_VAULT_ROOT: process.env.ORION_VAULT_ROOT,
    CODEX_HOME: process.env.CODEX_HOME,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    ANTHROPIC_OAUTH_TOKEN: process.env.ANTHROPIC_OAUTH_TOKEN,
    ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
    ANTHROPIC_AUTH_TOKEN: process.env.ANTHROPIC_AUTH_TOKEN,
  };

  beforeEach(() => {
    resetModelRegistry();
    captured.length = 0;
    failNext = null;
    originalFetch = globalThis.fetch;

    vault = mkdtempSync(join(tmpdir(), 'orion-subscription-oauth-transport-'));
    process.env.ORION_VAULT_ROOT = vault;
    process.env.CODEX_HOME = join(vault, 'empty-codex-home');
    mkdirSync(process.env.CODEX_HOME, { recursive: true, mode: 0o700 });

    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_OAUTH_TOKEN;
    delete process.env.ANTHROPIC_BASE_URL;
    delete process.env.ANTHROPIC_AUTH_TOKEN;

    const expires = Date.now() + 60 * 60 * 1000;
    anthropicAccess = makeAnthropicAccessToken();
    codexAccess = makeCodexAccessToken(expires);

    authPath = getPiOAuthAuthPath();
    mkdirSync(dirname(authPath), { recursive: true, mode: 0o700 });
    writeOAuthStore(authPath, {
      anthropic: {
        type: 'oauth',
        access: anthropicAccess,
        refresh: ANTHROPIC_REFRESH,
        expires,
      },
      'openai-codex': {
        type: 'oauth',
        access: codexAccess,
        refresh: OPENAI_REFRESH,
        expires,
      },
    });
  });

  afterEach(() => {
    resetModelRegistry();
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key as keyof typeof process.env];
      else process.env[key as keyof typeof process.env] = value;
    }
    rmSync(vault, { recursive: true, force: true });
  });

  it('explicit anthropic route stays subscription-owned, reads the shared auth file, and sends OAuth bearer headers to the local capture server', async () => {
    const anthropicRoute = resolvePiModelRoute('anthropic/claude-sonnet-4-6');
    expect(anthropicRoute.provider).toBe('anthropic');
    expect(anthropicRoute.provider).not.toBe(ORION_ANTHROPIC_PROVIDER);

    const { modelRegistry, authStorage } = getOrCreateModelRegistry();
    modelRegistry.registerProvider('anthropic', { baseUrl });

    const model = modelRegistry.find('anthropic', 'claude-sonnet-4-6');
    expect(model).toBeTruthy();
    expect(model.provider).toBe('anthropic');
    expect(model.baseUrl).toBe(baseUrl);
    expect(authStorage.get('anthropic')).toMatchObject({ type: 'oauth', access: anthropicAccess });
    expect(modelRegistry.isUsingOAuth(model)).toBe(true);

    const auth = await modelRegistry.getApiKeyAndHeaders(model);
    expect(auth.ok).toBe(true);
    expect(auth.apiKey).toBe(anthropicAccess);

    const anthropicApi = await import(
      /* @vite-ignore */ sidecarPackageUrl('@earendil-works/pi-ai', 'api/anthropic-messages.js')
    );
    const result = await anthropicApi
      .streamSimple(
        model,
        {
          messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }],
        },
        { apiKey: auth.apiKey, headers: auth.headers },
      )
      .result();
    expect(result.stopReason).toBe('stop');

    expect(captured).toHaveLength(1);
    const request = captured[0];
    expect(request.provider).toBe('anthropic');
    expect(request.method).toBe('POST');
    expect(request.url).toBe('/v1/messages');
    expect(request.headers.authorization).toBe(`Bearer ${anthropicAccess}`);
    const anthropicBeta = String(request.headers['anthropic-beta'] ?? '');
    expect(anthropicBeta).toContain('oauth-2025-04-20');
    expect(anthropicBeta).toContain('claude-code-20250219');
    expect(request.headers['x-app']).toBe('cli');
    expect(String(request.headers['user-agent'] ?? '')).toContain('claude-cli/');
    expect(String(request.headers['x-api-key'] ?? '')).toBe('');
    const body = parsedJson<{
      model: string;
      messages: Array<{ role: string; content: Array<{ type: string; text?: string }> }>;
      stream: boolean;
    }>(request.body);
    expect(body.model).toBe('claude-sonnet-4-6');
    expect(body.stream).toBe(true);
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0]?.role).toBe('user');
    expect(body.messages[0]?.content).toHaveLength(1);
    expect(body.messages[0]?.content[0]).toMatchObject({ type: 'text', text: 'hi' });
    expect(request.body).not.toContain(anthropicAccess);
    expect(request.body).not.toContain(ANTHROPIC_REFRESH);
  });

  it('explicit openai-codex route stays subscription-owned, reads the shared auth file, and sends Codex bearer headers to the local capture server', async () => {
    const codexRoute = resolvePiModelRoute('openai-codex/gpt-5.5');
    expect(codexRoute.provider).toBe('openai-codex');
    expect(codexRoute.provider).not.toBe(ORION_ANTHROPIC_PROVIDER);

    const { modelRegistry, authStorage } = getOrCreateModelRegistry();
    modelRegistry.registerProvider('openai-codex', { baseUrl });

    const model = modelRegistry.find('openai-codex', 'gpt-5.5');
    expect(model).toBeTruthy();
    expect(model.provider).toBe('openai-codex');
    expect(model.baseUrl).toBe(baseUrl);
    expect(authStorage.get('openai-codex')).toMatchObject({ type: 'oauth', access: codexAccess });
    expect(modelRegistry.isUsingOAuth(model)).toBe(true);

    const auth = await modelRegistry.getApiKeyAndHeaders(model);
    expect(auth.ok).toBe(true);
    expect(auth.apiKey).toBe(codexAccess);

    const codexApi = await import(
      /* @vite-ignore */ sidecarPackageUrl('@earendil-works/pi-ai', 'api/openai-codex-responses.js')
    );
    const result = await codexApi
      .streamSimple(
        model,
        {
          systemPrompt: 'You are a helpful assistant.',
          messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }],
        },
        { apiKey: auth.apiKey, headers: auth.headers, transport: 'sse' },
      )
      .result();
    expect(result.stopReason).toBe('stop');

    expect(captured).toHaveLength(1);
    const request = captured[0];
    expect(request.provider).toBe('openai-codex');
    expect(request.method).toBe('POST');
    expect(request.url).toBe('/codex/responses');
    expect(request.headers.authorization).toBe(`Bearer ${codexAccess}`);
    expect(request.headers['chatgpt-account-id']).toBe(OPENAI_ACCOUNT_ID);
    expect(request.headers['openai-beta']).toBe('responses=experimental');
    expect(request.headers.originator).toBe('pi');
    const body = parsedJson<{
      model: string;
      input: Array<{ role: string; content: Array<{ type: string; text?: string }> }>;
      stream: boolean;
    }>(request.body);
    expect(body.model).toBe('gpt-5.5');
    expect(body.stream).toBe(true);
    expect(body.input).toHaveLength(1);
    expect(body.input[0]?.role).toBe('user');
    expect(body.input[0]?.content).toEqual([{ type: 'input_text', text: 'hi' }]);
    expect(request.body).not.toContain(codexAccess);
    expect(request.body).not.toContain(OPENAI_REFRESH);
  });

  it('expired anthropic OAuth refresh rotates the shared auth store and the next local request uses the rotated bearer', async () => {
    const expiredAt = Date.now() - 60_000;
    const rotatedAnthropicAccess = makeAnthropicAccessToken('rotated-subscription-test-secret');
    const rotatedCodexAccess = makeCodexAccessToken(Date.now() + 60 * 60 * 1000);
    writeOAuthStore(authPath, {
      anthropic: {
        type: 'oauth',
        access: makeAnthropicAccessToken('expired-subscription-test-secret'),
        refresh: ANTHROPIC_REFRESH,
        expires: expiredAt,
      },
      'openai-codex': {
        type: 'oauth',
        access: codexAccess,
        refresh: OPENAI_REFRESH,
        expires: Date.now() + 60 * 60 * 1000,
      },
    });
    const refreshRequests: RefreshCapture[] = [];
    const restoreFetch = installRefreshInterceptor(
      {
        anthropic: {
          type: 'oauth',
          access: rotatedAnthropicAccess,
          refresh: ANTHROPIC_REFRESH_ROTATED,
          expires: Date.now() + 60 * 60 * 1000,
        },
        'openai-codex': {
          type: 'oauth',
          access: rotatedCodexAccess,
          refresh: OPENAI_REFRESH_ROTATED,
          expires: Date.now() + 60 * 60 * 1000,
        },
      },
      refreshRequests,
    );

    try {
      const { modelRegistry, authStorage } = getOrCreateModelRegistry();
      modelRegistry.registerProvider('anthropic', { baseUrl });
      const model = modelRegistry.find('anthropic', 'claude-sonnet-4-6');
      const auth = await modelRegistry.getApiKeyAndHeaders(model);
      expect(auth.ok).toBe(true);
      expect(auth.apiKey).toBe(rotatedAnthropicAccess);

      expect(refreshRequests).toHaveLength(1);
      expect(refreshRequests[0]).toMatchObject({ provider: 'anthropic', url: ANTHROPIC_TOKEN_URL });
      const refreshBody = parsedJson<{
        grant_type: string;
        refresh_token: string;
        client_id: string;
      }>(refreshRequests[0]?.body ?? '{}');
      expect(refreshBody.grant_type).toBe('refresh_token');
      expect(refreshBody.refresh_token).toBe(ANTHROPIC_REFRESH);
      expect(typeof refreshBody.client_id).toBe('string');

      expect(authStorage.get('anthropic')).toMatchObject({
        type: 'oauth',
        access: rotatedAnthropicAccess,
        refresh: ANTHROPIC_REFRESH_ROTATED,
      });
      const persisted = readOAuthStore(authPath).anthropic;
      expect(persisted).toMatchObject({
        type: 'oauth',
        access: rotatedAnthropicAccess,
        refresh: ANTHROPIC_REFRESH_ROTATED,
      });
      expect(persisted?.refresh).not.toBe(ANTHROPIC_REFRESH);

      const scrubbedRefreshError = String(
        scrubCredentialShapes(
          `anthropic refresh failed old=${ANTHROPIC_REFRESH} new=${ANTHROPIC_REFRESH_ROTATED} authorization=Bearer ${rotatedAnthropicAccess}`,
        ) ?? '',
      );
      expect(scrubbedRefreshError).not.toContain(ANTHROPIC_REFRESH);
      expect(scrubbedRefreshError).not.toContain(ANTHROPIC_REFRESH_ROTATED);
      expect(scrubbedRefreshError).not.toContain(`Bearer ${rotatedAnthropicAccess}`);

      resetModelRegistry();
      captured.length = 0;
      const { modelRegistry: reloadedRegistry, authStorage: reloadedStorage } = getOrCreateModelRegistry();
      reloadedRegistry.registerProvider('anthropic', { baseUrl });
      expect(reloadedStorage.get('anthropic')).toMatchObject({
        type: 'oauth',
        access: rotatedAnthropicAccess,
        refresh: ANTHROPIC_REFRESH_ROTATED,
      });
      const reloadedModel = reloadedRegistry.find('anthropic', 'claude-sonnet-4-6');
      const reloadedAuth = await reloadedRegistry.getApiKeyAndHeaders(reloadedModel);
      expect(reloadedAuth.ok).toBe(true);
      expect(reloadedAuth.apiKey).toBe(rotatedAnthropicAccess);
      expect(refreshRequests).toHaveLength(1);

      const anthropicApi = await import(
        /* @vite-ignore */ sidecarPackageUrl('@earendil-works/pi-ai', 'api/anthropic-messages.js')
      );
      const result = await anthropicApi
        .streamSimple(
          reloadedModel,
          {
            messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }],
          },
          { apiKey: reloadedAuth.apiKey, headers: reloadedAuth.headers },
        )
        .result();
      expect(result.stopReason).toBe('stop');
      expect(captured).toHaveLength(1);
      expect(captured[0]?.headers.authorization).toBe(`Bearer ${rotatedAnthropicAccess}`);
    } finally {
      restoreFetch();
    }
  });

  it('expired openai-codex OAuth refresh rotates the shared auth store and the next local request uses the rotated bearer', async () => {
    const expiredAt = Date.now() - 60_000;
    const rotatedCodexAccess = makeCodexAccessToken(
      Date.now() + 60 * 60 * 1000,
      OPENAI_ACCOUNT_ID_ROTATED,
    );
    writeOAuthStore(authPath, {
      anthropic: {
        type: 'oauth',
        access: anthropicAccess,
        refresh: ANTHROPIC_REFRESH,
        expires: Date.now() + 60 * 60 * 1000,
      },
      'openai-codex': {
        type: 'oauth',
        access: makeCodexAccessToken(expiredAt, OPENAI_ACCOUNT_ID),
        refresh: OPENAI_REFRESH,
        expires: expiredAt,
      },
    });
    const refreshRequests: RefreshCapture[] = [];
    const restoreFetch = installRefreshInterceptor(
      {
        anthropic: {
          type: 'oauth',
          access: makeAnthropicAccessToken('rotated-control-secret'),
          refresh: ANTHROPIC_REFRESH_ROTATED,
          expires: Date.now() + 60 * 60 * 1000,
        },
        'openai-codex': {
          type: 'oauth',
          access: rotatedCodexAccess,
          refresh: OPENAI_REFRESH_ROTATED,
          expires: Date.now() + 60 * 60 * 1000,
        },
      },
      refreshRequests,
    );

    try {
      const { modelRegistry, authStorage } = getOrCreateModelRegistry();
      modelRegistry.registerProvider('openai-codex', { baseUrl });
      const model = modelRegistry.find('openai-codex', 'gpt-5.5');
      const auth = await modelRegistry.getApiKeyAndHeaders(model);
      expect(auth.ok).toBe(true);
      expect(auth.apiKey).toBe(rotatedCodexAccess);

      expect(refreshRequests).toHaveLength(1);
      expect(refreshRequests[0]).toMatchObject({
        provider: 'openai-codex',
        url: OPENAI_CODEX_TOKEN_URL,
      });
      expect(refreshRequests[0]?.body).toContain('grant_type=refresh_token');
      expect(refreshRequests[0]?.body).toContain(
        `refresh_token=${encodeURIComponent(OPENAI_REFRESH)}`,
      );
      expect(refreshRequests[0]?.body).toContain('client_id=');

      expect(authStorage.get('openai-codex')).toMatchObject({
        type: 'oauth',
        access: rotatedCodexAccess,
        refresh: OPENAI_REFRESH_ROTATED,
      });
      const persisted = readOAuthStore(authPath)['openai-codex'];
      expect(persisted).toMatchObject({
        type: 'oauth',
        access: rotatedCodexAccess,
        refresh: OPENAI_REFRESH_ROTATED,
      });
      expect(persisted?.refresh).not.toBe(OPENAI_REFRESH);

      const scrubbedRefreshError = String(
        scrubCredentialShapes(
          `openai refresh failed old=${OPENAI_REFRESH} new=${OPENAI_REFRESH_ROTATED} authorization=Bearer ${rotatedCodexAccess}`,
        ) ?? '',
      );
      expect(scrubbedRefreshError).not.toContain(OPENAI_REFRESH);
      expect(scrubbedRefreshError).not.toContain(OPENAI_REFRESH_ROTATED);
      expect(scrubbedRefreshError).not.toContain(`Bearer ${rotatedCodexAccess}`);

      resetModelRegistry();
      captured.length = 0;
      const { modelRegistry: reloadedRegistry, authStorage: reloadedStorage } = getOrCreateModelRegistry();
      reloadedRegistry.registerProvider('openai-codex', { baseUrl });
      expect(reloadedStorage.get('openai-codex')).toMatchObject({
        type: 'oauth',
        access: rotatedCodexAccess,
        refresh: OPENAI_REFRESH_ROTATED,
      });
      const reloadedModel = reloadedRegistry.find('openai-codex', 'gpt-5.5');
      const reloadedAuth = await reloadedRegistry.getApiKeyAndHeaders(reloadedModel);
      expect(reloadedAuth.ok).toBe(true);
      expect(reloadedAuth.apiKey).toBe(rotatedCodexAccess);
      expect(refreshRequests).toHaveLength(1);

      const codexApi = await import(
        /* @vite-ignore */ sidecarPackageUrl('@earendil-works/pi-ai', 'api/openai-codex-responses.js')
      );
      const result = await codexApi
        .streamSimple(
          reloadedModel,
          {
            systemPrompt: 'You are a helpful assistant.',
            messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }],
          },
          { apiKey: reloadedAuth.apiKey, headers: reloadedAuth.headers, transport: 'sse' },
        )
        .result();
      expect(result.stopReason).toBe('stop');
      expect(captured).toHaveLength(1);
      expect(captured[0]?.headers.authorization).toBe(`Bearer ${rotatedCodexAccess}`);
      expect(captured[0]?.headers['chatgpt-account-id']).toBe(OPENAI_ACCOUNT_ID_ROTATED);
    } finally {
      restoreFetch();
    }
  });

  it("never leaks subscription secrets past Orion's Pi scrub boundary for explicit anthropic and openai-codex routes", async () => {
    const { modelRegistry } = getOrCreateModelRegistry();
    modelRegistry.registerProvider('anthropic', { baseUrl });
    modelRegistry.registerProvider('openai-codex', { baseUrl });

    const anthropicModel = modelRegistry.find('anthropic', 'claude-sonnet-4-6');
    const codexModel = modelRegistry.find('openai-codex', 'gpt-5.5');
    const [anthropicAuth, codexAuth] = await Promise.all([
      modelRegistry.getApiKeyAndHeaders(anthropicModel),
      modelRegistry.getApiKeyAndHeaders(codexModel),
    ]);

    const [anthropicApi, codexApi] = await Promise.all([
      import(
        /* @vite-ignore */ sidecarPackageUrl('@earendil-works/pi-ai', 'api/anthropic-messages.js')
      ),
      import(
        /* @vite-ignore */ sidecarPackageUrl(
          '@earendil-works/pi-ai',
          'api/openai-codex-responses.js',
        )
      ),
    ]);

    failNext = 'anthropic';
    const anthropicResult = await anthropicApi
      .streamSimple(
        anthropicModel,
        {
          messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }],
        },
        { apiKey: anthropicAuth.apiKey, headers: anthropicAuth.headers },
      )
      .result();
    expect(anthropicResult.stopReason).toBe('error');
    const rawAnthropicError = String(anthropicResult.errorMessage ?? '');
    expect(rawAnthropicError).toContain(`Bearer ${anthropicAccess}`);
    expect(rawAnthropicError).toContain('body={\\"model\\":\\"claude-sonnet-4-6\\"');
    const surfacedAnthropicError = String(scrubCredentialShapes(rawAnthropicError) ?? '');
    expect(surfacedAnthropicError).toContain('anthropic upstream rejected auth');
    expect(surfacedAnthropicError).not.toContain(anthropicAccess);
    expect(surfacedAnthropicError).not.toContain(ANTHROPIC_REFRESH);
    expect(surfacedAnthropicError).not.toContain(`Bearer ${anthropicAccess}`);

    failNext = 'openai-codex';
    const codexResult = await codexApi
      .streamSimple(
        codexModel,
        {
          systemPrompt: 'You are a helpful assistant.',
          messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }],
        },
        { apiKey: codexAuth.apiKey, headers: codexAuth.headers, transport: 'sse' },
      )
      .result();
    expect(codexResult.stopReason).toBe('error');
    const rawCodexError = String(codexResult.errorMessage ?? '');
    expect(rawCodexError).toContain(`Bearer ${codexAccess}`);
    expect(rawCodexError).toContain('body={"model":"gpt-5.5"');
    const surfacedCodexError = String(scrubCredentialShapes(rawCodexError) ?? '');
    expect(surfacedCodexError).toContain('openai-codex upstream rejected auth');
    expect(surfacedCodexError).not.toContain(codexAccess);
    expect(surfacedCodexError).not.toContain(OPENAI_REFRESH);
    expect(surfacedCodexError).not.toContain(`Bearer ${codexAccess}`);
  });
});
