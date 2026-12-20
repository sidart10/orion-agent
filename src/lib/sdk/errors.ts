/**
 * SDK Error Handling
 * Story 2.3: Error wrapping and retry logic
 *
 * Retry intervals for transient Claude API errors (rate limits, network)
 * Per Story 2.11 / NFR-2.6: 500ms → 1s → 2s → 4s
 * Max 5 retries total, individual delay capped at 30s
 *
 * Note: NFR-2.5 (MCP unavailability) uses different intervals (30s/60s/120s)
 * and will be implemented separately for MCP service integrations.
 */

import { OrionError, ErrorCodeMap, type ErrorCode } from './types';

// =============================================================================
// Retry Configuration (Story 2.11 / NFR-2.6)
// =============================================================================

/** Retry intervals in milliseconds: 500ms, 1s, 2s, 4s */
export const RETRY_INTERVALS = [500, 1_000, 2_000, 4_000] as const;

/** Maximum number of retries */
export const MAX_RETRIES = 5;

/** Maximum delay for any single retry (30 seconds) */
export const MAX_RETRY_DELAY = 30_000;

/**
 * Get retry delay for a given attempt number
 * @param attemptNumber - Zero-indexed attempt number
 * @returns Delay in ms, or null if retries exhausted
 */
export function getRetryDelay(attemptNumber: number): number | null {
  if (attemptNumber >= MAX_RETRIES) return null;

  if (attemptNumber < RETRY_INTERVALS.length) {
    return RETRY_INTERVALS[attemptNumber];
  }

  // After defined intervals, continue doubling from last value, capped at MAX_RETRY_DELAY
  const lastInterval = RETRY_INTERVALS[RETRY_INTERVALS.length - 1];
  const extraAttempts = attemptNumber - RETRY_INTERVALS.length + 1;
  return Math.min(lastInterval * Math.pow(2, extraAttempts), MAX_RETRY_DELAY);
}

// =============================================================================
// Error Detection Patterns
// =============================================================================

interface ErrorPattern {
  pattern: RegExp | string[];
  code: ErrorCode;
  recoverable: boolean;
}

const ERROR_PATTERNS: ErrorPattern[] = [
  // Rate limiting (recoverable with retry)
  {
    pattern: ['rate limit', '429', 'too many requests'],
    code: ErrorCodeMap.RATE_LIMITED,
    recoverable: true,
  },
  // Authentication errors (not recoverable without re-auth)
  {
    pattern: ['authentication', 'unauthorized', '401', 'API key'],
    code: ErrorCodeMap.AUTH_REQUIRED,
    recoverable: false,
  },
  // Budget exceeded
  {
    pattern: ['budget', 'cost limit', 'spending limit'],
    code: ErrorCodeMap.BUDGET_EXCEEDED,
    recoverable: false,
  },
  // Network errors (recoverable)
  {
    pattern: ['network', 'ECONNREFUSED', 'ETIMEDOUT', 'fetch failed'],
    code: ErrorCodeMap.NETWORK_ERROR,
    recoverable: true,
  },
  // Timeout (recoverable)
  {
    pattern: ['timeout', 'timed out', 'TIMEOUT'],
    code: ErrorCodeMap.TIMEOUT_ERROR,
    recoverable: true,
  },
  // Anthropic overloaded (recoverable)
  {
    pattern: ['overloaded', '529', 'overloaded_error'],
    code: ErrorCodeMap.RATE_LIMITED,
    recoverable: true,
  },
  // CLI not found (fatal)
  {
    pattern: ['claude', 'not found', 'ENOENT', 'command not found'],
    code: ErrorCodeMap.CLI_NOT_FOUND,
    recoverable: false,
  },
];

/**
 * Detect error code from error message
 */
function detectErrorCode(message: string): ErrorPattern | null {
  const lowerMessage = message.toLowerCase();

  for (const pattern of ERROR_PATTERNS) {
    const matches =
      pattern.pattern instanceof RegExp
        ? pattern.pattern.test(lowerMessage)
        : pattern.pattern.some((p) => lowerMessage.includes(p.toLowerCase()));

    if (matches) {
      return pattern;
    }
  }

  return null;
}

