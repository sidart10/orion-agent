/**
 * Phase 2: Make Traces Useful
 *
 * Tests for observability enhancements:
 * - 2A: Cron traces tagged with job metadata
 * - 2B: Bot traces tagged with platform metadata
 * - 2C: Media generation Langfuse spans via hooks
 * - 2D: Langfuse cost tracking with cache creation tokens
 * - 2E: Root spans marked ERROR on query failures
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import {
  calculateCost,
  getErrorMetadata,
} from '../../../src-tauri/sidecar/observability/langfuse-helpers.mjs';

// ============================================================================
// 2A: Cron traces tagged with job metadata
// ============================================================================
describe('2A: Cron trace tagging', () => {
  it('executor.mjs produces cron trace metadata for the Pi host instead of dead env forwarding', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const executorSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/cron/executor.mjs'),
      'utf-8'
    );
    const hostSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/engine/pi-session-host.mjs'),
      'utf-8'
    );

    expect(executorSource).toContain('isLangfuseEnabled');
    expect(executorSource).toContain('startObservation');
    expect(executorSource).toContain('cronTraceMetadata');
    expect(hostSource).toContain('cronJobId');
    expect(hostSource).toContain('cronJobName');
    expect(hostSource).toContain('cronExecutionMode');
  });

  it('handler.mjs reads cron env vars and adds cron_job, cron_name, cron_mode tags', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const handlerSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/query/handler.mjs'),
      'utf-8'
    );

    expect(handlerSource).toContain('ORION_CRON_JOB_ID');
    expect(handlerSource).toContain('cron_job:');
    expect(handlerSource).toContain('cron_name:');
    expect(handlerSource).toContain('cron_mode:');
  });

  it('handler.mjs adds cron metadata to root span observation', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const handlerSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/query/handler.mjs'),
      'utf-8'
    );

    expect(handlerSource).toContain('cronJobId');
    expect(handlerSource).toContain('cronJobName');
    expect(handlerSource).toContain('cronExecutionMode');
  });
});

// ============================================================================
// 2B: Bot traces tagged with platform metadata
// ============================================================================
describe('2B: Bot trace tagging', () => {
  it('bot-service.mjs forwards ORION_BOT_PLATFORM and ORION_BOT_CHAT_ID to child env', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const botSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/bot/bot-service.mjs'),
      'utf-8'
    );

    expect(botSource).toContain('ORION_BOT_PLATFORM');
    expect(botSource).toContain('ORION_BOT_CHAT_ID');
  });

  it('handler.mjs reads bot env vars and adds bot:true, bot_platform tags', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const handlerSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/query/handler.mjs'),
      'utf-8'
    );

    expect(handlerSource).toContain('ORION_BOT_PLATFORM');
    expect(handlerSource).toContain("bot:true");
    expect(handlerSource).toContain('bot_platform:');
  });

  it('handler.mjs adds bot metadata to root span observation', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const handlerSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/query/handler.mjs'),
      'utf-8'
    );

    expect(handlerSource).toContain('botPlatform');
    expect(handlerSource).toContain('botChatId');
  });
});

// ============================================================================
// 2C: Media generation Langfuse spans — REMOVED (Spec 9 Task 12)
// ============================================================================
// These three tests asserted createMediaTracingHook (handler.mjs) was wired
// into query/build-sdk-hooks.mjs. That file is deleted, and the hook has NO
// Pi consumer — media-generation Langfuse spans are not currently produced on
// the Pi runtime. Recorded as a Pi observability gap rather than left as
// green tests asserting dead code.

// ============================================================================
// 2D: Langfuse cost tracking
// ============================================================================
describe('2D: Langfuse cost tracking', () => {
  it('MODEL_PRICING includes claude-opus-4-6-20250514', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const helpersSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/observability/langfuse-helpers.mjs'),
      'utf-8'
    );

    expect(helpersSource).toContain('claude-opus-4-6-20250514');
  });

  it('MODEL_PRICING includes claude-haiku-4-5-20251001', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const helpersSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/observability/langfuse-helpers.mjs'),
      'utf-8'
    );

    expect(helpersSource).toContain('claude-haiku-4-5-20251001');
  });

  it('calculateCost handles cacheCreationTokens with 25% surcharge', () => {
    // claude-sonnet-4: input=$3/M, output=$15/M
    const cost = calculateCost('claude-sonnet-4-20250514', {
      promptTokens: 1000,
      completionTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 1000,
    });

    // regularInputTokens = max(0, 1000 - 0 - 1000) = 0
    // cachedCreationCost = 1000 * 3 * 1.25 / 1_000_000 = 0.00375
    expect(cost).toBeCloseTo(0.00375, 8);
  });

  it('calculateCost calculates regular + cache read + cache creation correctly', () => {
    const cost = calculateCost('claude-sonnet-4-20250514', {
      promptTokens: 3000,
      completionTokens: 500,
      cacheReadTokens: 1000,
      cacheCreationTokens: 1000,
    });

    // regularInputTokens = max(0, 3000 - 1000 - 1000) = 1000
    // inputCost = 1000 * 3 / 1M = 0.003
    // cachedReadCost = 1000 * 3 * 0.1 / 1M = 0.0003
    // cachedCreationCost = 1000 * 3 * 1.25 / 1M = 0.00375
    // outputCost = 500 * 15 / 1M = 0.0075
    // Total = 0.003 + 0.0003 + 0.00375 + 0.0075 = 0.01455
    expect(cost).toBeCloseTo(0.01455, 8);
  });

  it('calculateCost returns 0 for unknown models', () => {
    expect(calculateCost('unknown-model-xyz', {
      promptTokens: 1000,
      completionTokens: 500,
    })).toBe(0);
  });

  it('calculateCost logs warning for unknown models', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const helpersSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/observability/langfuse-helpers.mjs'),
      'utf-8'
    );

    // Should contain a warning log for unknown models
    expect(helpersSource).toMatch(/Unknown model.*cost/i);
  });

  it('existing model pricing values are unchanged', () => {
    // Sonnet: input=3, output=15
    const sonnetCost = calculateCost('claude-sonnet-4-20250514', {
      promptTokens: 1_000_000,
      completionTokens: 1_000_000,
    });
    expect(sonnetCost).toBeCloseTo(3 + 15, 5);

    // Opus 4.5: input=15, output=75
    const opusCost = calculateCost('claude-opus-4-5-20251101', {
      promptTokens: 1_000_000,
      completionTokens: 1_000_000,
    });
    expect(opusCost).toBeCloseTo(15 + 75, 5);
  });
});

// ============================================================================
// 2E: Root spans marked ERROR on query failures
// ============================================================================
describe('2E: Root span ERROR marking', () => {
  it('handler.mjs captures rootObservation before startActiveObservation callback', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const handlerSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/query/handler.mjs'),
      'utf-8'
    );

    // Should declare rootObservation before the try block
    expect(handlerSource).toContain('let rootObservation');
    // Should assign inside the callback
    expect(handlerSource).toContain('rootObservation = observation');
  });

  it('handler.mjs catch block updates rootObservation with ERROR level', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const handlerSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/query/handler.mjs'),
      'utf-8'
    );

    // The catch block should call rootObservation.update with ERROR level
    expect(handlerSource).toMatch(/rootObservation\s*\.\s*update\s*\(/);
    // Quote-style tolerant (file uses double quotes after prettier pass)
    expect(handlerSource).toMatch(/level:\s*["']ERROR["']/);
  });

  it('handler.mjs wraps rootObservation.update in try/catch to avoid masking real errors', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const handlerSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/query/handler.mjs'),
      'utf-8'
    );

    // The catch block after rootObservation is the non-Langfuse crash branch.
    // Verify the rootObservation.update is wrapped in its own try/catch.
    // Find the pattern: if (rootObservation) { try { rootObservation.update(
    const rootObsUpdateIndex = handlerSource.indexOf('rootObservation.update(');
    expect(rootObsUpdateIndex).toBeGreaterThan(-1);

    // There should be a try before the update within the catch block
    const catchBlockStart = handlerSource.lastIndexOf('catch', rootObsUpdateIndex);
    const tryBeforeUpdate = handlerSource.lastIndexOf('try', rootObsUpdateIndex);
    expect(tryBeforeUpdate).toBeGreaterThan(catchBlockStart);
  });
});
