/**
 * Type definitions for Langfuse Observability Integration testing
 *
 * These types represent the expected shape of Langfuse API payloads
 * for trace and span ingestion.
 */

/**
 * Langfuse trace record
 *
 * Represents a top-level trace (e.g., a complete chat query)
 */
export interface LangfuseTrace {
  /** Unique trace identifier */
  id: string;
  /** Trace name (e.g., 'chat-query') */
  name: string;
  /** Input data (e.g., user query) */
  input?: unknown;
  /** Output data (e.g., assistant response) */
  output?: unknown;
  /** Arbitrary metadata */
  metadata?: Record<string, unknown>;
  /** ISO 8601 timestamp */
  timestamp: string;
  /** Session ID for grouping related traces */
  sessionId?: string;
  /** User identifier */
  userId?: string;
  /** Tags for filtering */
  tags?: string[];
  /** Error level if trace failed */
  level?: 'DEFAULT' | 'DEBUG' | 'WARNING' | 'ERROR';
  /** Status message for errors */
  statusMessage?: string;
}

/**
 * Langfuse span record
 *
 * Represents a nested operation within a trace (e.g., a tool call)
 */
export interface LangfuseSpan {
  /** Unique span identifier */
  id: string;
  /** Parent trace ID */
  traceId: string;
  /** Span-specific ID (may differ from id) */
  spanId: string;
  /** Span name (e.g., 'tool:Read') */
  name: string;
  /** Parent span ID for nested operations */
  parentSpanId?: string;
  /** ISO 8601 start time */
  startTime: string;
  /** ISO 8601 end time (when span completes) */
  endTime?: string;
  /** Input data to the operation */
  input?: unknown;
  /** Output data from the operation */
  output?: unknown;
  /** Arbitrary metadata */
  metadata?: Record<string, unknown>;
  /** Error level */
  level?: 'DEFAULT' | 'DEBUG' | 'WARNING' | 'ERROR';
  /** Status message */
  statusMessage?: string;
}

/**
 * Langfuse generation record (for LLM calls)
 *
 * Represents an LLM generation within a trace
 */
export interface LangfuseGeneration {
  /** Unique generation identifier */
  id: string;
  /** Parent trace ID */
  traceId: string;
  /** Generation name */
  name: string;
  /** Model used */
  model?: string;
  /** Model parameters */
  modelParameters?: Record<string, unknown>;
  /** Prompt/input messages */
  input?: unknown;
  /** Generated output */
  output?: unknown;
  /** Token usage */
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
  /** ISO 8601 start time */
  startTime: string;
  /** ISO 8601 end time */
  endTime?: string;
  /** Metadata */
  metadata?: Record<string, unknown>;
}

/**
 * Langfuse ingestion batch event
 *
 * The format of events sent to /api/public/ingestion endpoint
 */
export interface LangfuseIngestionEvent {
  /** Event type */
  type: 'trace-create' | 'span-create' | 'span-update' | 'generation-create' | 'generation-update';
  /** Event ID */
  id: string;
  /** ISO 8601 timestamp */
  timestamp: string;
  /** Event body (varies by type) */
  body: LangfuseTrace | LangfuseSpan | LangfuseGeneration;
}

/**
 * Langfuse ingestion batch payload
 *
 * Payload sent to POST /api/public/ingestion
 */
export interface LangfuseIngestionPayload {
  /** Batch of events */
  batch: LangfuseIngestionEvent[];
}

/**
 * Langfuse API response
 */
export interface LangfuseIngestionResponse {
  /** Status indicator */
  status: 'ok' | 'error';
  /** Error details if failed */
  errors?: Array<{
    id: string;
    message: string;
  }>;
}

/**
 * Mock Langfuse client interface for testing
 *
 * Represents the expected public API of a Langfuse client wrapper
 */
export interface MockLangfuseClient {
  /** Check if Langfuse is enabled */
  isEnabled: () => boolean;
  /** Start a new trace */
  startTrace: (name: string, options?: Partial<LangfuseTrace>) => MockLangfuseSpan;
  /** Flush pending events */
  flush: () => Promise<void>;
  /** Shutdown the client */
  shutdown: () => Promise<void>;
}

/**
 * Mock Langfuse span interface for testing
 *
 * Represents a span that can be updated and ended
 */
export interface MockLangfuseSpan {
  /** Span ID */
  id: string;
  /** Update span attributes */
  update: (data: Partial<LangfuseSpan | LangfuseTrace>) => void;
  /** Update parent trace */
  updateTrace: (data: Partial<LangfuseTrace>) => void;
  /** Start a child span */
  startSpan: (name: string, options?: Partial<LangfuseSpan>) => MockLangfuseSpan;
  /** End the span */
  end: () => void;
}