// =============================================================================
// Error Wrapping
// =============================================================================

/**
 * Wrap any error into an OrionError with appropriate code and retry info
 * @param error - The original error
 * @param attemptNumber - Current retry attempt (for calculating retry delay)
 */
export function wrapSdkError(
  error: unknown,
  attemptNumber: number = 0
): OrionError {
  const retryAfterMs = getRetryDelay(attemptNumber);

  // Handle OrionError passthrough
  if (error instanceof OrionError) {
    return error;
  }

  // Handle Error instances
  if (error instanceof Error) {
    const detected = detectErrorCode(error.message);

    if (detected) {
      return new OrionError(detected.code, error.message, {
        originalError: error,
        recoverable: detected.recoverable,
        retryAfterMs: detected.recoverable ? retryAfterMs ?? undefined : undefined,
      });
    }

    // Default: SDK error (recoverable)
    return new OrionError(ErrorCodeMap.SDK_ERROR, error.message, {
      originalError: error,
      retryAfterMs: retryAfterMs ?? undefined,
    });
  }

  // Handle non-Error values
  return new OrionError(
    ErrorCodeMap.FATAL_ERROR,
    typeof error === 'string' ? error : String(error)
  );
}

/**
 * Create an OrionError from error code and message
 */
export function createError(
  code: keyof typeof ErrorCodeMap,
  message: string,
  options?: {
    originalError?: Error;
    retryAfterMs?: number;
  }
): OrionError {
  return new OrionError(ErrorCodeMap[code], message, options);
}

/**
 * Check if an error is recoverable (1xxx or 3xxx codes)
 */
export function isRecoverableError(error: OrionError): boolean {
  return error.recoverable;
}

/**
 * Check if we should retry based on error and attempt count
 */
export function shouldRetry(error: OrionError, attemptNumber: number): boolean {
  if (!error.recoverable) {
    return false;
  }
  return getRetryDelay(attemptNumber) !== null;
}

// =============================================================================
// User-Facing Error Messages
// =============================================================================

/**
 * Get user-friendly error message for display
 * Maps internal error codes to human-readable messages
 */
export function getUserFriendlyMessage(error: OrionError | Error): string {
  // Handle OrionError with codes
  if (error instanceof OrionError) {
    switch (error.code) {
      case ErrorCodeMap.NETWORK_ERROR:
        return 'Unable to reach Claude. Check your internet connection.';
      case ErrorCodeMap.AUTH_REQUIRED:
        return 'Invalid API key. Please check your settings.';
      case ErrorCodeMap.RATE_LIMITED:
        return 'Rate limited. Retrying automatically...';
      case ErrorCodeMap.TIMEOUT_ERROR:
        return 'Request timed out. Please try again.';
      case ErrorCodeMap.BUDGET_EXCEEDED:
        return 'Budget limit reached. Check your spending settings.';
      case ErrorCodeMap.CLI_NOT_FOUND:
        return 'Claude CLI not found. Please install it first.';
      default:
        // Fall through to generic handling
    }
  }

  // For plain Error objects, try to classify sidecar errors
  return classifySidecarError(error.message || 'An unexpected error occurred. Please try again.');
}

// =============================================================================
// Sidecar Error Classification
// =============================================================================

/**
 * Classify raw sidecar startup error messages into user-friendly strings.
 *
 * WARNING: Sidecar startup errors arrive as plain Error objects (not OrionError).
 * Do NOT wrap sidecar errors in wrapSdkError() — the CLI_NOT_FOUND pattern would
 * steal the match and show misleading "Claude CLI not found" messages.
 */
