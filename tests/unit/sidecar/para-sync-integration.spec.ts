/**
 * PARA Sync Integration Tests - TDD RED Phase
 *
 * These tests verify:
 * - handleToolCompleteWithParaSync() - Wrapper that emits paraSync after PARA writes
 * - Integration between sdk-runner toolComplete and sync-event-builder
 *
 * The handler is called after toolComplete for Write/Edit tools.
 * It checks if the path is within ~/Orion/ PARA directories and emits
 * a paraSync event for Rust to handle DB sync.
 *
 * NOTE: The implementation does NOT exist yet. All tests should FAIL
 * until handleToolCompleteWithParaSync is implemented.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { homedir } from 'os';

// =============================================================================
// Mock stat function for Issue #3 (actual file mtime)
// Using dependency injection instead of vi.mock (ESM limitation with .mjs files)
// =============================================================================
const mockStat = vi.fn().mockResolvedValue({
  mtimeMs: 1706875200000, // Fixed mtime for deterministic tests
});

// =============================================================================
// Import from the module
// =============================================================================

// This is the handler we're testing
import { handleToolCompleteWithParaSync } from '../../../src-tauri/sidecar/para-sync-handler.mjs';

// =============================================================================
// Type Definitions
// =============================================================================

interface ToolCompleteEvent {
  type: 'toolComplete';
  id: string;
  toolId: string;
  toolName: string;
  input: {
    file_path?: string;
    [key: string]: unknown;
  };
  result: string;
  isError: boolean;
}

interface ParaSyncEvent {
  type: 'paraSync';
  id: string;
  entityType: 'project' | 'area' | 'resource' | 'inbox' | 'archive';
  filePath: string;
  fileMtime: number;
}

type EmitFn = (event: Record<string, unknown>) => void;

interface HandlerOptions {
  statFn?: typeof mockStat;
}

// =============================================================================
// Test Factories
// =============================================================================

/**
 * Creates a mock toolComplete event for a Write tool
 */
function createWriteToolCompleteEvent(
  overrides: Partial<{
    id: string;
    toolId: string;
    filePath: string;
    result: string;
    isError: boolean;
  }> = {}
): ToolCompleteEvent {
  return {
    type: 'toolComplete',
    id: overrides.id ?? 'req_123',
    toolId: overrides.toolId ?? 'tool_456',
    toolName: 'Write',
    input: {
      file_path: overrides.filePath ?? `${homedir()}/Orion/Projects/test-project/_meta.yaml`,
    },
    result: overrides.result ?? 'File written successfully',
    isError: overrides.isError ?? false,
  };
}

/**
 * Creates a mock toolComplete event for an Edit tool
 */
function createEditToolCompleteEvent(
  overrides: Partial<{
    id: string;
    toolId: string;
    filePath: string;
    result: string;
    isError: boolean;
  }> = {}
): ToolCompleteEvent {
  return {
    type: 'toolComplete',
    id: overrides.id ?? 'req_123',
    toolId: overrides.toolId ?? 'tool_456',
    toolName: 'Edit',
    input: {
      // Only _meta.yaml files are synced (see para-sync-handler.mjs)
      file_path: overrides.filePath ?? `${homedir()}/Orion/Areas/health/_meta.yaml`,
    },
    result: overrides.result ?? 'Edit applied successfully',
    isError: overrides.isError ?? false,
  };
}

/**
 * Creates a mock toolComplete event for a Read tool (non-write)
 */
function createReadToolCompleteEvent(
  overrides: Partial<{
    id: string;
    toolId: string;
    filePath: string;
    result: string;
    isError: boolean;
  }> = {}
): ToolCompleteEvent {
  return {
    type: 'toolComplete',
    id: overrides.id ?? 'req_123',
    toolId: overrides.toolId ?? 'tool_456',
    toolName: 'Read',
    input: {
      file_path: overrides.filePath ?? `${homedir()}/Orion/Projects/test-project/_meta.yaml`,
    },
    result: overrides.result ?? 'File contents...',
    isError: overrides.isError ?? false,
  };
}

