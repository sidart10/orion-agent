/**
 * MCP error sanitize tests — PLAN-mcp-production-grade-connection §P1-5.
 *
 * Covers the Hermes-ported nested-error flatten (`flattenErrorMessages`) and
 * credential redaction (`redactCredentials` / `sanitizeError`) wired into
 * external-mcp-manager.mjs's error-surfacing path.
 *
 * Deterministic: pure functions, no timers, no network, no fs.
 */

import { describe, it, expect } from 'vitest';

import {
  flattenErrorMessages,
  redactCredentials,
  sanitizeError,
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore — .mjs module without a .d.ts
} from '../../../../src-tauri/sidecar/engine/mcp-error-sanitize.mjs';

describe('redactCredentials()', () => {
  it('redacts a Bearer token but keeps the scheme', () => {
    const out = redactCredentials('Authorization: Bearer sk-abc123DEF456ghi789');
    expect(out).not.toContain('sk-abc123DEF456ghi789');
    expect(out).toContain('Bearer [REDACTED]');
  });

  it('redacts an api-key key:value pair, preserving the key name', () => {
    const out = redactCredentials('request failed with api_key: supersecretvalue123');
    expect(out).not.toContain('supersecretvalue123');
    expect(out).toContain('[REDACTED]');
    expect(out).toContain('api_key');
  });

  it('redacts x-api-key=value', () => {
    const out = redactCredentials('header x-api-key=AKIAIOSFODNN7EXAMPLE sent');
    expect(out).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(out).toContain('[REDACTED]');
  });

  it('redacts token / secret / password / client_secret pairs', () => {
    expect(redactCredentials('token=abc123xyz')).not.toContain('abc123xyz');
    expect(redactCredentials('secret: hunter2value')).not.toContain('hunter2value');
    expect(redactCredentials('password=p@ssw0rd!')).not.toContain('p@ssw0rd!');
    expect(redactCredentials('client_secret: GOCSPX-abc123def')).not.toContain(
      'GOCSPX-abc123def',
    );
  });

  it('redacts URL userinfo (https://user:pass@host) but keeps scheme + host', () => {
    const out = redactCredentials('connect to https://admin:s3cr3tPw@mcp.example.com/api failed');
    expect(out).not.toContain('s3cr3tPw');
    expect(out).not.toContain('admin:s3cr3tPw');
    expect(out).toContain('https://[REDACTED]@mcp.example.com');
    // hostname is preserved for diagnosis
    expect(out).toContain('mcp.example.com');
  });

  it('redacts query-string secrets but keeps the rest of the URL', () => {
    const out = redactCredentials(
      'GET https://host.example/api?foo=bar&token=eyJsecret123&api_key=zzz999 -> 401',
    );
    expect(out).not.toContain('eyJsecret123');
    expect(out).not.toContain('zzz999');
    // non-secret param survives
    expect(out).toContain('foo=bar');
    // status code preserved
    expect(out).toContain('401');
    expect(out).toContain('token=[REDACTED]');
    expect(out).toContain('api_key=[REDACTED]');
  });

  it('redacts a non-Bearer Authorization scheme value (Token) entirely', () => {
    const out = redactCredentials('Authorization: Token abc123secret and then more text');
    expect(out).not.toContain('abc123secret');
    expect(out).toContain('Authorization: [REDACTED]');
    // surrounding prose is preserved
    expect(out).toContain('more text');
  });

  it('redacts a non-Bearer Authorization scheme inside a JSON/quoted body', () => {
    // GitHub (`Authorization: token ghp_...`) / DRF (`Token ...`) reflected in a
    // server response body — the closing key-quote defeated the bare pattern.
    expect(redactCredentials('{"authorization":"token ghp_PAT_LEAK123"}')).toBe(
      '{"authorization":"[REDACTED]"}',
    );
    expect(redactCredentials("{'authorization':'Token 9c0d2eDRFLEAK'}")).toBe(
      "{'authorization':'[REDACTED]'}",
    );
    // a quoted Bearer value is harmlessly masked too (no leak)
    expect(redactCredentials('{"authorization":"Bearer brrLEAK"}')).not.toContain('brrLEAK');
  });

  it('redacts a JSON Authorization value surfaced through a nested error cause', () => {
    const out = sanitizeError(
      new Error('connect failed', {
        cause: Object.assign(
          new Error('Error POSTing to endpoint: {"sent_headers":{"authorization":"token ghp_NESTED_LEAK"}}'),
          { name: 'StreamableHTTPError' },
        ),
      }),
    );
    expect(out).not.toContain('ghp_NESTED_LEAK');
    expect(out).toContain('[REDACTED]');
    expect(out).toContain('connect failed'); // outer message survives
  });

  it('does not double-mask an already-redacted value (no stray bracket)', () => {
    // userinfo + query-secret + generic-key patterns all touch this URL; the
    // result must not contain a doubled "]]" placeholder.
    const out = redactCredentials('https://u:p@notion.com/v1?token=T&x=1');
    expect(out).not.toContain('[REDACTED]]');
    expect(out).toBe('https://[REDACTED]@notion.com/v1?token=[REDACTED]&x=1');
  });

  it('redacts Basic auth', () => {
    const out = redactCredentials('Authorization: Basic dXNlcjpwYXNzd29yZA==');
    expect(out).not.toContain('dXNlcjpwYXNzd29yZA==');
    expect(out).toContain('Basic [REDACTED]');
  });

  // Quote-aware redaction — JSON/quoted credential bodies put a closing quote
  // between the key word and the `:`, which the bare `key:value` pattern misses.
  // These are the REACHABLE leaks: a remote MCP server's raw JSON body surfaces
  // through StreamableHTTPClientTransport → flattenErrorMessages.
  it('redacts a JSON double-quoted "api_key":"value" pair, keeping the key + quotes', () => {
    const out = redactCredentials('{"api_key":"sk-live-ABC123SECRET"}');
    expect(out).not.toContain('sk-live-ABC123SECRET');
    expect(out).toBe('{"api_key":"[REDACTED]"}');
  });

  it('redacts a JSON double-quoted "token":"value" pair', () => {
    const out = redactCredentials('{"token":"tok-XYZ789SECRET"}');
    expect(out).not.toContain('tok-XYZ789SECRET');
    expect(out).toBe('{"token":"[REDACTED]"}');
  });

  it('redacts single-quoted \'api_key\':\'value\'', () => {
    const out = redactCredentials("{'api_key':'sk-single-SECRET'}");
    expect(out).not.toContain('sk-single-SECRET');
    expect(out).toBe("{'api_key':'[REDACTED]'}");
  });

  it('redacts a bare-key but quoted-value key:"value" form', () => {
    const out = redactCredentials('x-api-key:"abc123secretVALUE"');
    expect(out).not.toContain('abc123secretVALUE');
    expect(out).toBe('x-api-key:"[REDACTED]"');
  });

  it('redacts "secret"/"password"/"client_secret" in JSON form too', () => {
    expect(redactCredentials('{"secret":"hunter2value"}')).not.toContain('hunter2value');
    expect(redactCredentials('{"password":"p@ssw0rd!"}')).not.toContain('p@ssw0rd!');
    expect(redactCredentials('{"client_secret":"GOCSPX-abc123"}')).not.toContain(
      'GOCSPX-abc123',
    );
  });

  it('redacts a quoted value but leaves a sibling non-credential key intact', () => {
    // x-api-key value masked; benign "error":"unauthorized" + status untouched.
    const out = redactCredentials(
      '{"error":"unauthorized","status":401,"x-api-key":"sk-XKEY-SECRET","token":"tok-TVAL-SECRET"}',
    );
    expect(out).not.toContain('sk-XKEY-SECRET');
    expect(out).not.toContain('tok-TVAL-SECRET');
    expect(out).toContain('"x-api-key":"[REDACTED]"');
    expect(out).toContain('"token":"[REDACTED]"');
    // benign sibling key/value survives (it is not a credential field name)
    expect(out).toContain('"error":"unauthorized"');
    expect(out).toContain('401');
  });

  // LEAK A regression — a quoted value containing a SPACE used to leak in full:
  // the value body class stopped at the first whitespace, the closing-quote
  // backref then failed, the whole match aborted, and NOTHING was redacted.
  // The quoted alternative now consumes up to the matching closing quote.
  it('redacts a double-quoted value containing spaces in full (LEAK A)', () => {
    const out = redactCredentials('{"password":"correct horse battery"}');
    expect(out).not.toContain('correct horse battery');
    expect(out).toBe('{"password":"[REDACTED]"}');
  });

  it('redacts a multi-word client_secret value (LEAK A)', () => {
    const out = redactCredentials('{"client_secret":"two words"}');
    expect(out).not.toContain('two words');
    expect(out).toBe('{"client_secret":"[REDACTED]"}');
  });

  // LEAK B regression — session/cookie credentials were not covered at all.
  it('redacts a Set-Cookie session value, keeping the cookie name + attributes (LEAK B)', () => {
    const out = redactCredentials('Set-Cookie: session=SECRETSESSION123; HttpOnly');
    expect(out).not.toContain('SECRETSESSION123');
    expect(out).toBe('Set-Cookie: session=[REDACTED]; HttpOnly');
  });

  it('redacts a bare session=VALUE cookie/header credential (LEAK B)', () => {
    const out = redactCredentials('session=SECRETSESSION123');
    expect(out).not.toContain('SECRETSESSION123');
    expect(out).toBe('session=[REDACTED]');
  });

  it('redacts a JSON "jwt":"value" pair (LEAK B)', () => {
    const out = redactCredentials('{"jwt":"eyJ.x.y.z"}');
    expect(out).not.toContain('eyJ.x.y.z');
    expect(out).toBe('{"jwt":"[REDACTED]"}');
  });

  it('does NOT redact benign diagnostic text', () => {
    for (const benign of [
      'connect ECONNREFUSED 127.0.0.1:443',
      'request failed: 401 Unauthorized',
      'getaddrinfo ENOTFOUND mcp.example.com',
      'TLS handshake failed for api.notion.com',
      'HTTP 500 Internal Server Error',
      'AbortError: The operation was aborted',
    ]) {
      expect(redactCredentials(benign)).toBe(benign);
    }
  });

  it('is null/undefined/non-string safe', () => {
    expect(redactCredentials(undefined)).toBe('');
    expect(redactCredentials(null)).toBe('');
    expect(redactCredentials(42)).toBe('');
    expect(redactCredentials('')).toBe('');
  });
});

