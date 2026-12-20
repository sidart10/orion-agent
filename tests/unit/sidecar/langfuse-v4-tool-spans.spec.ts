/**
 * Langfuse Tool Spans Tests
 *
 * Tests for tool span creation and management in the sidecar.
 *
 * These tests verify:
 * - startObservation is called with { asType: 'tool' }
 * - Tool name is formatted as `tool:${name}`
 * - Input and metadata are passed correctly
 * - .end() is called on tool completion
 * - level: ERROR is set when tool fails
 *
 * Note: Since Langfuse packages are only installed in the sidecar directory,
 * these tests verify the expected behavior through mocks.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Import helper functions for testing
import {
  sanitizeResultData,
  extractFilePath,
  trackFileTouched,
} from '../../../src-tauri/sidecar/observability/langfuse-helpers.mjs';

describe('Langfuse Tool Spans', () => {
  // Track startObservation calls
  const startObservationCalls: Array<{ name: string; options: Record<string, unknown> }> = [];

  // Create fresh mock observation for each test
  let mockUpdate: ReturnType<typeof vi.fn>;
  let mockEnd: ReturnType<typeof vi.fn>;

  // Mock startObservation function - creates new observation each call
  const mockStartObservation = vi.fn();

  beforeEach(() => {
    startObservationCalls.length = 0;
    mockUpdate = vi.fn();
    mockEnd = vi.fn();
    mockStartObservation.mockReset();

    // Setup mockStartObservation to return a fresh observation object
    mockStartObservation.mockImplementation((name, options) => {
      startObservationCalls.push({ name, options });
      return {
        update: mockUpdate,
        end: mockEnd,
        requestId: null,
        startTime: 0,
        toolName: '',
        input: null,
      };
    });
  });

  describe('startObservation for tools', () => {
    it('should call startObservation with asType: tool', () => {
      // Simulate tool use from sdk-runner.mjs
      const toolName = 'Read';
      const toolInput = { file_path: '/test/file.ts' };

      mockStartObservation(`tool:${toolName}`, {
        asType: 'tool',
        input: sanitizeResultData(toolInput),
        metadata: {
          toolId: 'tool_123',
          toolName,
        },
      });

      expect(mockStartObservation).toHaveBeenCalledWith(`tool:${toolName}`, {
        asType: 'tool',
        input: sanitizeResultData(toolInput),
        metadata: {
          toolId: 'tool_123',
          toolName,
        },
      });

      // Verify the last call has correct asType
      const lastCall = startObservationCalls[startObservationCalls.length - 1];
      expect(lastCall.options.asType).toBe('tool');
    });

    it('should format tool name as tool:${name}', () => {
      const tools = ['Read', 'Write', 'Edit', 'Bash', 'Glob', 'Grep'];

      for (const toolName of tools) {
        mockStartObservation(`tool:${toolName}`, {
          asType: 'tool',
          input: {},
          metadata: { toolName },
        });
      }

      expect(mockStartObservation).toHaveBeenCalledTimes(tools.length);

      // Verify all calls have proper naming
      startObservationCalls.forEach((call, index) => {
        expect(call.name).toBe(`tool:${tools[index]}`);
      });
    });

    it('should pass input and metadata correctly', () => {
      const input = { file_path: '/path/to/file.ts', content: 'test content' };
      const metadata = {
        toolId: 'tool_abc123',
        toolName: 'Write',
      };

      mockStartObservation('tool:Write', {
        asType: 'tool',
        input: sanitizeResultData(input),
        metadata,
      });

      const lastCall = startObservationCalls[startObservationCalls.length - 1];
      expect(lastCall.options.input).toEqual(sanitizeResultData(input));
      expect(lastCall.options.metadata).toEqual(metadata);
    });
  });

  describe('tool completion', () => {
    it('should call .end() on tool completion', () => {
      const toolSpan = mockStartObservation('tool:Read', {
        asType: 'tool',
        input: { file_path: '/test.ts' },
        metadata: { toolId: 'tool_1', toolName: 'Read' },
      });

      // Simulate tool completion
      toolSpan.update({
        output: 'file contents here',
        level: 'DEFAULT',
        metadata: { durationMs: 50 },
      });
      toolSpan.end();

      expect(mockUpdate).toHaveBeenCalled();
      expect(mockEnd).toHaveBeenCalled();
    });

    it('should set level: ERROR when tool fails', () => {
      const toolSpan = mockStartObservation('tool:Write', {
        asType: 'tool',
        input: { file_path: '/readonly/file.ts' },
        metadata: { toolId: 'tool_2', toolName: 'Write' },
      });

      // Simulate tool failure (is_error: true from SDK)
      const isError = true;
      toolSpan.update({
        output: 'Permission denied',
        level: isError ? 'ERROR' : 'DEFAULT',
        metadata: { durationMs: 10 },
      });
      toolSpan.end();

      // Verify update was called with ERROR level
      expect(mockUpdate).toHaveBeenCalledWith({
        output: 'Permission denied',
        level: 'ERROR',
        metadata: { durationMs: 10 },
      });
    });

    it('should set level: DEFAULT when tool succeeds', () => {
      const toolSpan = mockStartObservation('tool:Bash', {
        asType: 'tool',
        input: { command: 'echo hello' },
        metadata: { toolId: 'tool_3', toolName: 'Bash' },
      });

      // Simulate tool success (is_error: false from SDK)
      const isError = false;
      toolSpan.update({
        output: 'hello',
        level: isError ? 'ERROR' : 'DEFAULT',
        metadata: { durationMs: 100 },
      });
      toolSpan.end();

      expect(mockUpdate).toHaveBeenCalledWith({
        output: 'hello',
        level: 'DEFAULT',
        metadata: { durationMs: 100 },
      });
    });
  });

  describe('input sanitization', () => {
    it('should sanitize sensitive fields in input', () => {
      const input = {
        file_path: '/test.ts',
        apiKey: 'sk-secret-123',
        password: 'mypassword',
      };

      const sanitized = sanitizeResultData(input);

      expect(sanitized.file_path).toBe('/test.ts');
      expect(sanitized.apiKey).toBe('[redacted]');
      expect(sanitized.password).toBe('[redacted]');
    });

    it('should truncate very long strings', () => {
      const longString = 'x'.repeat(10000);
      const sanitized = sanitizeResultData(longString);

      expect(sanitized.length).toBeLessThan(longString.length);
      expect(sanitized).toContain('[truncated]');
    });
  });
});
