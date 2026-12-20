import { describe, expect, it } from 'vitest';

import {
  classifyAuth,
  classifyTransport,
  normalizeServerEntry,
  redactServerEntry,
  validateServerEntry,
} from '../../../../src-tauri/sidecar/config/mcp-canonical.mjs';

describe('mcp-canonical classifiers', () => {
  it('classifies explicit transports without silently defaulting bare URLs', () => {
    expect(classifyTransport({ url: 'https://example.test/mcp', type: 'http' })).toEqual({
      transport: 'http',
      implicit: false,
    });
    expect(classifyTransport({ url: 'https://example.test/mcp' })).toEqual({
      transport: 'unprobed',
      implicit: true,
    });
    expect(classifyTransport({ command: 'npx' })).toEqual({
      transport: 'stdio',
      implicit: false,
    });
  });

  it('classifies registered OAuth separately from DCR OAuth', () => {
    expect(classifyAuth({ url: 'https://example.test/mcp', auth: 'oauth' })).toBe('oauth-dcr');
    expect(
      classifyAuth({
        url: 'https://example.test/mcp',
        auth: 'oauth',
        oauthClient: { clientId: 'client', secretRef: 'keychain:mcp-oauth-client:google' },
      }),
    ).toBe('oauth-registered');
  });

  it('normalizes a persisted entry into a canonical read model', () => {
    const record = normalizeServerEntry(
      'google-drive',
      {
        url: 'https://drive.example/mcp',
        type: 'http',
        auth: 'oauth',
        oauthClient: {
          clientId: 'public-client-id',
          secretRef: 'keychain:mcp-oauth-client:google-drive',
          scopes: ['drive.readonly'],
          redirect: 'loopback',
        },
      },
      'vault',
    );

    expect(record).toMatchObject({
      slug: 'google-drive',
      source: 'vault',
      transport: 'http',
      authClass: 'oauth-registered',
      endpoint: 'https://drive.example/mcp',
      secretRefs: ['keychain:mcp-oauth-client:google-drive'],
      exposure: {
        claude: { exposed: false, reason: 'not-evaluated' },
        pi: { mode: 'excluded', reason: 'not-evaluated' },
      },
    });
  });

  it('normalizes legacy plaintext header/env values as redacted fields', () => {
    const record = normalizeServerEntry(
      'legacy',
      {
        url: 'https://legacy.example/mcp',
        type: 'http',
        headers: { Authorization: 'Bearer secret' },
        env: { TOKEN: 'secret', SAFE_REF: '$ORION_CONNECTOR_MCP_LEGACY' },
      },
      'vault',
    );

    expect(JSON.stringify(record)).not.toContain('Bearer secret');
    expect(record.headers.Authorization).toBe('<redacted>');
    expect(record.env.TOKEN).toBe('<redacted>');
    expect(record.env.SAFE_REF).toBe('$ORION_CONNECTOR_MCP_LEGACY');
    expect(record.secretRefs).toEqual(['env:ORION_CONNECTOR_MCP_LEGACY']);
    expect(record.flags).toContain('plaintext-secret');
  });
});

describe('mcp-canonical validation', () => {
  it('accepts safe remote and stdio shapes', () => {
    expect(validateServerEntry('remote_ok', { url: 'https://example.test/mcp', type: 'http' })).toEqual({ ok: true });
    expect(validateServerEntry('local_ok', { url: 'http://localhost:8787/mcp', type: 'http' })).toEqual({ ok: true });
    expect(validateServerEntry('stdio_ok', { command: 'npx', args: ['-y', 'pkg'] })).toEqual({ ok: true });
  });

  it('rejects invalid slugs, implicit transport, insecure URLs, and empty commands', () => {
    const invalid = validateServerEntry('Bad Name', { url: 'http://example.test/mcp' });
    expect(invalid.ok).toBe(false);
    expect(invalid.errors.map((e: any) => e.code)).toEqual(
      expect.arrayContaining(['invalid-slug', 'missing-explicit-transport', 'insecure-url']),
    );

    const stdio = validateServerEntry('stdio_bad', { command: '   ' });
    expect(stdio.ok).toBe(false);
    expect(stdio.errors.map((e: any) => e.code)).toContain('missing-endpoint-or-command');
  });

  it('rejects plaintext header and env secret values on the safe path', () => {
    const result = validateServerEntry('secret_bad', {
      url: 'https://example.test/mcp',
      type: 'http',
      headers: { Authorization: 'Bearer sk-test' },
      env: { TOKEN: '$ORION_CONNECTOR_MCP_SECRET_BAD' },
    });

    expect(result.ok).toBe(false);
    expect(result.errors).toContainEqual(
      expect.objectContaining({ field: 'headers.Authorization', code: 'plaintext-secret' }),
    );
  });

  it('accepts Authorization Bearer values when the token is an env reference', () => {
    expect(
      validateServerEntry('pat_ok', {
        url: 'https://example.test/mcp',
        type: 'http',
        headers: { Authorization: 'Bearer $ORION_CONNECTOR_MCP_PAT_OK' },
      }),
    ).toEqual({ ok: true });

    const { entry, flags } = redactServerEntry({
      headers: { Authorization: 'Bearer ${ORION_CONNECTOR_MCP_PAT_OK}' },
    });
    expect(entry.headers.Authorization).toBe('Bearer ${ORION_CONNECTOR_MCP_PAT_OK}');
    expect(flags).not.toContain('plaintext-secret');
  });

  it('shape-checks registered OAuth client metadata', () => {
    const result = validateServerEntry('google', {
      url: 'https://google.example/mcp',
      type: 'http',
      auth: 'oauth',
      oauthClient: {
        clientId: '',
        scopes: ['ok', 123],
        redirect: 'custom',
        secretRef: 'plaintext',
      },
    });

    expect(result.ok).toBe(false);
    expect(result.errors.map((e: any) => e.code)).toEqual(
      expect.arrayContaining(['missing-client-id', 'invalid-scopes', 'invalid-redirect', 'invalid-secret-ref']),
    );
  });

  it('redacts persisted literals without mutating the original object', () => {
    const raw = { headers: { Authorization: 'Bearer secret' }, env: { TOKEN: '$TOKEN' } };
    const { entry, flags } = redactServerEntry(raw);

    expect(entry.headers.Authorization).toBe('<redacted>');
    expect(entry.env.TOKEN).toBe('$TOKEN');
    expect(flags).toContain('plaintext-secret');
    expect(raw.headers.Authorization).toBe('Bearer secret');
  });
});
