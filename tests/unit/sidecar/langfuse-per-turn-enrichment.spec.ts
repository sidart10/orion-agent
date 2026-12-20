/**
 * Langfuse Per-Turn Enrichment Tests (Phase 3)
 *
 * Tests for:
 * - 3A: createApiTurnTracker factory function
 *
 * Spec 9 Task 12 removed the 3A-span / 3B / 3C blocks with
 * query/message-processor.mjs — see the note at the bottom of this file for
 * where each one went.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock external dependencies BEFORE importing production code
vi.mock('../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  emit: vi.fn(),
  log: vi.fn(),
}));

vi.mock('../../../src-tauri/sidecar/protocol/errors.mjs', () => ({
  getErrorCode: vi.fn(() => '1000'),
  isRecoverable: vi.fn(() => false),
  detectErrorCode: vi.fn(() => '1000'),
  isNetworkOrRateLimit: vi.fn(() => false),
  extractWorkerCode: vi.fn(() => null),
}));

vi.mock('../../../src-tauri/sidecar/subagent/detection.mjs', () => ({
  isTaskTool: vi.fn(() => false),
  inferAgentType: vi.fn(() => 'general'),
}));

vi.mock('../../../src-tauri/sidecar/para-sync-handler.mjs', () => ({
  handleToolCompleteWithParaSync: vi.fn(() => Promise.resolve()),
}));

vi.mock('../../../src-tauri/sidecar/tool-naming.mjs', () => ({
  isBuiltinToolName: vi.fn(() => true),
  parseMcpToolName: vi.fn(() => null),
}));

vi.mock('../../../src-tauri/sidecar/config/constants.mjs', () => ({
  DEFAULT_MODEL: 'claude-sonnet-4-20250514',
}));

vi.mock('../../../src-tauri/sidecar/query/conversation-context.mjs', () => ({
  recordUserMessage: vi.fn(),
  recordAssistantMessage: vi.fn(),
  recordToolResult: vi.fn(),
}));

import { createApiTurnTracker } from '../../../src-tauri/sidecar/observability/langfuse-helpers.mjs';

// =============================================================================
// 3A: createApiTurnTracker
// =============================================================================

describe('createApiTurnTracker', () => {
  it('should return an object with initial state', () => {
    const tracker = createApiTurnTracker();
    expect(tracker).toEqual({
      turnIndex: 0,
      currentTurnSpan: null,
      currentTurnStartTime: null,
      currentTurnInputTokens: 0,
      currentTurnCacheCreation: 0,
      currentTurnCacheRead: 0,
    });
  });

  it('should return a new object each call (no shared state)', () => {
    const t1 = createApiTurnTracker();
    const t2 = createApiTurnTracker();
    expect(t1).not.toBe(t2);
    t1.turnIndex = 5;
    expect(t2.turnIndex).toBe(0);
  });
});

// =============================================================================
// 3A/3B/3C driven through message-processor — REMOVED (Spec 9 Task 12)
// =============================================================================
// query/message-processor.mjs is deleted, so these 18 tests lost their subject.
// Disposition, verified individually:
//
//   3A Per-API-turn generation spans (7) — DUPLICATED on Pi. Production:
//     engine/pi-query-lifecycle.mjs createApiTurnTracker() ->
//     engine/pi-session.mjs api-turn-N span. Coverage:
//     tests/unit/sidecar/engine/pi-session.spec.ts ("VAL-C1: opens api-turn-1
//     generation span on first message_end" + turnIndex increments).
//
//   3B Thinking block observation (7) — NO Pi equivalent. Pi emits thinking
//     EVENTS but creates no thinking span. Recorded as a Pi observability gap.
//
//   3C Subagent enrichment via handleSystemMessage (4) — NO Pi equivalent.
//     Pi emits taskStarted/taskProgress from engine/pi-subagent-runner.mjs but
//     does not enrich the parent tool span. Recorded as a Pi observability gap.
//
// The createApiTurnTracker factory tests above import from
// observability/langfuse-helpers.mjs and are engine-neutral — they stay.
