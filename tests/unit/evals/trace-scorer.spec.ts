import { describe, it, expect, vi, beforeEach } from 'vitest';
import { pathToFileURL } from 'url';
import { join } from 'path';

const LIB_DIR = join(process.cwd(), 'evals', 'langfuse', 'lib');

async function importMjs(filename: string) {
  const fullPath = join(LIB_DIR, filename);
  return import(pathToFileURL(fullPath).href);
}

function createMockClient() {
  return {
    createScore: vi.fn().mockResolvedValue(undefined),
    flush: vi.fn().mockResolvedValue(undefined),
    getTraceUrl: vi.fn().mockResolvedValue('https://us.cloud.langfuse.com/trace/trace-abc-123'),
  };
}

function createPassingVerificationResult(overrides: Record<string, any> = {}) {
  return {
    passed: true,
    checks: [
      { name: 'has_root_agent_span', passed: true, expected: 'at least 1', actual: '1 found' },
      { name: 'generation_span_count', passed: true, expected: '1-3', actual: '2' },
      { name: 'tool_span_count', passed: true, expected: '1-2', actual: '1' },
      { name: 'has_trace_output', passed: true, expected: 'truthy output', actual: 'output present' },
      { name: 'has_usage_metadata', passed: true, expected: 'promptTokens > 0', actual: 'found in gen obs' },
      { name: 'has_required_tags', passed: true, expected: 'adhoc, first_turn', actual: 'all present' },
      { name: 'trace_duration', passed: true, expected: '<= 30000ms', actual: '2500ms' },
      { name: 'no_unexpected_errors', passed: true, expected: 'no ERROR level', actual: '0 errors' },
      { name: 'tool_error_present', passed: true, expected: 'auto-pass (not expected)', actual: 'n/a' },
      { name: 'has_trace_metadata', passed: true, expected: 'conversationId, model', actual: 'all present' },
    ],
    traceUrl: 'https://us.cloud.langfuse.com/trace/trace-abc-123',
    trace: {
      id: 'trace-abc-123',
      latency: 2.5,
      totalCost: 0.003,
      metadata: { conversationId: 'conv-123', model: 'claude-sonnet-4-6' },
    },
    observations: [
      { id: 'gen-1', type: 'GENERATION', name: 'api-turn-1' },
      { id: 'tool-Read', type: 'SPAN', name: 'tool:Read' },
    ],
    ...overrides,
  };
}

function createFailingVerificationResult(overrides: Record<string, any> = {}) {
  return {
    passed: false,
    checks: [
      { name: 'has_root_agent_span', passed: true, expected: 'at least 1', actual: '1 found' },
      { name: 'generation_span_count', passed: true, expected: '1-3', actual: '2' },
      { name: 'tool_span_count', passed: false, expected: '2-5', actual: '0' },
      { name: 'has_trace_output', passed: true, expected: 'truthy output', actual: 'output present' },
      { name: 'has_usage_metadata', passed: true, expected: 'promptTokens > 0', actual: 'found in gen obs' },
      { name: 'has_required_tags', passed: true, expected: 'adhoc', actual: 'all present' },
      { name: 'trace_duration', passed: false, expected: '<= 10000ms', actual: '15000ms' },
      { name: 'no_unexpected_errors', passed: true, expected: 'no ERROR level', actual: '0 errors' },
      { name: 'tool_error_present', passed: true, expected: 'auto-pass', actual: 'n/a' },
      { name: 'has_trace_metadata', passed: true, expected: 'conversationId, model', actual: 'all present' },
    ],
    traceUrl: 'https://us.cloud.langfuse.com/trace/trace-abc-123',
    trace: {
      id: 'trace-abc-123',
      latency: 15.0,
      totalCost: 0.01,
      metadata: { conversationId: 'conv-123', model: 'claude-sonnet-4-6' },
    },
    observations: [
      { id: 'gen-1', type: 'GENERATION', name: 'api-turn-1' },
      { id: 'gen-2', type: 'GENERATION', name: 'api-turn-2' },
    ],
    ...overrides,
  };
}

