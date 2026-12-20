/**
 * Spec 7 (D1 — Task 13 Step 1) — the typed Pi error taxonomy.
 *
 * Nine plan classes (mega-plan L1282-1296), each with a stable code and a
 * user-safe message; credentials never embedded. Registry lives in
 * engine/pi-errors.mjs (single import surface). Credits-auth deliberately
 * stays the B4 billing pipeline (codes 4002-4007 — documented, not
 * re-typed). Cancellation = the query-level `cancelled` event +
 * PI_COMMAND_CANCELLED (bash layer).
 */

import { describe, it, expect } from 'vitest';

import {
  PI_ERROR_CODES,
  PiOAuthError,
  PiSessionStaleError,
  PiPackageContextError,
  PiPermissionDeniedError,
  PiModelRouteError,
  PiProviderContainedError,
  PI_PROVIDER_CONTAINMENT_ERROR_CODE,
  BackgroundRunPolicyUnavailableError,
  PI_COMMAND_CANCELLED,
  classifyErrorCode,
  permissionDeniedFromDecision,
  scrubCredentialShapes,
  diagnosticForPiError,
} from '../../../../src-tauri/sidecar/engine/pi-errors.mjs';

describe('the nine-class registry (Task 13 Step 1)', () => {
  it('every typed class carries its stable registry code', () => {
    expect(new PiOAuthError('oauth broke').code).toBe(PI_ERROR_CODES.PI_OAUTH_FAILURE);
    expect(new PiSessionStaleError('stale').code).toBe(PI_ERROR_CODES.PI_SESSION_STALE);
    expect(new PiPackageContextError('ctx missing').code).toBe(
      PI_ERROR_CODES.PI_PACKAGE_CONTEXT_MISSING,
    );
    expect(new PiPermissionDeniedError('denied').code).toBe(PI_ERROR_CODES.PI_PERMISSION_DENIED);
    expect(new PiModelRouteError('bad route', 'junk').code).toBe(
      PI_ERROR_CODES.PI_MODEL_ROUTE_INVALID,
    );
    expect(PI_PROVIDER_CONTAINMENT_ERROR_CODE).toBe(PI_ERROR_CODES.CODEX_ROUTE_CONTAINED);
    expect(PI_COMMAND_CANCELLED).toBe(PI_ERROR_CODES.PI_COMMAND_CANCELLED);
    expect(typeof BackgroundRunPolicyUnavailableError).toBe('function');
    expect(PiProviderContainedError).toBeTruthy();
  });

  it('the provider/network/rate-limit class = the classifyErrorCode buckets (moved home)', () => {
    expect(classifyErrorCode('Invalid API key')).toBe(PI_ERROR_CODES.AUTH_ERROR);
    expect(classifyErrorCode('blocked by safety filter')).toBe(PI_ERROR_CODES.SAFETY_FILTER);
    expect(classifyErrorCode('rate limit exceeded')).toBe(PI_ERROR_CODES.RATE_LIMIT);
    expect(classifyErrorCode('socket exploded')).toBe(PI_ERROR_CODES.PROVIDER_ERROR);
    expect(PI_ERROR_CODES.EMPTY_QUERY_RESULT).toBe('EMPTY_QUERY_RESULT');
  });

  it('PiPackageContextError extends TypeError (existing fail-closed instanceof checks hold)', () => {
    const err = new PiPackageContextError('runPiEngine requires a boundCanUseTool callback');
    expect(err).toBeInstanceOf(TypeError);
    expect(err.message).toBe('runPiEngine requires a boundCanUseTool callback');
  });
});

describe('permission denial at the emit boundary (D1 — deny FLOW unchanged)', () => {
  it('permissionDeniedFromDecision wraps a canUseTool deny result for diagnostics', () => {
    const err = permissionDeniedFromDecision('Bash', {
      behavior: 'deny',
      message: 'no user is available to approve this tool',
    });
    expect(err).toBeInstanceOf(PiPermissionDeniedError);
    expect(err?.code).toBe('PI_PERMISSION_DENIED');
    expect(err?.toolName).toBe('Bash');
    expect(err?.message).toContain('no user is available');
  });

  it('non-deny decisions produce null (never alters an allow)', () => {
    expect(permissionDeniedFromDecision('Bash', { behavior: 'allow' })).toBeNull();
    expect(permissionDeniedFromDecision('Bash', null)).toBeNull();
  });
});

describe('credential exclusion (D1 scrub guard)', () => {
  it('sk- and Bearer-shaped strings never survive scrubbing', () => {
    const seeded =
      'auth failed for key sk-abc123DEF456ghi789 with header Bearer eyJhbGciOi.super-secret and retry';
    const scrubbed = scrubCredentialShapes(seeded);
    expect(scrubbed).not.toContain('sk-abc123DEF456ghi789');
    expect(scrubbed).not.toContain('eyJhbGciOi.super-secret');
    expect(scrubbed).toContain('auth failed');
    expect(scrubbed).toContain('retry');
  });

  it('null/undefined/non-string inputs pass through null-safe', () => {
    expect(scrubCredentialShapes(null)).toBeNull();
    expect(scrubCredentialShapes(undefined)).toBeUndefined();
    expect(scrubCredentialShapes('clean message')).toBe('clean message');
  });

  it('typed class messages built from upstream text are scrub-safe by construction', () => {
    const err = new PiOAuthError(
      scrubCredentialShapes('token exchange rejected: Bearer abc.def.ghi') as string,
    );
    expect(err.message).not.toContain('abc.def.ghi');
  });
});

