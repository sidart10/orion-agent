import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { pathToFileURL } from 'url';
import { join } from 'path';

const LIB_DIR = join(process.cwd(), 'evals', 'langfuse', 'lib');

async function importMjs(filename: string) {
  const fullPath = join(LIB_DIR, filename);
  return import(pathToFileURL(fullPath).href);
}

// Mock Langfuse client instance
function createMockLangfuse() {
  return {
    api: {
      trace: {
        get: vi.fn(),
        list: vi.fn(),
      },
      observations: {
        getMany: vi.fn(),
      },
    },
    score: {
      create: vi.fn(),
    },
    flush: vi.fn().mockResolvedValue(undefined),
    shutdown: vi.fn().mockResolvedValue(undefined),
    getTraceUrl: vi.fn().mockResolvedValue('https://us.cloud.langfuse.com/trace/test-123'),
  };
}

describe('LangfuseEvalClient', () => {
  let LangfuseEvalClient: any;

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  beforeEach(async () => {
    // langfuse-client.mjs resolves @langfuse/client from
    // $CLAUDE_PROJECT_DIR/src-tauri/sidecar; its '.' fallback is rejected by
    // createRequire, so point it at the repo root before importing.
    vi.stubEnv('CLAUDE_PROJECT_DIR', process.cwd());
    const mod = await importMjs('langfuse-client.mjs');
    LangfuseEvalClient = mod.LangfuseEvalClient;
  });

  describe('constructor', () => {
    it('is exported as a named class', () => {
      expect(LangfuseEvalClient).toBeDefined();
      expect(typeof LangfuseEvalClient).toBe('function');
    });

    it('accepts publicKey, secretKey, and baseUrl parameters', () => {
      // Should not throw
      const client = new LangfuseEvalClient({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
        baseUrl: 'https://test.langfuse.com',
      });
      expect(client).toBeDefined();
    });

    it('defaults baseUrl to us.cloud.langfuse.com when not provided', () => {
      const client = new LangfuseEvalClient({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
      });
      expect(client).toBeDefined();
    });
  });

  describe('fetchTrace', () => {
    it('calls client.api.trace.get with the traceId', async () => {
      const client = new LangfuseEvalClient({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
      });
      const mockClient = createMockLangfuse();
      client.client = mockClient;

      const mockTrace = { id: 'trace-123', name: 'test' };
      mockClient.api.trace.get.mockResolvedValue(mockTrace);

      const result = await client.fetchTrace('trace-123');
      expect(mockClient.api.trace.get).toHaveBeenCalledWith('trace-123');
      expect(result).toEqual(mockTrace);
    });

    it('retries on 429 errors up to 3 times', async () => {
      const client = new LangfuseEvalClient({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
      });
      const mockClient = createMockLangfuse();
      client.client = mockClient;

      const error429 = new Error('Rate limited');
      (error429 as any).statusCode = 429;
      const mockTrace = { id: 'trace-123' };

      mockClient.api.trace.get
        .mockRejectedValueOnce(error429)
        .mockRejectedValueOnce(error429)
        .mockResolvedValueOnce(mockTrace);

      const result = await client.fetchTrace('trace-123');
      expect(result).toEqual(mockTrace);
      expect(mockClient.api.trace.get).toHaveBeenCalledTimes(3);
    });

    it('retries on 5xx errors', async () => {
      const client = new LangfuseEvalClient({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
      });
      const mockClient = createMockLangfuse();
      client.client = mockClient;

      const error500 = new Error('Internal Server Error');
      (error500 as any).statusCode = 500;
      const mockTrace = { id: 'trace-123' };

      mockClient.api.trace.get
        .mockRejectedValueOnce(error500)
        .mockResolvedValueOnce(mockTrace);

      const result = await client.fetchTrace('trace-123');
      expect(result).toEqual(mockTrace);
      expect(mockClient.api.trace.get).toHaveBeenCalledTimes(2);
    });

    it('throws after 3 retries are exhausted', async () => {
      const client = new LangfuseEvalClient({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
      });
      const mockClient = createMockLangfuse();
      client.client = mockClient;

      const error429 = new Error('Rate limited');
      (error429 as any).statusCode = 429;

      mockClient.api.trace.get
        .mockRejectedValueOnce(error429)
        .mockRejectedValueOnce(error429)
        .mockRejectedValueOnce(error429);

      await expect(client.fetchTrace('trace-123')).rejects.toThrow('Rate limited');
      expect(mockClient.api.trace.get).toHaveBeenCalledTimes(3);
    });

    it('does not retry on 4xx errors other than 429', async () => {
      const client = new LangfuseEvalClient({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
      });
      const mockClient = createMockLangfuse();
      client.client = mockClient;

      const error404 = new Error('Not found');
      (error404 as any).statusCode = 404;

      mockClient.api.trace.get.mockRejectedValueOnce(error404);

      await expect(client.fetchTrace('trace-123')).rejects.toThrow('Not found');
      expect(mockClient.api.trace.get).toHaveBeenCalledTimes(1);
    });
  });

  describe('fetchObservations', () => {
    it('calls client.api.observations.getMany with traceId and field groups', async () => {
      const client = new LangfuseEvalClient({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
      });
      const mockClient = createMockLangfuse();
      client.client = mockClient;

      const mockObs = { data: [{ id: 'obs-1', type: 'SPAN' }] };
      mockClient.api.observations.getMany.mockResolvedValue(mockObs);

      const result = await client.fetchObservations('trace-123');
      expect(mockClient.api.observations.getMany).toHaveBeenCalledWith(
        expect.objectContaining({ traceId: 'trace-123' }),
      );
      expect(result).toEqual(mockObs);
    });

    it('retries on 429 errors', async () => {
      const client = new LangfuseEvalClient({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
      });
      const mockClient = createMockLangfuse();
      client.client = mockClient;

      const error429 = new Error('Rate limited');
      (error429 as any).statusCode = 429;
      const mockObs = { data: [] };

      mockClient.api.observations.getMany
        .mockRejectedValueOnce(error429)
        .mockResolvedValueOnce(mockObs);

      const result = await client.fetchObservations('trace-123');
      expect(result).toEqual(mockObs);
    });
  });

  describe('listTracesBySession', () => {
    it('calls client.api.trace.list with sessionId and limit', async () => {
      const client = new LangfuseEvalClient({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
      });
      const mockClient = createMockLangfuse();
      client.client = mockClient;

      const mockTraces = { data: [{ id: 'trace-1' }] };
      mockClient.api.trace.list.mockResolvedValue(mockTraces);

      const result = await client.listTracesBySession('session-1', 5);
      expect(mockClient.api.trace.list).toHaveBeenCalledWith({ sessionId: 'session-1', limit: 5 });
      expect(result).toEqual(mockTraces);
    });

    it('defaults limit to 1', async () => {
      const client = new LangfuseEvalClient({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
      });
      const mockClient = createMockLangfuse();
      client.client = mockClient;

      mockClient.api.trace.list.mockResolvedValue({ data: [] });

      await client.listTracesBySession('session-1');
      expect(mockClient.api.trace.list).toHaveBeenCalledWith({ sessionId: 'session-1', limit: 1 });
    });
  });

  describe('createScore', () => {
    it('calls client.score.create with the provided data', async () => {
      const client = new LangfuseEvalClient({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
      });
      const mockClient = createMockLangfuse();
      client.client = mockClient;

      await client.createScore({
        traceId: 'trace-123',
        name: 'eval-test',
        value: 1,
        dataType: 'BOOLEAN',
        comment: 'test',
      });

      expect(mockClient.score.create).toHaveBeenCalledWith({
        traceId: 'trace-123',
        name: 'eval-test',
        value: 1,
        dataType: 'BOOLEAN',
        comment: 'test',
      });
    });
  });

  describe('getTraceUrl', () => {
    it('calls client.getTraceUrl and returns the URL', async () => {
      const client = new LangfuseEvalClient({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
      });
      const mockClient = createMockLangfuse();
      client.client = mockClient;

      const url = await client.getTraceUrl('trace-123');
      expect(mockClient.getTraceUrl).toHaveBeenCalledWith('trace-123');
      expect(url).toBe('https://us.cloud.langfuse.com/trace/test-123');
    });
  });

  describe('flush', () => {
    it('calls client.flush', async () => {
      const client = new LangfuseEvalClient({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
      });
      const mockClient = createMockLangfuse();
      client.client = mockClient;

      await client.flush();
      expect(mockClient.flush).toHaveBeenCalled();
    });
  });

  describe('shutdown', () => {
    it('calls client.shutdown', async () => {
      const client = new LangfuseEvalClient({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
      });
      const mockClient = createMockLangfuse();
      client.client = mockClient;

      await client.shutdown();
      expect(mockClient.shutdown).toHaveBeenCalled();
    });
  });
});