describe('flattenErrorMessages()', () => {
  it('walks a nested .cause chain and surfaces the root cause', () => {
    const root = new Error('ECONNREFUSED 127.0.0.1:443');
    const mid = new Error('fetch failed', { cause: root });
    const outer = new Error('MCP connect failed', { cause: mid });

    const out = flattenErrorMessages(outer);
    expect(out).toContain('MCP connect failed');
    expect(out).toContain('fetch failed');
    expect(out).toContain('ECONNREFUSED 127.0.0.1:443');
  });

  it('flattens an AggregateError errors[]', () => {
    const agg = new AggregateError(
      [new Error('server A down'), new Error('server B timed out')],
      'all transports failed',
    );
    const out = flattenErrorMessages(agg);
    expect(out).toContain('all transports failed');
    expect(out).toContain('server A down');
    expect(out).toContain('server B timed out');
  });

  it('flattens a duck-typed errors[] (ExceptionGroup-style)', () => {
    const grp = Object.assign(new Error('group wrapper'), {
      errors: [new Error('inner one'), new Error('inner two')],
    });
    const out = flattenErrorMessages(grp);
    expect(out).toContain('group wrapper');
    expect(out).toContain('inner one');
    expect(out).toContain('inner two');
  });

  it('is cycle-safe against circular .cause', () => {
    const a = new Error('alpha');
    const b = new Error('beta');
    a.cause = b;
    b.cause = a;

    let out = '';
    expect(() => {
      out = flattenErrorMessages(a);
    }).not.toThrow();
    expect(out).toContain('alpha');
    expect(out).toContain('beta');
  });

  it('dedupes repeated messages', () => {
    const root = new Error('same message');
    const outer = new Error('same message', { cause: root });
    const out = flattenErrorMessages(outer);
    // joined with ' | ' — a single occurrence means no separator
    expect(out).toBe('same message');
  });

  it('handles plain strings and null/undefined', () => {
    expect(flattenErrorMessages('just a string')).toBe('just a string');
    expect(flattenErrorMessages(null)).toBe('');
    expect(flattenErrorMessages(undefined)).toBe('');
  });

  it('includes the error name when it adds signal', () => {
    const out = flattenErrorMessages(new TypeError('bad type'));
    expect(out).toContain('TypeError');
    expect(out).toContain('bad type');
  });
});

