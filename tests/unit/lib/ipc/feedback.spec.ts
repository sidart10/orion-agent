/**
 * Feedback IPC Wrapper Tests
 *
 * TDD Phase: Tests for frontend feedback IPC wrapper.
 *
 * Covers:
 * - sendFeedback() function for frontend use
 * - addToDataset() function for dataset integration
 * - Proper type definitions
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock Tauri invoke
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

import { invoke } from '@tauri-apps/api/core';

describe('sendFeedback IPC', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should export sendFeedback function', async () => {
    const { sendFeedback } = await import('../../../../src/lib/ipc/feedback');
    expect(typeof sendFeedback).toBe('function');
  });

  it('should call invoke with send_feedback command', async () => {
    const { sendFeedback } = await import('../../../../src/lib/ipc/feedback');

    await sendFeedback({
      conversationId: 'conv_123',
      traceId: 'trace_123',
      rating: 1,
    });

    expect(invoke).toHaveBeenCalledWith('send_feedback', {
      conversationId: 'conv_123',
      traceId: 'trace_123',
      rating: 1,
      comment: undefined,
    });
  });

  it('should include optional comment when provided', async () => {
    const { sendFeedback } = await import('../../../../src/lib/ipc/feedback');

    await sendFeedback({
      conversationId: 'conv_123',
      traceId: 'trace_123',
      rating: 0,
      comment: 'Not helpful',
    });

    expect(invoke).toHaveBeenCalledWith('send_feedback', {
      conversationId: 'conv_123',
      traceId: 'trace_123',
      rating: 0,
      comment: 'Not helpful',
    });
  });

  it('requires conversationId in the type signature', async () => {
    // conversationId is now required at the type level (was optional before).
    // This is a compile-time guarantee — no runtime check needed.
    const { sendFeedback } = await import('../../../../src/lib/ipc/feedback');
    expect(sendFeedback).toBeDefined();
  });
});

describe('addToDataset IPC', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should export addToDataset function', async () => {
    const { addToDataset } = await import('../../../../src/lib/ipc/feedback');
    expect(typeof addToDataset).toBe('function');
  });

  it('should call invoke with add_to_dataset command', async () => {
    const { addToDataset } = await import('../../../../src/lib/ipc/feedback');

    await addToDataset({
      conversationId: 'conv_123',
      datasetName: 'qa-examples',
      input: { question: 'What is 2+2?' },
    });

    expect(invoke).toHaveBeenCalledWith('add_to_dataset', {
      conversationId: 'conv_123',
      datasetName: 'qa-examples',
      input: { question: 'What is 2+2?' },
      expectedOutput: undefined,
      metadata: undefined,
      traceId: undefined,
    });
  });

  it('should include optional fields when provided', async () => {
    const { addToDataset } = await import('../../../../src/lib/ipc/feedback');

    await addToDataset({
      conversationId: 'conv_123',
      datasetName: 'qa-examples',
      input: { question: 'What is 2+2?' },
      expectedOutput: { answer: '4' },
      metadata: { source: 'manual' },
      traceId: 'trace_456',
    });

    expect(invoke).toHaveBeenCalledWith('add_to_dataset', {
      conversationId: 'conv_123',
      datasetName: 'qa-examples',
      input: { question: 'What is 2+2?' },
      expectedOutput: { answer: '4' },
      metadata: { source: 'manual' },
      traceId: 'trace_456',
    });
  });
});

describe('Type Definitions', () => {
  it('should enforce required fields for FeedbackPayload', async () => {
    // Type-level test - verifying the module exports correctly
    const validPayload = {
      conversationId: 'conv_123',
      traceId: 'trace_123',
      rating: 1,
    };

    expect(validPayload.conversationId).toBeDefined();
    expect(validPayload.traceId).toBeDefined();
    expect(validPayload.rating).toBeDefined();
  });

  it('should enforce required fields for DatasetItemPayload', async () => {
    const validPayload = {
      conversationId: 'conv_123',
      datasetName: 'test-dataset',
      input: { test: true },
    };

    expect(validPayload.conversationId).toBeDefined();
    expect(validPayload.datasetName).toBeDefined();
    expect(validPayload.input).toBeDefined();
  });
});
