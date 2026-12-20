import { describe, it, expect, vi, beforeEach } from 'vitest';
import { pathToFileURL } from 'url';
import { join } from 'path';

const LIB_DIR = join(process.cwd(), 'evals', 'langfuse', 'lib');

async function importMjs(filename: string) {
  const fullPath = join(LIB_DIR, filename);
  return import(pathToFileURL(fullPath).href);
}

// ---- Mock data factories ----

function createMockTrace(overrides: Record<string, any> = {}) {
  return {
    id: 'trace-abc-123',
    name: 'chat-query',
    timestamp: '2026-03-20T10:00:00.000Z',
    output: 'Hello! How can I help you?',
    tags: ['adhoc', 'first_turn', 'intent_general'],
    metadata: {
      conversationId: 'conv-eval-123',
      model: 'claude-sonnet-4-6',
      intent: 'general',
    },
    latency: 2.5,
    totalCost: 0.003,
    sessionId: 'session-eval-123',
    userId: null,
    htmlPath: '/trace/trace-abc-123',
    observations: [],
    scores: [],
    ...overrides,
  };
}

function createMockObservation(overrides: Record<string, any> = {}) {
  return {
    id: 'obs-1',
    traceId: 'trace-abc-123',
    type: 'SPAN',
    name: 'chat-query',
    startTime: '2026-03-20T10:00:00.000Z',
    endTime: '2026-03-20T10:00:02.500Z',
    level: 'DEFAULT',
    metadata: {},
    usageDetails: {},
    costDetails: {},
    ...overrides,
  };
}

function createMockGeneration(n: number = 1, overrides: Record<string, any> = {}) {
  return createMockObservation({
    id: `gen-${n}`,
    type: 'GENERATION',
    name: `api-turn-${n}`,
    usageDetails: { input: 150, output: 50, total: 200 },
    costDetails: { total: 0.001 },
    ...overrides,
  });
}

function createMockToolSpan(toolName: string, overrides: Record<string, any> = {}) {
  return createMockObservation({
    id: `tool-${toolName}`,
    type: 'SPAN',
    name: `tool:${toolName}`,
    metadata: { isError: false },
    ...overrides,
  });
}

function createMockClient() {
  return {
    fetchTrace: vi.fn(),
    fetchObservations: vi.fn(),
    getTraceUrl: vi.fn().mockResolvedValue('https://us.cloud.langfuse.com/trace/trace-abc-123'),
  };
}