describe('TraceScorer', () => {
  let TraceScorer: any;

  beforeEach(async () => {
    const mod = await importMjs('trace-scorer.mjs');
    TraceScorer = mod.TraceScorer;
  });

  describe('constructor', () => {
    it('is exported as a named class', () => {
      expect(TraceScorer).toBeDefined();
      expect(typeof TraceScorer).toBe('function');
    });

    it('accepts a LangfuseEvalClient instance', () => {
      const mockClient = createMockClient();
      const scorer = new TraceScorer(mockClient);
      expect(scorer).toBeDefined();
    });
  });

  describe('scoreTrace', () => {
    it('returns an array of scores', async () => {
      const mockClient = createMockClient();
      const scorer = new TraceScorer(mockClient);
      const result = createPassingVerificationResult();

      const scores = await scorer.scoreTrace('trace-abc-123', result);

      expect(Array.isArray(scores)).toBe(true);
      expect(scores.length).toBeGreaterThanOrEqual(5);
    });

    it('each score has name, value, and dataType', async () => {
      const mockClient = createMockClient();
      const scorer = new TraceScorer(mockClient);
      const result = createPassingVerificationResult();

      const scores = await scorer.scoreTrace('trace-abc-123', result);

      for (const score of scores) {
        expect(score).toHaveProperty('name');
        expect(score).toHaveProperty('value');
        expect(score).toHaveProperty('dataType');
        expect(typeof score.name).toBe('string');
        expect(['BOOLEAN', 'NUMERIC']).toContain(score.dataType);
      }
    });

    it('creates eval-structural-pass score as BOOLEAN', async () => {
      const mockClient = createMockClient();
      const scorer = new TraceScorer(mockClient);
      const result = createPassingVerificationResult();

      const scores = await scorer.scoreTrace('trace-abc-123', result);

      const structuralPass = scores.find((s: any) => s.name === 'eval-structural-pass');
      expect(structuralPass).toBeDefined();
      expect(structuralPass?.dataType).toBe('BOOLEAN');
      expect(structuralPass?.value).toBe(1); // passed
    });

    it('eval-structural-pass is 0 when verification failed', async () => {
      const mockClient = createMockClient();
      const scorer = new TraceScorer(mockClient);
      const result = createFailingVerificationResult();

      const scores = await scorer.scoreTrace('trace-abc-123', result);

      const structuralPass = scores.find((s: any) => s.name === 'eval-structural-pass');
      expect(structuralPass?.value).toBe(0);
    });

    it('creates eval-completeness score as NUMERIC between 0 and 1', async () => {
      const mockClient = createMockClient();
      const scorer = new TraceScorer(mockClient);
      const result = createPassingVerificationResult();

      const scores = await scorer.scoreTrace('trace-abc-123', result);

      const completeness = scores.find((s: any) => s.name === 'eval-completeness');
      expect(completeness).toBeDefined();
      expect(completeness?.dataType).toBe('NUMERIC');
      expect(completeness?.value).toBe(1.0); // 10/10 checks passed
    });

    it('eval-completeness reflects partial pass ratio', async () => {
      const mockClient = createMockClient();
      const scorer = new TraceScorer(mockClient);
      const result = createFailingVerificationResult();
      // 8 of 10 checks passed

      const scores = await scorer.scoreTrace('trace-abc-123', result);

      const completeness = scores.find((s: any) => s.name === 'eval-completeness');
      expect(completeness?.value).toBe(0.8); // 8/10
    });

    it('creates eval-latency score as NUMERIC in ms', async () => {
      const mockClient = createMockClient();
      const scorer = new TraceScorer(mockClient);
      const result = createPassingVerificationResult();

      const scores = await scorer.scoreTrace('trace-abc-123', result);

      const latency = scores.find((s: any) => s.name === 'eval-latency');
      expect(latency).toBeDefined();
      expect(latency?.dataType).toBe('NUMERIC');
      // trace.latency is 2.5 seconds = 2500ms
      expect(latency?.value).toBe(2500);
    });

    it('creates eval-cost score as NUMERIC in USD', async () => {
      const mockClient = createMockClient();
      const scorer = new TraceScorer(mockClient);
      const result = createPassingVerificationResult();

      const scores = await scorer.scoreTrace('trace-abc-123', result);

      const cost = scores.find((s: any) => s.name === 'eval-cost');
      expect(cost).toBeDefined();
      expect(cost?.dataType).toBe('NUMERIC');
      expect(cost?.value).toBe(0.003);
    });

    it('eval-cost is 0 when totalCost is null', async () => {
      const mockClient = createMockClient();
      const scorer = new TraceScorer(mockClient);
      const result = createPassingVerificationResult({
        trace: {
          id: 'trace-abc-123',
          latency: 2.5,
          totalCost: null,
          metadata: { conversationId: 'conv-123', model: 'claude-sonnet-4-6' },
        },
      });

      const scores = await scorer.scoreTrace('trace-abc-123', result);

      const cost = scores.find((s: any) => s.name === 'eval-cost');
      expect(cost?.value).toBe(0);
    });

    it('creates eval-tool-accuracy score as BOOLEAN', async () => {
      const mockClient = createMockClient();
      const scorer = new TraceScorer(mockClient);
      const result = createPassingVerificationResult();

      const scores = await scorer.scoreTrace('trace-abc-123', result);

      const toolAccuracy = scores.find((s: any) => s.name === 'eval-tool-accuracy');
      expect(toolAccuracy).toBeDefined();
      expect(toolAccuracy?.dataType).toBe('BOOLEAN');
      expect(toolAccuracy?.value).toBe(1); // tool count in range and no unexpected errors
    });

    it('eval-tool-accuracy is 0 when tool count check failed', async () => {
      const mockClient = createMockClient();
      const scorer = new TraceScorer(mockClient);
      const result = createFailingVerificationResult();
      // tool_span_count check is passed=false in the failing result

      const scores = await scorer.scoreTrace('trace-abc-123', result);

      const toolAccuracy = scores.find((s: any) => s.name === 'eval-tool-accuracy');
      expect(toolAccuracy?.value).toBe(0);
    });

    it('calls client.createScore for each score', async () => {
      const mockClient = createMockClient();
      const scorer = new TraceScorer(mockClient);
      const result = createPassingVerificationResult();

      const scores = await scorer.scoreTrace('trace-abc-123', result);

      expect(mockClient.createScore).toHaveBeenCalledTimes(scores.length);
      for (const call of mockClient.createScore.mock.calls) {
        expect(call[0]).toHaveProperty('traceId', 'trace-abc-123');
        expect(call[0]).toHaveProperty('name');
        expect(call[0]).toHaveProperty('value');
        expect(call[0]).toHaveProperty('dataType');
        expect(call[0]).toHaveProperty('comment');
      }
    });

    it('calls client.flush after scoring', async () => {
      const mockClient = createMockClient();
      const scorer = new TraceScorer(mockClient);
      const result = createPassingVerificationResult();

      await scorer.scoreTrace('trace-abc-123', result);

      expect(mockClient.flush).toHaveBeenCalled();
    });

    it('does not crash if one score creation fails', async () => {
      const mockClient = createMockClient();
      // First call fails, rest succeed
      mockClient.createScore
        .mockRejectedValueOnce(new Error('Network error'))
        .mockResolvedValue(undefined);

      const scorer = new TraceScorer(mockClient);
      const result = createPassingVerificationResult();

      // Should not throw
      const scores = await scorer.scoreTrace('trace-abc-123', result);
      expect(scores.length).toBeGreaterThanOrEqual(5);
      expect(mockClient.flush).toHaveBeenCalled();
    });

    it('score comments include timestamp', async () => {
      const mockClient = createMockClient();
      const scorer = new TraceScorer(mockClient);
      const result = createPassingVerificationResult();

      await scorer.scoreTrace('trace-abc-123', result);

      for (const call of mockClient.createScore.mock.calls) {
        const comment = call[0].comment;
        expect(comment).toMatch(/\d{4}-\d{2}-\d{2}T/);
      }
    });
  });
});