// =============================================================================
// Section 1: Basic paraSync Event Emission
// =============================================================================

describe('handleToolCompleteWithParaSync', () => {
  let mockEmit: ReturnType<typeof vi.fn>;
  let testOptions: HandlerOptions;

  beforeEach(() => {
    mockEmit = vi.fn();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-02-02T12:00:00Z'));
    // Reset the stat mock to its default value
    mockStat.mockReset();
    mockStat.mockResolvedValue({
      mtimeMs: 1706875200000,
    });
    // Create options with injected mock stat for all tests
    testOptions = { statFn: mockStat };
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // ===========================================================================
  // 1.1 Write Tool - PARA Path
  // ===========================================================================

  describe('Write tool to ~/Orion/', () => {
    it('should emit paraSync event on Write to ~/Orion/Projects/', async () => {
      // Arrange
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/Orion/Projects/test-project/_meta.yaml`,
      });
      const requestId = 'req_123';

      // Act
      await handleToolCompleteWithParaSync(event, requestId, mockEmit, testOptions);

      // Assert
      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'paraSync',
          id: requestId,
          entityType: 'project',
          filePath: `${homedir()}/Orion/Projects/test-project/_meta.yaml`,
        })
      );
    });

    it('should emit paraSync event on Write of an OKF index.md manifest', async () => {
      // Arrange — the modern OKF manifest is index.md (not _meta.yaml).
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/Orion/Projects/test-project/index.md`,
      });
      const requestId = 'req_123';

      // Act
      await handleToolCompleteWithParaSync(event, requestId, mockEmit, testOptions);

      // Assert
      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'paraSync',
          id: requestId,
          entityType: 'project',
          filePath: `${homedir()}/Orion/Projects/test-project/index.md`,
        })
      );
    });

    it('should emit paraSync event on Write to ~/Orion/Areas/', async () => {
      // Arrange - Only _meta.yaml files are synced
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/Orion/Areas/health/_meta.yaml`,
      });
      const requestId = 'req_456';

      // Act
      await handleToolCompleteWithParaSync(event, requestId, mockEmit, testOptions);

      // Assert
      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'paraSync',
          id: requestId,
          entityType: 'area',
          filePath: `${homedir()}/Orion/Areas/health/_meta.yaml`,
        })
      );
    });

    it('should emit paraSync event on Write to ~/Orion/Resources/', async () => {
      // Arrange - Only _meta.yaml files are synced
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/Orion/Resources/recipes/_meta.yaml`,
      });
      const requestId = 'req_789';

      // Act
      await handleToolCompleteWithParaSync(event, requestId, mockEmit, testOptions);

      // Assert
      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'paraSync',
          entityType: 'resource',
        })
      );
    });

    it('should emit paraSync event on Write to ~/Orion/Inbox/', async () => {
      // Arrange - Only _meta.yaml files are synced
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/Orion/Inbox/quick-note/_meta.yaml`,
      });
      const requestId = 'req_inbox';

      // Act
      await handleToolCompleteWithParaSync(event, requestId, mockEmit, testOptions);

      // Assert
      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'paraSync',
          entityType: 'inbox',
        })
      );
    });

    it('should emit paraSync event on Write to ~/Orion/Archive/', async () => {
      // Arrange
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/Orion/Archive/old-project/_meta.yaml`,
      });
      const requestId = 'req_archive';

      // Act
      await handleToolCompleteWithParaSync(event, requestId, mockEmit, testOptions);

      // Assert
      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'paraSync',
          entityType: 'archive',
        })
      );
    });
  });

  // ===========================================================================
  // 1.2 Edit Tool - PARA Path
  // ===========================================================================

  describe('Edit tool to ~/Orion/', () => {
    it('should emit paraSync event on Edit to ~/Orion/Projects/', async () => {
      // Arrange
      const event = createEditToolCompleteEvent({
        filePath: `${homedir()}/Orion/Projects/web-app/_meta.yaml`,
      });
      const requestId = 'req_edit_123';

      // Act
      await handleToolCompleteWithParaSync(event, requestId, mockEmit, testOptions);

      // Assert
      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'paraSync',
          id: requestId,
          entityType: 'project',
          filePath: `${homedir()}/Orion/Projects/web-app/_meta.yaml`,
        })
      );
    });

    it('should emit paraSync event on Edit to ~/Orion/Areas/', async () => {
      // Arrange - Only _meta.yaml files are synced
      const event = createEditToolCompleteEvent({
        filePath: `${homedir()}/Orion/Areas/fitness/_meta.yaml`,
      });
      const requestId = 'req_edit_456';

      // Act
      await handleToolCompleteWithParaSync(event, requestId, mockEmit, testOptions);

      // Assert
      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'paraSync',
          entityType: 'area',
        })
      );
    });
  });

  // ===========================================================================
  // 1.3 Non-PARA Writes - Should NOT emit
  // ===========================================================================

  describe('non-PARA writes', () => {
    it('should not emit paraSync for /tmp/test.yaml', async () => {
      // Arrange
      const event = createWriteToolCompleteEvent({
        filePath: '/tmp/test.yaml',
      });
      const requestId = 'req_tmp';

      // Act
      await handleToolCompleteWithParaSync(event, requestId, mockEmit, testOptions);

      // Assert - should NOT have called emit with paraSync
      const paraSyncCalls = mockEmit.mock.calls.filter(
        (call) => call[0]?.type === 'paraSync'
      );
      expect(paraSyncCalls).toHaveLength(0);
    });

    it('should not emit paraSync for ~/Documents/file.yaml', async () => {
      // Arrange
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/Documents/file.yaml`,
      });
      const requestId = 'req_docs';

      // Act
      await handleToolCompleteWithParaSync(event, requestId, mockEmit, testOptions);

      // Assert
      const paraSyncCalls = mockEmit.mock.calls.filter(
        (call) => call[0]?.type === 'paraSync'
      );
      expect(paraSyncCalls).toHaveLength(0);
    });

    it('should not emit paraSync for ~/Orion/.orion/config.yaml (system dir)', async () => {
      // Arrange
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/Orion/.orion/config.yaml`,
      });
      const requestId = 'req_system';

      // Act
      await handleToolCompleteWithParaSync(event, requestId, mockEmit, testOptions);

      // Assert
      const paraSyncCalls = mockEmit.mock.calls.filter(
        (call) => call[0]?.type === 'paraSync'
      );
      expect(paraSyncCalls).toHaveLength(0);
    });

    it('should not emit paraSync for non-YAML files in ~/Orion/', async () => {
      // Arrange
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/Orion/Projects/test/readme.md`,
      });
      const requestId = 'req_md';

      // Act
      await handleToolCompleteWithParaSync(event, requestId, mockEmit, testOptions);

      // Assert - only YAML files should trigger paraSync
      const paraSyncCalls = mockEmit.mock.calls.filter(
        (call) => call[0]?.type === 'paraSync'
      );
      expect(paraSyncCalls).toHaveLength(0);
    });

    it('should not emit paraSync for Write to project root without PARA subdir', async () => {
      // Arrange - /Users/test/projects/foo.yaml is NOT ~/Orion/Projects/
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/projects/foo.yaml`,
      });
      const requestId = 'req_wrong_path';

      // Act
      await handleToolCompleteWithParaSync(event, requestId, mockEmit, testOptions);

      // Assert
      const paraSyncCalls = mockEmit.mock.calls.filter(
        (call) => call[0]?.type === 'paraSync'
      );
      expect(paraSyncCalls).toHaveLength(0);
    });
  });

  // ===========================================================================
  // 1.4 Error Handling - Should NOT emit on errors
  // ===========================================================================

  describe('error handling', () => {
    it('should not emit paraSync if tool had isError: true', async () => {
      // Arrange
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/Orion/Projects/test/_meta.yaml`,
        isError: true,
      });
      const requestId = 'req_error';

      // Act
      await handleToolCompleteWithParaSync(event, requestId, mockEmit, testOptions);

      // Assert - error writes should not trigger sync
      const paraSyncCalls = mockEmit.mock.calls.filter(
        (call) => call[0]?.type === 'paraSync'
      );
      expect(paraSyncCalls).toHaveLength(0);
    });

    it('should not emit paraSync if Edit tool had isError: true', async () => {
      // Arrange - Use _meta.yaml path (only synced file type)
      const event = createEditToolCompleteEvent({
        filePath: `${homedir()}/Orion/Areas/health/_meta.yaml`,
        isError: true,
      });
      const requestId = 'req_edit_error';

      // Act
      await handleToolCompleteWithParaSync(event, requestId, mockEmit, testOptions);

      // Assert
      const paraSyncCalls = mockEmit.mock.calls.filter(
        (call) => call[0]?.type === 'paraSync'
      );
      expect(paraSyncCalls).toHaveLength(0);
    });
  });

  // ===========================================================================
  // 1.5 Non-Write Tools - Should NOT emit
  // ===========================================================================

  describe('non-write tools', () => {
    it('should not emit paraSync for Read tool', async () => {
      // Arrange
      const event = createReadToolCompleteEvent({
        filePath: `${homedir()}/Orion/Projects/test/_meta.yaml`,
      });
      const requestId = 'req_read';

      // Act
      await handleToolCompleteWithParaSync(event, requestId, mockEmit, testOptions);

      // Assert
      const paraSyncCalls = mockEmit.mock.calls.filter(
        (call) => call[0]?.type === 'paraSync'
      );
      expect(paraSyncCalls).toHaveLength(0);
    });

    it('should not emit paraSync for Bash tool even with PARA path', async () => {
      // Arrange
      const event: ToolCompleteEvent = {
        type: 'toolComplete',
        id: 'req_bash',
        toolId: 'tool_bash',
        toolName: 'Bash',
        input: {
          command: `touch ${homedir()}/Orion/Projects/test/file.yaml`,
        },
        result: '',
        isError: false,
      };
      const requestId = 'req_bash';

      // Act
      await handleToolCompleteWithParaSync(event, requestId, mockEmit, testOptions);

      // Assert
      const paraSyncCalls = mockEmit.mock.calls.filter(
        (call) => call[0]?.type === 'paraSync'
      );
      expect(paraSyncCalls).toHaveLength(0);
    });

    it('should not emit paraSync for Glob tool', async () => {
      // Arrange
      const event: ToolCompleteEvent = {
        type: 'toolComplete',
        id: 'req_glob',
        toolId: 'tool_glob',
        toolName: 'Glob',
        input: {
          pattern: `${homedir()}/Orion/**/*.yaml`,
        },
        result: 'Found 5 files',
        isError: false,
      };
      const requestId = 'req_glob';

      // Act
      await handleToolCompleteWithParaSync(event, requestId, mockEmit, testOptions);

      // Assert
      const paraSyncCalls = mockEmit.mock.calls.filter(
        (call) => call[0]?.type === 'paraSync'
      );
      expect(paraSyncCalls).toHaveLength(0);
    });
  });

  // ===========================================================================
  // 1.6 Entity Type Detection
  // ===========================================================================

  describe('entity type detection', () => {
    it('should include correct entityType: project for projects/', async () => {
      // Arrange
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/Orion/Projects/my-project/_meta.yaml`,
      });

      // Act
      await handleToolCompleteWithParaSync(event, 'req_1', mockEmit, testOptions);

      // Assert
      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          entityType: 'project',
        })
      );
    });

    it('should include correct entityType: area for areas/', async () => {
      // Arrange - Only _meta.yaml files are synced
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/Orion/Areas/health/_meta.yaml`,
      });

      // Act
      await handleToolCompleteWithParaSync(event, 'req_2', mockEmit, testOptions);

      // Assert
      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          entityType: 'area',
        })
      );
    });

    it('should include correct entityType: resource for resources/', async () => {
      // Arrange - Only _meta.yaml files are synced
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/Orion/Resources/books/_meta.yaml`,
      });

      // Act
      await handleToolCompleteWithParaSync(event, 'req_3', mockEmit, testOptions);

      // Assert
      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          entityType: 'resource',
        })
      );
    });

    it('should include correct entityType: inbox for inbox/', async () => {
      // Arrange - Only _meta.yaml files are synced
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/Orion/Inbox/quick-capture/_meta.yaml`,
      });

      // Act
      await handleToolCompleteWithParaSync(event, 'req_4', mockEmit, testOptions);

      // Assert
      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          entityType: 'inbox',
        })
      );
    });

    it('should include correct entityType: archive for archive/', async () => {
      // Arrange
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/Orion/Archive/2025/old-project/_meta.yaml`,
      });

      // Act
      await handleToolCompleteWithParaSync(event, 'req_5', mockEmit, testOptions);

      // Assert
      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          entityType: 'archive',
        })
      );
    });
  });

  // ===========================================================================
  // 1.7 File Mtime in Event
  // ===========================================================================

  describe('fileMtime in event', () => {
    it('should include fileMtime as a number timestamp', async () => {
      // Arrange
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/Orion/Projects/test/_meta.yaml`,
      });

      // Act
      await handleToolCompleteWithParaSync(event, 'req_mtime', mockEmit, testOptions);

      // Assert
      const paraSyncCall = mockEmit.mock.calls.find(
        (call) => call[0]?.type === 'paraSync'
      );
      expect(paraSyncCall).toBeDefined();
      expect(typeof paraSyncCall![0].fileMtime).toBe('number');
    });

    it('should use actual file mtime from stat (Issue #3)', async () => {
      // Arrange
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/Orion/Projects/test/_meta.yaml`,
      });

      // Act
      await handleToolCompleteWithParaSync(event, 'req_mtime_now', mockEmit, testOptions);

      // Assert
      const paraSyncCall = mockEmit.mock.calls.find(
        (call) => call[0]?.type === 'paraSync'
      );
      expect(paraSyncCall).toBeDefined();
      const fileMtime = paraSyncCall![0].fileMtime as number;
      // Should be the mocked stat mtimeMs value (1706875200000)
      expect(fileMtime).toBe(1706875200000);
    });

    it('should include fileMtime as Unix timestamp in milliseconds', async () => {
      // Arrange - Only _meta.yaml files are synced
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/Orion/Areas/health/_meta.yaml`,
      });

      // Act
      await handleToolCompleteWithParaSync(event, 'req_mtime_ms', mockEmit, testOptions);

      // Assert
      const paraSyncCall = mockEmit.mock.calls.find(
        (call) => call[0]?.type === 'paraSync'
      );
      expect(paraSyncCall).toBeDefined();
      const fileMtime = paraSyncCall![0].fileMtime as number;
      // Unix timestamp in ms should be > 1 trillion (year 2001+) - our mock is 1706875200000
      expect(fileMtime).toBeGreaterThan(1000000000000);
      expect(fileMtime).toBe(1706875200000);
    });
  });

  // ===========================================================================
  // 1.8 Edge Cases
  // ===========================================================================

  describe('edge cases', () => {
    it('should handle tilde (~) in file path', async () => {
      // Arrange
      const event = createWriteToolCompleteEvent({
        filePath: '~/Orion/Projects/test/_meta.yaml',
      });

      // Act
      await handleToolCompleteWithParaSync(event, 'req_tilde', mockEmit, testOptions);

      // Assert - should expand tilde and emit paraSync
      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'paraSync',
          entityType: 'project',
          // filePath should be expanded to absolute path
          filePath: `${homedir()}/Orion/Projects/test/_meta.yaml`,
        })
      );
    });

    it('should handle missing file_path in input gracefully', async () => {
      // Arrange
      const event: ToolCompleteEvent = {
        type: 'toolComplete',
        id: 'req_no_path',
        toolId: 'tool_no_path',
        toolName: 'Write',
        input: {},
        result: 'Success',
        isError: false,
      };

      // Act - should not throw
      await handleToolCompleteWithParaSync(event, 'req_no_path', mockEmit, testOptions);

      // Assert - no paraSync should be emitted
      const paraSyncCalls = mockEmit.mock.calls.filter(
        (call) => call[0]?.type === 'paraSync'
      );
      expect(paraSyncCalls).toHaveLength(0);
    });

    it('should handle undefined input gracefully', async () => {
      // Arrange
      const event: ToolCompleteEvent = {
        type: 'toolComplete',
        id: 'req_undef',
        toolId: 'tool_undef',
        toolName: 'Write',
        input: undefined as any,
        result: 'Success',
        isError: false,
      };

      // Act - should not throw
      await handleToolCompleteWithParaSync(event, 'req_undef', mockEmit, testOptions);

      // Assert
      const paraSyncCalls = mockEmit.mock.calls.filter(
        (call) => call[0]?.type === 'paraSync'
      );
      expect(paraSyncCalls).toHaveLength(0);
    });

    it('should NOT sync _meta.yml (only _meta.yaml is synced)', async () => {
      // Arrange - Implementation only syncs _meta.yaml, not _meta.yml
      // This is a design decision for consistency in PARA filesystem
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/Orion/Projects/test/_meta.yml`,
      });

      // Act
      await handleToolCompleteWithParaSync(event, 'req_yml', mockEmit, testOptions);

      // Assert - should NOT emit paraSync for .yml files
      const paraSyncCalls = mockEmit.mock.calls.filter(
        (call) => call[0]?.type === 'paraSync'
      );
      expect(paraSyncCalls).toHaveLength(0);
    });

    it('should handle deeply nested PARA paths', async () => {
      // Arrange - Only _meta.yaml files are synced
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/Orion/Projects/client/acme/web-app/v2/_meta.yaml`,
      });

      // Act
      await handleToolCompleteWithParaSync(event, 'req_deep', mockEmit, testOptions);

      // Assert
      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'paraSync',
          entityType: 'project',
          filePath: `${homedir()}/Orion/Projects/client/acme/web-app/v2/_meta.yaml`,
        })
      );
    });
  });

  // ===========================================================================
  // 1.9 Integration with Existing toolComplete
  // ===========================================================================

  describe('integration behavior', () => {
    it('should still work if emitFn is called multiple times for other events', async () => {
      // Arrange
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/Orion/Projects/test/_meta.yaml`,
      });

      // Act
      await handleToolCompleteWithParaSync(event, 'req_multi', mockEmit, testOptions);

      // Assert - should have exactly one paraSync event
      const paraSyncCalls = mockEmit.mock.calls.filter(
        (call) => call[0]?.type === 'paraSync'
      );
      expect(paraSyncCalls).toHaveLength(1);
    });

    it('should pass the original event id as paraSync id', async () => {
      // Arrange - Only _meta.yaml files are synced
      const event = createWriteToolCompleteEvent({
        id: 'specific_req_id',
        filePath: `${homedir()}/Orion/Areas/work/_meta.yaml`,
      });
      const requestId = 'specific_req_id';

      // Act
      await handleToolCompleteWithParaSync(event, requestId, mockEmit, testOptions);

      // Assert
      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'paraSync',
          id: 'specific_req_id',
        })
      );
    });

    it('should be async and return void/undefined', async () => {
      // Arrange
      const event = createWriteToolCompleteEvent({
        filePath: `${homedir()}/Orion/Projects/test/_meta.yaml`,
      });

      // Act
      const result = await handleToolCompleteWithParaSync(event, 'req_async', mockEmit, testOptions);

      // Assert
      expect(result).toBeUndefined();
    });
  });
});
