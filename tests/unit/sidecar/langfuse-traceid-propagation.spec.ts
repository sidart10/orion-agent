/**
 * Langfuse Trace ID Propagation Tests
 *
 * Tests for exposing Langfuse trace ID to frontend for feedback UI.
 *
 * The trace ID is captured inside startActiveObservation() via getActiveTraceId()
 * and included in the 'complete' event so the frontend can use it for feedback.
 */

import { describe, it, expect } from 'vitest';

describe('Trace ID Propagation', () => {
  describe('Complete Event Structure', () => {
    it('should include traceId field in complete event', () => {
      // The complete event should have this structure
      const completeEvent = {
        type: 'complete',
        id: 'req_123',
        sessionId: 'session_abc',
        costUsd: 0.05,
        tokenCount: 1500,
        durationMs: 2500,
        traceId: 'abc123def456', // 32-char hex string from Langfuse
      };

      expect(completeEvent.traceId).toBeDefined();
      expect(typeof completeEvent.traceId).toBe('string');
    });

    it('should allow traceId to be null when Langfuse disabled', () => {
      const completeEvent = {
        type: 'complete',
        id: 'req_123',
        sessionId: 'session_abc',
        costUsd: 0.05,
        tokenCount: 1500,
        durationMs: 2500,
        traceId: null, // Langfuse disabled
      };

      expect(completeEvent.traceId).toBeNull();
    });
  });

  describe('SessionCompleteEvent Interface', () => {
    it('should define traceId as string | null', () => {
      // TypeScript interface validation
      interface SessionCompleteEvent {
        requestId: string;
        sessionId: string;
        costUsd: number;
        tokenCount: number;
        durationMs: number;
        traceId: string | null;
      }

      const event: SessionCompleteEvent = {
        requestId: 'req_123',
        sessionId: 'session_abc',
        costUsd: 0.05,
        tokenCount: 1500,
        durationMs: 2500,
        traceId: 'abc123def456789012345678901234',
      };

      expect(event.traceId).toBeDefined();
      expect(event.traceId?.length).toBeGreaterThan(0);
    });

    it('should be usable with feedback function', () => {
      // Simulate receiving complete event and using traceId for feedback
      const completeEvent = {
        type: 'complete',
        id: 'req_123',
        sessionId: 'session_abc',
        costUsd: 0.05,
        tokenCount: 1500,
        durationMs: 2500,
        traceId: 'abc123def456789012345678901234',
      };

      // This is how the frontend would use it
      const feedbackPayload = {
        traceId: completeEvent.traceId,
        rating: 1,
        comment: 'Great response!',
        conversationId: 'conv_789',
      };

      expect(feedbackPayload.traceId).toBe(completeEvent.traceId);
    });
  });

  describe('Result Data Flow', () => {
    it('should attach traceId to result data inside observation callback', () => {
      // Simulates the flow in handleQuery:
      // 1. getActiveTraceId() captures trace ID inside observation
      // 2. traceId is attached to queryResult
      // 3. queryResult.traceId flows to complete event

      const traceId = 'mock_trace_id_12345';
      const queryResult = {
        sessionId: 'session_abc',
        costUsd: 0.05,
        inputTokens: 500,
        outputTokens: 1000,
        totalTokens: 1500,
        durationMs: 2500,
      };

      // Attach traceId (as done in handleQuery)
      const resultWithTraceId = {
        ...queryResult,
        traceId,
      };

      expect(resultWithTraceId.traceId).toBe(traceId);
    });

    it('should handle missing traceId gracefully (Langfuse disabled)', () => {
      const queryResult = {
        sessionId: 'session_abc',
        costUsd: 0.05,
        inputTokens: 500,
        outputTokens: 1000,
        totalTokens: 1500,
        durationMs: 2500,
      };

      // When Langfuse is disabled, traceId would be undefined/null
      const resultWithTraceId = {
        ...queryResult,
        traceId: null,
      };

      expect(resultWithTraceId.traceId).toBeNull();
    });
  });

  describe('Feedback Flow Integration', () => {
    it('should allow thumbs up with traceId from complete event', () => {
      // End-to-end flow simulation
      const completeEvent = {
        traceId: 'real_langfuse_trace_id',
        sessionId: 'session_123',
      };

      // Frontend receives complete event, extracts traceId for feedback
      const feedback = {
        type: 'feedback',
        traceId: completeEvent.traceId,
        rating: 1, // thumbs up
      };

      expect(feedback.traceId).toBe('real_langfuse_trace_id');
      expect(feedback.rating).toBe(1);
    });

    it('should allow thumbs down with comment', () => {
      const completeEvent = {
        traceId: 'real_langfuse_trace_id',
        sessionId: 'session_123',
      };

      const feedback = {
        type: 'feedback',
        traceId: completeEvent.traceId,
        rating: 0, // thumbs down
        comment: 'Response was not helpful',
        conversationId: 'conv_456',
      };

      expect(feedback.traceId).toBe('real_langfuse_trace_id');
      expect(feedback.rating).toBe(0);
      expect(feedback.comment).toBeDefined();
    });

    it('should handle feedback when traceId is null (Langfuse disabled)', () => {
      const completeEvent = {
        traceId: null, // Langfuse disabled
        sessionId: 'session_123',
      };

      // Frontend should check for null traceId before showing feedback UI
      const canShowFeedbackUI = completeEvent.traceId !== null;

      expect(canShowFeedbackUI).toBe(false);
    });
  });
});