describe('sanitizeError()', () => {
  it('flattens AND redacts in one call', () => {
    const root = new Error('upstream rejected api_key=SECRET_TOKEN_123');
    const outer = new Error('fetch failed', { cause: root });

    const out = sanitizeError(outer);
    // flatten: root cause surfaced
    expect(out).toContain('fetch failed');
    expect(out).toContain('upstream rejected');
    // redact: secret gone
    expect(out).not.toContain('SECRET_TOKEN_123');
    expect(out).toContain('[REDACTED]');
  });

  it('redacts a Bearer token buried in a nested cause', () => {
    const root = new Error('401 from Authorization: Bearer ghp_abcdefABCDEF0123456789');
    const outer = new Error('tool call failed', { cause: root });
    const out = sanitizeError(outer);
    expect(out).not.toContain('ghp_abcdefABCDEF0123456789');
    expect(out).toContain('Bearer [REDACTED]');
    // benign status code still present
    expect(out).toContain('401');
  });

  it('is null/undefined safe', () => {
    expect(sanitizeError(null)).toBe('');
    expect(sanitizeError(undefined)).toBe('');
  });

  // REACHABLE leak regression: StreamableHTTPClientTransport throws
  //   `Error POSTing to endpoint: ${await response.text()}`
  // where the raw server body is a JSON object carrying x-api-key / token.
  // flattenErrorMessages surfaces that inner cause; redactCredentials must
  // catch the quoted credentials inside the JSON body.
  it('redacts quoted credentials inside a StreamableHTTPError-shaped inner error body', () => {
    const inner = Object.assign(
      new Error(
        'Error POSTing to endpoint (HTTP 401): {"error":"unauthorized","status":401,"x-api-key":"sk-live-ABC123SECRET","token":"tok-XYZ789SECRET"}',
      ),
      { name: 'StreamableHTTPError' },
    );
    const outer = new Error('connect failed', { cause: inner });

    const out = sanitizeError(outer);

    // both secrets gone
    expect(out).not.toContain('sk-live-ABC123SECRET');
    expect(out).not.toContain('tok-XYZ789SECRET');
    // [REDACTED] present, key + quotes preserved
    expect(out).toContain('[REDACTED]');
    expect(out).toContain('"x-api-key":"[REDACTED]"');
    expect(out).toContain('"token":"[REDACTED]"');
    // benign parts survive: outer message, status code, non-credential field
    expect(out).toContain('connect failed');
    expect(out).toContain('401');
    expect(out).toContain('"error":"unauthorized"');
  });

  it('redacts the exact reviewer fixture (x-api-key in a nested POST-endpoint body)', () => {
    const out = sanitizeError(
      new Error('connect failed', {
        cause: new Error(
          'Error POSTing to endpoint: {"sent_headers":{"x-api-key":"sk-live-ABC123SECRET"}}',
        ),
      }),
    );
    expect(out).toContain('[REDACTED]');
    expect(out).not.toContain('sk-live-ABC123SECRET');
  });

  // Round-2 regression — a StreamableHTTPError-shaped cause whose body carries
  // BOTH a set-cookie session credential (LEAK B) and a space-containing
  // password value (LEAK A). Before the round-2 fixes, both leaked through.
  it('redacts a set-cookie session AND a spaced password in a nested sent_headers body', () => {
    const out = sanitizeError(
      new Error('connect failed', {
        cause: Object.assign(
          new Error(
            'Error POSTing to endpoint: {"sent_headers":{"set-cookie":"session=SECRETSESSION123; HttpOnly","password":"correct horse battery"}}',
          ),
          { name: 'StreamableHTTPError' },
        ),
      }),
    );
    // BOTH secrets gone
    expect(out).not.toContain('SECRETSESSION123');
    expect(out).not.toContain('correct horse battery');
    // [REDACTED] present
    expect(out).toContain('[REDACTED]');
    // benign parts survive
    expect(out).toContain('connect failed');
    expect(out).toContain('Error POSTing to endpoint');
    expect(out).toContain('HttpOnly');
  });
});