describe('credential exclusion — Task 9 shape-based patterns', () => {
  it('redacts Google AIza… and xAI xai-… provider keys', () => {
    const google = scrubCredentialShapes(
      'google auth failed: AIzaSyA1234567890abcdefghijklmnopqrstuvw denied',
    ) as string;
    expect(google).not.toContain('AIzaSyA1234567890abcdefghijklmnopqrstuvw');
    expect(google).toContain('[redacted-api-key]');

    const xai = scrubCredentialShapes('xai key xai-abcdEFGH1234ijklMNOP5678 rejected') as string;
    expect(xai).not.toContain('xai-abcdEFGH1234ijklMNOP5678');
    expect(xai).toContain('[redacted-api-key]');
  });

  it('redacts the value of sensitive key:value / key=value env & header forms', () => {
    const env = scrubCredentialShapes(
      'transport needs ANTHROPIC_AUTH_TOKEN=3f2a9c11-77bd-4e2a-9b10-abc123def456 to run',
    ) as string;
    expect(env).not.toContain('3f2a9c11-77bd-4e2a-9b10-abc123def456');
    expect(env).toContain('ANTHROPIC_AUTH_TOKEN=[redacted]');

    const header = scrubCredentialShapes('sent x-api-key: my-secret-key-value upstream') as string;
    expect(header).not.toContain('my-secret-key-value');
    expect(header).toContain('[redacted]');
  });

  it('the Credits device-bearer header form is redacted via the Bearer rule', () => {
    const bearer = scrubCredentialShapes(
      'Authorization: Bearer 3f2a9c11-77bd-4e2a-9b10-abc123def456 rejected',
    ) as string;
    expect(bearer).not.toContain('3f2a9c11-77bd-4e2a-9b10-abc123def456');
    expect(bearer).toContain('Bearer [redacted]');
  });

  it('PRESERVES bare UUIDs (conversationId / requestId are not credentials)', () => {
    const msg =
      'session stale for conversation 3f2a9c11-77bd-4e2a-9b10-abc123def456 (request 9c1de4f0-1111-2222-3333-444455556666)';
    const scrubbed = scrubCredentialShapes(msg) as string;
    // No key/Bearer context ⇒ the bare UUIDs survive intact.
    expect(scrubbed).toBe(msg);
    expect(scrubbed).toContain('3f2a9c11-77bd-4e2a-9b10-abc123def456');
    expect(scrubbed).toContain('9c1de4f0-1111-2222-3333-444455556666');
  });
});

describe('diagnosticForPiError — provider-aware, scrubbed diagnostics', () => {
  it('returns null for a code with no provider-aware guidance', () => {
    expect(diagnosticForPiError({ code: 'PI_AGENT_ERROR' })).toBeNull();
    expect(diagnosticForPiError({})).toBeNull();
    expect(diagnosticForPiError(null)).toBeNull();
  });

  it('maps PI_OAUTH_FAILURE to a provider-named reconnect message', () => {
    const d = diagnosticForPiError(
      { code: PI_ERROR_CODES.PI_OAUTH_FAILURE },
      { provider: 'anthropic' },
    );
    expect(d?.code).toBe(PI_ERROR_CODES.PI_OAUTH_FAILURE);
    expect(d?.message).toContain('anthropic');
    expect(d?.message.toLowerCase()).toContain('reconnect');
  });

  it('maps the orion-anthropic transport codes to distinct account-separation guidance', () => {
    expect(diagnosticForPiError({ code: 'ORION_ANTHROPIC_NO_TRANSPORT' })?.message).toMatch(
      /not configured/i,
    );
    expect(diagnosticForPiError({ code: 'ORION_ANTHROPIC_TRANSPORT_CONFLICT' })?.message).toMatch(
      /both.*Credits.*key|keep exactly one/i,
    );
    expect(diagnosticForPiError({ code: 'ORION_ANTHROPIC_IDENTITY_MISMATCH' })?.message).toMatch(
      /no longer matches|reconnect/i,
    );
  });

  it('never emits a credential shape in the diagnostic (scrubbed output)', () => {
    // PI_PERMISSION_DENIED echoes err.message; a leaked token in it must be scrubbed.
    const d = diagnosticForPiError({
      code: PI_ERROR_CODES.PI_PERMISSION_DENIED,
      message: 'denied while using key sk-abcd1234EFGH5678',
    });
    expect(d?.message).not.toContain('sk-abcd1234EFGH5678');
    expect(d?.message).toContain('sk-[redacted]');
  });

  it('reads provider from context first, then the error object', () => {
    expect(
      diagnosticForPiError(
        { code: PI_ERROR_CODES.PI_MODEL_UNRESOLVED, provider: 'from-err' },
        { provider: 'from-context' },
      )?.message,
    ).toContain('from-context');
    expect(
      diagnosticForPiError({ code: PI_ERROR_CODES.PI_MODEL_UNRESOLVED, provider: 'from-err' })
        ?.message,
    ).toContain('from-err');
  });
});