describe('TraceVerifier', () => {
  let TraceVerifier: any;

  beforeEach(async () => {
    const mod = await importMjs('trace-verifier.mjs');
    TraceVerifier = mod.TraceVerifier;
  });

  describe('constructor', () => {
    it('is exported as a named class', () => {
      expect(TraceVerifier).toBeDefined();
      expect(typeof TraceVerifier).toBe('function');
    });

    it('accepts a LangfuseEvalClient instance', () => {
      const mockClient = createMockClient();
      const verifier = new TraceVerifier(mockClient);
      expect(verifier).toBeDefined();
    });
  });

  describe('waitForTrace', () => {
    it('returns the trace when found on first poll', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace();
      mockClient.fetchTrace.mockResolvedValue(mockTrace);

      const verifier = new TraceVerifier(mockClient);
      const trace = await verifier.waitForTrace('trace-abc-123', {
        maxWaitMs: 5000,
        pollIntervalMs: 100,
      });

      expect(trace).toEqual(mockTrace);
      expect(mockClient.fetchTrace).toHaveBeenCalledWith('trace-abc-123');
    });

    it('polls until trace is found', async () => {
      const mockClient = createMockClient();
      const notFoundError = new Error('Not found');
      (notFoundError as any).statusCode = 404;
      const mockTrace = createMockTrace();

      mockClient.fetchTrace
        .mockRejectedValueOnce(notFoundError)
        .mockRejectedValueOnce(notFoundError)
        .mockResolvedValueOnce(mockTrace);

      const verifier = new TraceVerifier(mockClient);
      const trace = await verifier.waitForTrace('trace-abc-123', {
        maxWaitMs: 10000,
        pollIntervalMs: 50,
      });

      expect(trace).toEqual(mockTrace);
      expect(mockClient.fetchTrace.mock.calls.length).toBeGreaterThanOrEqual(3);
    });

    it('throws after maxWaitMs is exceeded', async () => {
      const mockClient = createMockClient();
      const notFoundError = new Error('Not found');
      (notFoundError as any).statusCode = 404;
      mockClient.fetchTrace.mockRejectedValue(notFoundError);

      const verifier = new TraceVerifier(mockClient);
      await expect(
        verifier.waitForTrace('trace-abc-123', {
          maxWaitMs: 200,
          pollIntervalMs: 50,
        }),
      ).rejects.toThrow(/trace-abc-123/);
    });

    it('uses exponential backoff (interval grows)', async () => {
      const mockClient = createMockClient();
      const notFoundError = new Error('Not found');
      (notFoundError as any).statusCode = 404;
      mockClient.fetchTrace.mockRejectedValue(notFoundError);

      const verifier = new TraceVerifier(mockClient);

      // This will timeout, but we want to check poll count is limited by backoff
      try {
        await verifier.waitForTrace('trace-abc-123', {
          maxWaitMs: 500,
          pollIntervalMs: 100,
        });
      } catch {
        // Expected to throw
      }

      // With exponential backoff starting at 100ms (* 1.5 each time),
      // in 500ms we should get fewer polls than with fixed 100ms intervals
      // Fixed 100ms: ~5 polls. Backoff (100, 150, 225, 337): ~3-4 polls
      const pollCount = mockClient.fetchTrace.mock.calls.length;
      expect(pollCount).toBeGreaterThanOrEqual(2);
      expect(pollCount).toBeLessThanOrEqual(6);
    });
  });

  describe('verify', () => {
    it('returns a result object with passed, checks, traceUrl, trace, and observations', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace();
      const mockObservations = {
        data: [
          createMockObservation({ type: 'SPAN', name: 'chat-query' }),
          createMockGeneration(1),
        ],
      };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
        requiredTags: ['adhoc'],
        maxDurationMs: 30000,
      });

      expect(result).toHaveProperty('passed');
      expect(result).toHaveProperty('checks');
      expect(result).toHaveProperty('traceUrl');
      expect(result).toHaveProperty('trace');
      expect(result).toHaveProperty('observations');
      expect(typeof result.passed).toBe('boolean');
      expect(Array.isArray(result.checks)).toBe(true);
    });

    it('each check has name, passed, expected, and actual fields', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace();
      const mockObservations = {
        data: [
          createMockGeneration(1),
        ],
      };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
      });

      for (const check of result.checks) {
        expect(check).toHaveProperty('name');
        expect(check).toHaveProperty('passed');
        expect(check).toHaveProperty('expected');
        expect(check).toHaveProperty('actual');
        expect(typeof check.name).toBe('string');
        expect(typeof check.passed).toBe('boolean');
        expect(typeof check.expected).toBe('string');
        expect(typeof check.actual).toBe('string');
      }
    });

    it('passed is true when all checks pass', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace();
      const mockObservations = {
        data: [
          createMockObservation({ type: 'SPAN', name: 'chat-query' }),
          createMockGeneration(1),
        ],
      };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
        requiredTags: ['adhoc'],
        maxDurationMs: 30000,
      });

      expect(result.passed).toBe(true);
    });

    it('passed is false when any check fails', async () => {
      const mockClient = createMockClient();
      // Trace with no output
      const mockTrace = createMockTrace({ output: null });
      const mockObservations = {
        data: [createMockGeneration(1)],
      };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true, // expects output, but trace has none
      });

      expect(result.passed).toBe(false);
      const outputCheck = result.checks.find((c: any) => c.name === 'has_trace_output');
      expect(outputCheck).toBeDefined();
      expect(outputCheck?.passed).toBe(false);
    });
  });

  describe('checkRootAgentSpan', () => {
    it('passes when a root span named chat-query exists', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace();
      const mockObservations = {
        data: [
          createMockObservation({ type: 'SPAN', name: 'chat-query' }),
          createMockGeneration(1),
        ],
      };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
      });

      const check = result.checks.find((c: any) => c.name === 'has_root_agent_span');
      expect(check).toBeDefined();
      expect(check?.passed).toBe(true);
    });

    it('fails when no root agent span exists', async () => {
      const mockClient = createMockClient();
      // name: null means checkRootAgentSpan cannot satisfy via trace.name
      const mockTrace = createMockTrace({ name: null });
      const mockObservations = {
        data: [
          // Only generation, no root span (no observation with 'chat-query' in name)
          createMockGeneration(1),
        ],
      };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
      });

      const check = result.checks.find((c: any) => c.name === 'has_root_agent_span');
      expect(check).toBeDefined();
      expect(check?.passed).toBe(false);
    });
  });

  describe('checkGenerationSpanCount', () => {
    it('passes when generation count is within range', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace();
      const mockObservations = {
        data: [
          createMockObservation({ type: 'SPAN', name: 'chat-query' }),
          createMockGeneration(1),
          createMockGeneration(2),
        ],
      };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 5,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
      });

      const check = result.checks.find((c: any) => c.name === 'generation_span_count');
      expect(check).toBeDefined();
      expect(check?.passed).toBe(true);
    });

    it('fails when generation count is below minimum', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace();
      const mockObservations = {
        data: [
          createMockObservation({ type: 'SPAN', name: 'chat-query' }),
          // No generation spans
        ],
      };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 5,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
      });

      const check = result.checks.find((c: any) => c.name === 'generation_span_count');
      expect(check).toBeDefined();
      expect(check?.passed).toBe(false);
    });

    it('fails when generation count exceeds maximum', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace();
      const mockObservations = {
        data: [
          createMockObservation({ type: 'SPAN', name: 'chat-query' }),
          createMockGeneration(1),
          createMockGeneration(2),
          createMockGeneration(3),
          createMockGeneration(4),
        ],
      };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 2,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
      });

      const check = result.checks.find((c: any) => c.name === 'generation_span_count');
      expect(check).toBeDefined();
      expect(check?.passed).toBe(false);
    });
  });

  describe('checkToolSpanCount', () => {
    it('passes when tool count is within range', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace();
      const mockObservations = {
        data: [
          createMockObservation({ type: 'SPAN', name: 'chat-query' }),
          createMockGeneration(1),
          createMockToolSpan('Read'),
          createMockToolSpan('Glob'),
        ],
      };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 5,
        minToolSpans: 1,
        maxToolSpans: 3,
        hasOutput: true,
      });

      const check = result.checks.find((c: any) => c.name === 'tool_span_count');
      expect(check).toBeDefined();
      expect(check?.passed).toBe(true);
    });

    it('passes when zero tool spans expected and zero found', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace();
      const mockObservations = {
        data: [
          createMockObservation({ type: 'SPAN', name: 'chat-query' }),
          createMockGeneration(1),
        ],
      };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 5,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
      });

      const check = result.checks.find((c: any) => c.name === 'tool_span_count');
      expect(check).toBeDefined();
      expect(check?.passed).toBe(true);
    });

    it('fails when too few tool spans', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace();
      const mockObservations = {
        data: [
          createMockObservation({ type: 'SPAN', name: 'chat-query' }),
          createMockGeneration(1),
          // No tool spans but expecting at least 2
        ],
      };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 5,
        minToolSpans: 2,
        maxToolSpans: 5,
        hasOutput: true,
      });

      const check = result.checks.find((c: any) => c.name === 'tool_span_count');
      expect(check).toBeDefined();
      expect(check?.passed).toBe(false);
    });
  });

  describe('checkTraceOutput', () => {
    it('passes when trace has output and hasOutput is true', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace({ output: 'Some output' });
      const mockObservations = { data: [createMockGeneration(1)] };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
      });

      const check = result.checks.find((c: any) => c.name === 'has_trace_output');
      expect(check?.passed).toBe(true);
    });

    it('fails when trace has no output but hasOutput is true', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace({ output: null });
      const mockObservations = { data: [createMockGeneration(1)] };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
      });

      const check = result.checks.find((c: any) => c.name === 'has_trace_output');
      expect(check?.passed).toBe(false);
    });
  });

  describe('checkUsageMetadata', () => {
    it('passes when at least one generation has promptTokens > 0 (via usageDetails.input)', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace();
      const mockObservations = {
        data: [
          createMockGeneration(1, { usageDetails: { input: 150, output: 50 } }),
        ],
      };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
      });

      const check = result.checks.find((c: any) => c.name === 'has_usage_metadata');
      expect(check?.passed).toBe(true);
    });

    it('fails when no generation has usage data', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace();
      const mockObservations = {
        data: [
          createMockGeneration(1, { usageDetails: {} }),
        ],
      };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
      });

      const check = result.checks.find((c: any) => c.name === 'has_usage_metadata');
      expect(check?.passed).toBe(false);
    });
  });

  describe('checkRequiredTags', () => {
    it('passes when all required tags are present', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace({ tags: ['adhoc', 'first_turn', 'intent_general'] });
      const mockObservations = { data: [createMockGeneration(1)] };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
        requiredTags: ['adhoc', 'first_turn'],
      });

      const check = result.checks.find((c: any) => c.name === 'has_required_tags');
      expect(check?.passed).toBe(true);
    });

    it('fails when a required tag is missing', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace({ tags: ['adhoc'] });
      const mockObservations = { data: [createMockGeneration(1)] };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
        requiredTags: ['adhoc', 'first_turn'],
      });

      const check = result.checks.find((c: any) => c.name === 'has_required_tags');
      expect(check?.passed).toBe(false);
    });

    it('auto-passes when no requiredTags in expectations', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace({ tags: [] });
      const mockObservations = { data: [createMockGeneration(1)] };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
        // No requiredTags
      });

      const check = result.checks.find((c: any) => c.name === 'has_required_tags');
      expect(check?.passed).toBe(true);
    });
  });

  describe('checkTraceDuration', () => {
    it('passes when trace latency is under maxDurationMs', async () => {
      const mockClient = createMockClient();
      // latency is in seconds in Langfuse API
      const mockTrace = createMockTrace({ latency: 2.5 });
      const mockObservations = { data: [createMockGeneration(1)] };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
        maxDurationMs: 30000,
      });

      const check = result.checks.find((c: any) => c.name === 'trace_duration');
      expect(check?.passed).toBe(true);
    });

    it('fails when trace latency exceeds maxDurationMs', async () => {
      const mockClient = createMockClient();
      // 35 seconds in latency
      const mockTrace = createMockTrace({ latency: 35.0 });
      const mockObservations = { data: [createMockGeneration(1)] };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
        maxDurationMs: 30000,
      });

      const check = result.checks.find((c: any) => c.name === 'trace_duration');
      expect(check?.passed).toBe(false);
    });

    it('auto-passes when maxDurationMs is not set', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace({ latency: 100.0 });
      const mockObservations = { data: [createMockGeneration(1)] };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
        // No maxDurationMs
      });

      const check = result.checks.find((c: any) => c.name === 'trace_duration');
      expect(check?.passed).toBe(true);
    });
  });

  describe('checkNoUnexpectedErrors', () => {
    it('passes when no observations have ERROR level', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace();
      const mockObservations = {
        data: [
          createMockGeneration(1, { level: 'DEFAULT' }),
          createMockToolSpan('Read', { level: 'DEFAULT' }),
        ],
      };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 1,
        maxToolSpans: 1,
        hasOutput: true,
      });

      const check = result.checks.find((c: any) => c.name === 'no_unexpected_errors');
      expect(check?.passed).toBe(true);
    });

    it('fails when an observation has ERROR level and errors not expected', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace();
      const mockObservations = {
        data: [
          createMockGeneration(1),
          createMockToolSpan('Read', { level: 'ERROR' }),
        ],
      };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 1,
        maxToolSpans: 1,
        hasOutput: true,
        // expectsToolError not set (defaults to false)
      });

      const check = result.checks.find((c: any) => c.name === 'no_unexpected_errors');
      expect(check?.passed).toBe(false);
    });

    it('is skipped (passes) when expectsToolError is true', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace();
      const mockObservations = {
        data: [
          createMockGeneration(1),
          createMockToolSpan('Read', { level: 'ERROR' }),
        ],
      };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 1,
        maxToolSpans: 1,
        hasOutput: true,
        expectsToolError: true,
      });

      const check = result.checks.find((c: any) => c.name === 'no_unexpected_errors');
      expect(check?.passed).toBe(true);
    });
  });

  describe('checkToolErrorPresent', () => {
    it('passes when expectsToolError is true and a tool has error metadata', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace();
      const mockObservations = {
        data: [
          createMockGeneration(1),
          createMockToolSpan('Read', {
            level: 'ERROR',
            metadata: { isError: true },
          }),
        ],
      };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 1,
        maxToolSpans: 1,
        hasOutput: true,
        expectsToolError: true,
      });

      const check = result.checks.find((c: any) => c.name === 'tool_error_present');
      expect(check?.passed).toBe(true);
    });

    it('fails when expectsToolError is true but no tool has error', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace();
      const mockObservations = {
        data: [
          createMockGeneration(1),
          createMockToolSpan('Read', {
            level: 'DEFAULT',
            metadata: { isError: false },
          }),
        ],
      };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 1,
        maxToolSpans: 1,
        hasOutput: true,
        expectsToolError: true,
      });

      const check = result.checks.find((c: any) => c.name === 'tool_error_present');
      expect(check?.passed).toBe(false);
    });

    it('auto-passes when expectsToolError is not true', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace();
      const mockObservations = {
        data: [createMockGeneration(1)],
      };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
      });

      const check = result.checks.find((c: any) => c.name === 'tool_error_present');
      expect(check?.passed).toBe(true);
    });
  });

  describe('checkTraceMetadata', () => {
    it('passes when trace metadata has conversationId and model', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace({
        metadata: { conversationId: 'conv-123', model: 'claude-sonnet-4-6' },
      });
      const mockObservations = { data: [createMockGeneration(1)] };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
      });

      const check = result.checks.find((c: any) => c.name === 'has_trace_metadata');
      expect(check?.passed).toBe(true);
    });

    it('fails when trace metadata is missing conversationId', async () => {
      const mockClient = createMockClient();
      // sessionId: null — verifier checks trace.sessionId for conversationId
      // metadata has no conversationId — disables v4 fallback too
      // observations have no model metadata — but trace.metadata has model so model passes
      const mockTrace = createMockTrace({
        sessionId: null,
        metadata: { model: 'claude-sonnet-4-6' },
      });
      const mockObservations = { data: [createMockGeneration(1)] };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
      });

      const check = result.checks.find((c: any) => c.name === 'has_trace_metadata');
      expect(check?.passed).toBe(false);
    });

    it('fails when trace metadata is null', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace({ metadata: null });
      const mockObservations = { data: [createMockGeneration(1)] };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
      });

      const check = result.checks.find((c: any) => c.name === 'has_trace_metadata');
      expect(check?.passed).toBe(false);
    });
  });

  describe('full scenario: simple question', () => {
    it('all checks pass for a well-formed simple question trace', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace({
        output: 'Hello! I am Claude.',
        tags: ['adhoc', 'first_turn'],
        metadata: { conversationId: 'conv-eval-1', model: 'claude-sonnet-4-6' },
        latency: 1.5,
      });
      const mockObservations = {
        data: [
          createMockObservation({ type: 'SPAN', name: 'chat-query' }),
          createMockGeneration(1, { usageDetails: { input: 200, output: 80 } }),
        ],
      };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 3,
        minToolSpans: 0,
        maxToolSpans: 0,
        hasOutput: true,
        requiredTags: ['adhoc', 'first_turn'],
        maxDurationMs: 30000,
      });

      expect(result.passed).toBe(true);
      expect(result.checks.every((c: any) => c.passed)).toBe(true);
      expect(result.traceUrl).toContain('langfuse.com');
    });
  });

  describe('full scenario: error case', () => {
    it('all checks pass for a trace with expected tool error', async () => {
      const mockClient = createMockClient();
      const mockTrace = createMockTrace({
        output: 'I encountered an error reading the file.',
        tags: ['adhoc', 'first_turn'],
        metadata: { conversationId: 'conv-eval-err', model: 'claude-sonnet-4-6' },
        latency: 3.0,
      });
      const mockObservations = {
        data: [
          createMockObservation({ type: 'SPAN', name: 'chat-query' }),
          createMockGeneration(1, { usageDetails: { input: 200, output: 80 } }),
          createMockGeneration(2, { usageDetails: { input: 300, output: 100 } }),
          createMockToolSpan('Read', {
            level: 'ERROR',
            metadata: { isError: true },
          }),
        ],
      };

      mockClient.fetchTrace.mockResolvedValue(mockTrace);
      mockClient.fetchObservations.mockResolvedValue(mockObservations);

      const verifier = new TraceVerifier(mockClient);
      const result = await verifier.verify('trace-abc-123', {
        minGenerationSpans: 1,
        maxGenerationSpans: 5,
        minToolSpans: 1,
        maxToolSpans: 3,
        hasOutput: true,
        requiredTags: ['adhoc'],
        maxDurationMs: 30000,
        expectsToolError: true,
      });

      expect(result.passed).toBe(true);
    });
  });
});