export function classifySidecarError(rawMessage: string): string {
  const lower = rawMessage.toLowerCase();
  if (lower.includes('node.js not found') || (lower.includes('node') && lower.includes('enoent'))) {
    return 'Orion requires Node.js 20+ to run. Please install it from nodejs.org and restart the app.';
  }
  if (lower.includes('sidecar script not found') || lower.includes('sdk-runner')) {
    return 'A required component is missing. Please reinstall Orion or contact support.';
  }
  if (lower.includes('failed to spawn sidecar')) {
    return 'Unable to start the AI engine. Please check that Node.js is installed and try again.';
  }
  if (lower.includes('node.js 20+ required')) {
    return 'Your Node.js version is too old. Please upgrade to Node.js 20+ and restart.';
  }
  if (lower.includes('proxy service unavailable') || lower.includes('proxy_error')) {
    return 'Orion\'s cloud service is temporarily unavailable. Please try again in a moment.';
  }
  if (lower.includes('device not linked') || lower.includes('device_not_linked')) {
    return 'Your account is still setting up. Please wait a moment and try again.';
  }
  if (lower.includes('subscription required') || lower.includes('subscription_required')) {
    return 'Setting up your account. Please try again in a few seconds.';
  }
  if (lower.includes('authentication required') || lower.includes('auth_required') || lower.includes('unauthorized')) {
    return 'Authentication required. Check your API key or subscription login in Settings → AI Accounts.';
  }
  if (lower.includes('credits exhausted') || lower.includes('insufficient_credits')) {
    return 'Provider credits or quota exhausted. Check your provider account or API key in Settings → AI Accounts.';
  }
  // Default: pass through (still better than nothing)
  return rawMessage;
}

/**
 * Check if an error is likely a sidecar startup error.
 * Used by ChatColumn to show dedicated sidecar error UI.
 */
export function isSidecarError(error: Error): boolean {
  const lower = (error.message || '').toLowerCase();
  return (
    lower.includes('node.js not found') ||
    lower.includes('sidecar script not found') ||
    lower.includes('sdk-runner') ||
    lower.includes('failed to spawn sidecar') ||
    lower.includes('node.js 20+ required') ||
    lower.includes('authentication required') ||
    (lower.includes('node') && lower.includes('enoent'))
  );
}

// =============================================================================
// Proxy Error Parsing (Epic A1 Story A1.5)
// =============================================================================

/**
 * Proxy error codes for backend proxy responses.
 * Epic A1 - Backend Proxy Architecture
 */
export type ProxyErrorCode = 'DEVICE_INVALID' | 'RATE_LIMITED' | 'PROXY_ERROR' | 'ANTHROPIC_ERROR';

/**
 * Parsed proxy error with recovery information.
 */
export interface ProxyError {
  code: ProxyErrorCode;
  message: string;
  recoverable: boolean;
  retryAfter?: number;
}

/**
 * Parse HTTP status and response body from proxy into a typed error.
 *
 * Error mappings:
 * - 401: DEVICE_INVALID (device ID expired/invalid)
 * - 429: RATE_LIMITED (with retryAfter)
 * - 500/502/503/504: PROXY_ERROR (recoverable)
 * - 4xx: ANTHROPIC_ERROR (forwarded from Claude API)
 *
 * @param status - HTTP status code from proxy
 * @param body - Response body (may be null or malformed)
 * @returns Parsed ProxyError with code, message, and recovery info
 */
export function parseProxyError(
  status: number,
  body: Record<string, unknown> | null
): ProxyError {
  // 401: Device ID invalid/expired
  if (status === 401) {
    return {
      code: 'DEVICE_INVALID',
      message: 'Device ID has expired or is invalid. Please reset your device ID.',
      recoverable: true,
    };
  }

  // 429: Rate limited
  if (status === 429) {
    const retryAfter = (body?.retryAfter as number) ?? 60;
    return {
      code: 'RATE_LIMITED',
      message: `Rate limited. Please try again in ${retryAfter} seconds.`,
      recoverable: true,
      retryAfter,
    };
  }

  // 500/502/503/504: Proxy errors (recoverable)
  if (status === 500 || status === 502 || status === 503 || status === 504) {
    return {
      code: 'PROXY_ERROR',
      message: 'Proxy service unavailable. Please try again later.',
      recoverable: true,
    };
  }

  // Other 4xx/5xx: Anthropic errors (forward from Claude API)
  const errorObj = body?.error as { type?: string; message?: string } | undefined;
  const errorMessage = errorObj?.message ?? 'Unknown error';
  const errorType = errorObj?.type ?? '';

  // overloaded_error is recoverable
  const recoverable = errorType === 'overloaded_error';

  return {
    code: 'ANTHROPIC_ERROR',
    message: errorMessage,
    recoverable,
  };
}
