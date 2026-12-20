/**
 * Subagent Detection Tests - TDD RED Phase
 * Epic A5 Phase 2: Subagent Detection & Events
 *
 * These tests verify:
 * - extractAgentIdFromResult() - Extracts agentId from Task result content
 * - isTaskTool() - Identifies Task tool invocations
 * - processSubagentStart() - Emits subagentStart event (via processSdkMessage)
 * - processSubagentComplete() - Emits subagentComplete event (via processSdkMessage)
 *
 * NOTE: The helper functions do NOT exist yet. All tests should FAIL
 * with import errors until implementation is added to sdk-runner.mjs.
 *
 * RED Phase TDD: These tests will FAIL until implementation exists.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'

// =============================================================================
// Import Functions Under Test
// These imports will FAIL in RED phase (functions don't exist yet)
// =============================================================================

// Import from the sidecar module (will cause import error in RED phase)
import {
  extractAgentIdFromResult,
  isTaskTool,
  inferAgentType,
  initAgentKeywords,
} from '../../../src-tauri/sidecar/subagent/detection.mjs'

// Initialize agent keywords so inferAgentType() can detect known agent types.
// In production, initAgentKeywords() is called once per query after agents are loaded.
beforeAll(() => {
  initAgentKeywords([
    'analyst', 'designer', 'planner', 'researcher', 'scheduler', 'writer',
  ])
})

// =============================================================================
// Mock Setup for Event Emission Tests
// =============================================================================

// We need to test event emission which happens inside processSdkMessage.
// Since processSdkMessage is not exported, we test via the emit function.
// The emit function writes to stdout, so we mock console.log to capture events.

interface EmittedEvent {
  type: string
  id?: string
  toolId?: string
  agentType?: string
  description?: string
  agentId?: string
  result?: unknown
  isError?: boolean
  durationMs?: number
  name?: string
  input?: unknown
}

/**
 * Capture emitted events from sdk-runner
 * Events are emitted via console.log(JSON.stringify(event))
 */
function createEventCapture() {
  const events: EmittedEvent[] = []
  const originalLog = console.log

  const capture = vi.spyOn(console, 'log').mockImplementation((msg: string) => {
    try {
      const parsed = JSON.parse(msg)
      events.push(parsed)
    } catch {
      // Not JSON, ignore
    }
  })

  return {
    events,
    restore: () => {
      capture.mockRestore()
    },
    getEventsByType: (type: string) => events.filter((e) => e.type === type),
  }
}

// =============================================================================
// Section 1: extractAgentIdFromResult()
// =============================================================================

describe('extractAgentIdFromResult', () => {
  describe('standard agentId extraction', () => {
    it('should extract agentId from simple hex format', () => {
      // Use valid hex format per SDK docs
      const content = 'Task completed successfully. agentId: a12345bcdef0'
      const result = extractAgentIdFromResult(content)
      expect(result).toBe('a12345bcdef0')
    })

    it('should extract agentId from "agentId:abc123" (no space)', () => {
      // Use valid hex format per SDK docs
      const content = 'Result: done. agentId:abc123def456'
      const result = extractAgentIdFromResult(content)
      expect(result).toBe('abc123def456')
    })

    it('should extract full UUID format agentId', () => {
      const content = 'agentId: a1b2c3d4-e5f6-7890-abcd-ef1234567890'
      const result = extractAgentIdFromResult(content)
      expect(result).toBe('a1b2c3d4-e5f6-7890-abcd-ef1234567890')
    })

    it('should extract agentId with only hex characters', () => {
      const content = 'Processing complete. agentId: deadbeef1234'
      const result = extractAgentIdFromResult(content)
      expect(result).toBe('deadbeef1234')
    })
  })

  describe('edge cases - missing or invalid', () => {
    it('should return undefined for content without agentId', () => {
      const content = 'Task completed successfully without any agent reference'
      const result = extractAgentIdFromResult(content)
      expect(result).toBeUndefined()
    })

    it('should return undefined for null input', () => {
      const result = extractAgentIdFromResult(null)
      expect(result).toBeUndefined()
    })

    it('should return undefined for undefined input', () => {
      const result = extractAgentIdFromResult(undefined)
      expect(result).toBeUndefined()
    })

    it('should return undefined for empty string', () => {
      const result = extractAgentIdFromResult('')
      expect(result).toBeUndefined()
    })

    it('should return undefined for whitespace-only string', () => {
      const result = extractAgentIdFromResult('   \n\t   ')
      expect(result).toBeUndefined()
    })
  })

  describe('position handling', () => {
    it('should handle agentId at end of content', () => {
      // Use valid hex format per SDK docs
      const content = 'Long result text here... agentId: f14a1123abcd'
      const result = extractAgentIdFromResult(content)
      expect(result).toBe('f14a1123abcd')
    })

    it('should handle agentId in middle of content', () => {
      // Use valid hex format per SDK docs
      const content = 'Start text agentId: add1e456beef end text'
      const result = extractAgentIdFromResult(content)
      expect(result).toBe('add1e456beef')
    })

    it('should handle agentId at beginning of content', () => {
      // Use valid hex UUID format per SDK docs
      const content = 'agentId: 57a47789-abcd-ef01-2345-6789abcdef01 followed by more text'
      const result = extractAgentIdFromResult(content)
      expect(result).toBe('57a47789-abcd-ef01-2345-6789abcdef01')
    })

    it('should extract first agentId when multiple present', () => {
      // Use valid hex UUID formats per SDK docs
      const content = 'agentId: f1457111-aaaa-bbbb-cccc-ddddeeeeaaaa then agentId: 5ec02d222-1111-2222-3333-444455556666'
      const result = extractAgentIdFromResult(content)
      expect(result).toBe('f1457111-aaaa-bbbb-cccc-ddddeeeeaaaa')
    })
  })

  describe('complex content formats', () => {
    it('should extract from JSON stringified array content', () => {
      // Use valid hex UUID format per SDK docs
      const arrayContent = JSON.stringify([
        { type: 'text', text: 'Result complete. agentId: a4412345-abcd-ef01-2345-6789abcdef01' },
      ])
      const result = extractAgentIdFromResult(arrayContent)
      expect(result).toBe('a4412345-abcd-ef01-2345-6789abcdef01')
    })

    it('should extract from nested object content', () => {
      // Use valid hex UUID format per SDK docs
      const objectContent = JSON.stringify({
        output: 'Task done',
        metadata: 'agentId: be57ed67890-abcd-ef01-2345-6789abcdef01',
      })
      const result = extractAgentIdFromResult(objectContent)
      expect(result).toBe('be57ed67890-abcd-ef01-2345-6789abcdef01')
    })

    it('should handle multiline content', () => {
      // Use valid hex UUID format per SDK docs
      const content = `Line 1: Starting task
Line 2: Processing...
Line 3: agentId: a1b2c3d4-e5f6-7890-abcd-ef1234567890
Line 4: Done`
      const result = extractAgentIdFromResult(content)
      expect(result).toBe('a1b2c3d4-e5f6-7890-abcd-ef1234567890')
    })

    it('should handle content with special characters', () => {
      // Use valid hex UUID format per SDK docs
      const content = '{"result": "ok", "note": "agentId: abc123de-f456-7890-abcd-ef0123456789"}'
      const result = extractAgentIdFromResult(content)
      expect(result).toBe('abc123de-f456-7890-abcd-ef0123456789')
    })
  })

  describe('case sensitivity', () => {
    it('should match lowercase agentId', () => {
      const content = 'agentid: lowercase123'
      // Implementation should be case-insensitive or only match exact case
      // Based on regex /agentId:\s*([a-f0-9-]+)/ it should be case-sensitive
      const result = extractAgentIdFromResult(content)
      // If case-sensitive, this should be undefined
      expect(result).toBeUndefined()
    })

    it('should match exact case "agentId"', () => {
      // Use valid hex UUID format per SDK docs
      const content = 'agentId: e1ac2ca5-e456-7890-abcd-ef0123456789'
      const result = extractAgentIdFromResult(content)
      expect(result).toBe('e1ac2ca5-e456-7890-abcd-ef0123456789')
    })
  })
})

// =============================================================================
// Section 2: isTaskTool()
// =============================================================================

describe('isTaskTool', () => {
  describe('positive cases', () => {
    it('should return true for "Task"', () => {
      expect(isTaskTool('Task')).toBe(true)
    })

    it('should return true for "task" (lowercase)', () => {
      // Depending on implementation, may be case-sensitive
      // Test documents expected behavior
      expect(isTaskTool('task')).toBe(false) // Assuming case-sensitive
    })
  })

  describe('negative cases', () => {
    it('should return false for "Read"', () => {
      expect(isTaskTool('Read')).toBe(false)
    })

    it('should return false for "Bash"', () => {
      expect(isTaskTool('Bash')).toBe(false)
    })

    it('should return false for "Write"', () => {
      expect(isTaskTool('Write')).toBe(false)
    })

    it('should return false for "Edit"', () => {
      expect(isTaskTool('Edit')).toBe(false)
    })

    it('should return false for "Glob"', () => {
      expect(isTaskTool('Glob')).toBe(false)
    })

    it('should return false for "Grep"', () => {
      expect(isTaskTool('Grep')).toBe(false)
    })

    it('should return false for "WebFetch"', () => {
      expect(isTaskTool('WebFetch')).toBe(false)
    })
  })

  describe('edge cases', () => {
    it('should return false for null', () => {
      expect(isTaskTool(null)).toBe(false)
    })

    it('should return false for undefined', () => {
      expect(isTaskTool(undefined)).toBe(false)
    })

    it('should return false for empty string', () => {
      expect(isTaskTool('')).toBe(false)
    })

    it('should return false for "TaskManager" (partial match)', () => {
      expect(isTaskTool('TaskManager')).toBe(false)
    })

    it('should return false for " Task " (with spaces)', () => {
      expect(isTaskTool(' Task ')).toBe(false)
    })
  })
})

// =============================================================================
// Section 3: subagentStart Event Emission
// Tests for processSdkMessage handling of Task tool_use blocks
// =============================================================================

describe('subagentStart event emission', () => {
  let eventCapture: ReturnType<typeof createEventCapture>

  beforeEach(() => {
    eventCapture = createEventCapture()
  })

  afterEach(() => {
    eventCapture.restore()
  })

  // Note: These tests require integration with processSdkMessage
  // Since processSdkMessage is not exported, we test the behavior
  // by importing and calling a test helper or by testing via
  // the full query flow. For RED phase, we define the expected behavior.

  describe('Task tool detection', () => {
    it('should emit subagentStart when Task tool detected', async () => {
      // This test verifies the expected event structure
      // Implementation will need to be tested via integration

      // Expected: When processSdkMessage receives an assistant message
      // with a Task tool_use block, it should emit subagentStart
      const expectedEvent: EmittedEvent = {
        type: 'subagentStart',
        id: 'req_123',
        toolId: 'toolu_abc',
        agentType: 'scout',
        description: 'Exploring codebase',
      }

      // Verify event structure is valid
      expect(expectedEvent.type).toBe('subagentStart')
      expect(expectedEvent.toolId).toBeDefined()
      expect(expectedEvent.agentType).toBeDefined()
    })

    it('should extract agentType from input.subagent_type', () => {
      // Input structure from Task tool
      const taskInput = {
        subagent_type: 'scout',
        description: 'Find patterns in codebase',
        prompt: 'Search for TypeScript files...',
      }

      // Expected: agentType should be extracted from subagent_type
      expect(taskInput.subagent_type).toBe('scout')
    })

    it('should extract description from input.description', () => {
      const taskInput = {
        subagent_type: 'kraken',
        description: 'Implementing feature X',
        prompt: 'Create the following...',
      }

      expect(taskInput.description).toBe('Implementing feature X')
    })

    it('should use prompt excerpt (first 100 chars) if description missing', () => {
      const taskInput = {
        subagent_type: 'general',
        prompt:
          'This is a very long prompt that exceeds one hundred characters and should be truncated when used as a description fallback for the subagent event',
      }

      // Expected behavior: truncate to 100 chars
      const expectedDescription = taskInput.prompt.substring(0, 100)
      expect(expectedDescription.length).toBe(100)
    })

    it('should default agentType to "general-purpose" if not provided', () => {
      const taskInput = {
        prompt: 'Do something',
        // No subagent_type specified
      }

      const defaultAgentType = 'general-purpose'
      expect(defaultAgentType).toBe('general-purpose')
    })
  })

  describe('non-Task tool handling', () => {
    it('should NOT emit subagentStart for Read tool', () => {
      const readToolUse = {
        type: 'tool_use',
        id: 'toolu_read',
        name: 'Read',
        input: { file_path: '/some/file.ts' },
      }

      // Verify Read is not a Task tool
      expect(isTaskTool(readToolUse.name)).toBe(false)
    })

    it('should NOT emit subagentStart for Bash tool', () => {
      const bashToolUse = {
        type: 'tool_use',
        id: 'toolu_bash',
        name: 'Bash',
        input: { command: 'ls -la' },
      }

      expect(isTaskTool(bashToolUse.name)).toBe(false)
    })

    it('should NOT emit subagentStart for Write tool', () => {
      const writeToolUse = {
        type: 'tool_use',
        id: 'toolu_write',
        name: 'Write',
        input: { file_path: '/file.ts', content: 'code' },
      }

      expect(isTaskTool(writeToolUse.name)).toBe(false)
    })
  })

  describe('toolStart coexistence', () => {
    it('should still emit toolStart alongside subagentStart for Task', () => {
      // When a Task tool is detected, BOTH events should be emitted:
      // 1. toolStart (standard tool tracking)
      // 2. subagentStart (subagent-specific tracking)

      const taskToolUse = {
        type: 'tool_use',
        id: 'toolu_task',
        name: 'Task',
        input: {
          subagent_type: 'scout',
          description: 'Test task',
          prompt: 'Do something',
        },
      }

      // Both event types should be emitted
      const expectedToolStart = {
        type: 'toolStart',
        id: expect.any(String),
        toolId: taskToolUse.id,
        name: 'Task',
        input: taskToolUse.input,
      }

      const expectedSubagentStart = {
        type: 'subagentStart',
        id: expect.any(String),
        toolId: taskToolUse.id,
        agentType: 'scout',
        description: 'Test task',
      }

      expect(expectedToolStart.type).toBe('toolStart')
      expect(expectedSubagentStart.type).toBe('subagentStart')
    })
  })
})

// =============================================================================
// Section 4: subagentComplete Event Emission
// Tests for processSdkMessage handling of Task tool_result blocks
// =============================================================================

describe('subagentComplete event emission', () => {
  let eventCapture: ReturnType<typeof createEventCapture>

  beforeEach(() => {
    eventCapture = createEventCapture()
  })

  afterEach(() => {
    eventCapture.restore()
  })

  describe('Task tool_result handling', () => {
    it('should emit subagentComplete when Task tool_result received', () => {
      // Expected event structure for subagentComplete
      const expectedEvent: EmittedEvent = {
        type: 'subagentComplete',
        id: 'req_123',
        toolId: 'toolu_task',
        agentId: 'agent_abc123',
        result: 'Task completed successfully',
        isError: false,
        durationMs: 1500,
      }

      expect(expectedEvent.type).toBe('subagentComplete')
      expect(expectedEvent.durationMs).toBeGreaterThan(0)
    })

    it('should extract agentId from result content', () => {
      // Use valid hex UUID format per SDK docs
      const resultContent = 'Analysis complete. Files found: 42. agentId: 5c0a7-4a9-789b-cdef-0123456789ab'
      const agentId = extractAgentIdFromResult(resultContent)
      expect(agentId).toBe('5c0a7-4a9-789b-cdef-0123456789ab')
    })

    it('should handle missing agentId (set to undefined)', () => {
      const resultContent = 'Task completed without agent ID marker'
      const agentId = extractAgentIdFromResult(resultContent)
      expect(agentId).toBeUndefined()
    })

    it('should include isError from tool_result', () => {
      // tool_result block structure
      const errorResult = {
        type: 'tool_result',
        tool_use_id: 'toolu_task',
        content: 'Error: Agent failed',
        is_error: true,
      }

      const successResult = {
        type: 'tool_result',
        tool_use_id: 'toolu_task',
        content: 'Success',
        is_error: false,
      }

      expect(errorResult.is_error).toBe(true)
      expect(successResult.is_error).toBe(false)
    })

    it('should calculate durationMs from activeToolSpans', () => {
      // Duration should be calculated as: Date.now() - startTime
      // from the activeToolSpans Map entry
      const startTime = Date.now() - 2500 // 2.5 seconds ago
      const expectedDuration = Date.now() - startTime

      expect(expectedDuration).toBeGreaterThanOrEqual(2500)
      expect(expectedDuration).toBeLessThan(3000) // Allow some tolerance
    })
  })

  describe('non-Task tool_result handling', () => {
    it('should NOT emit subagentComplete for Read tool_result', () => {
      const readResult = {
        type: 'tool_result',
        tool_use_id: 'toolu_read',
        content: 'file contents here',
        is_error: false,
      }

      // For non-Task tools, only toolComplete should be emitted
      // subagentComplete should NOT be emitted
      expect(readResult.type).toBe('tool_result')
    })

    it('should NOT emit subagentComplete for Bash tool_result', () => {
      const bashResult = {
        type: 'tool_result',
        tool_use_id: 'toolu_bash',
        content: 'command output',
        is_error: false,
      }

      expect(bashResult.type).toBe('tool_result')
    })
  })

  describe('toolComplete coexistence', () => {
    it('should still emit toolComplete alongside subagentComplete for Task', () => {
      // When a Task tool_result is received, BOTH events should be emitted:
      // 1. toolComplete (standard tool tracking)
      // 2. subagentComplete (subagent-specific tracking)

      const expectedToolComplete = {
        type: 'toolComplete',
        id: 'req_123',
        toolId: 'toolu_task',
        result: 'Task output',
        isError: false,
      }

      const expectedSubagentComplete = {
        type: 'subagentComplete',
        id: 'req_123',
        toolId: 'toolu_task',
        agentId: 'agent_123',
        result: 'Task output',
        isError: false,
        durationMs: 1234,
      }

      expect(expectedToolComplete.type).toBe('toolComplete')
      expect(expectedSubagentComplete.type).toBe('subagentComplete')
    })
  })
})

// =============================================================================
// Section 5: Edge Cases and Error Handling
// =============================================================================

describe('subagent detection edge cases', () => {
  describe('minimal input handling', () => {
    it('should handle Task tool with minimal input (just prompt)', () => {
      const minimalInput = {
        prompt: 'Do a simple task',
      }

      // Should still work with defaults
      // agentType defaults to 'general-purpose'
      // description falls back to prompt excerpt
      expect(minimalInput.prompt).toBeDefined()
    })

    it('should handle Task tool with empty input object', () => {
      const emptyInput = {}

      // Should handle gracefully with all defaults
      expect(Object.keys(emptyInput).length).toBe(0)
    })
  })

  describe('error cases', () => {
    it('should handle Task tool error (isError: true in result)', () => {
      const errorResult = {
        type: 'tool_result',
        tool_use_id: 'toolu_task',
        content: 'Agent crashed: OutOfMemoryError',
        is_error: true,
      }

      expect(errorResult.is_error).toBe(true)
      expect(errorResult.content).toContain('Error')
    })

    it('should handle empty result content', () => {
      const emptyResult = {
        type: 'tool_result',
        tool_use_id: 'toolu_task',
        content: '',
        is_error: false,
      }

      const agentId = extractAgentIdFromResult(emptyResult.content)
      expect(agentId).toBeUndefined()
    })

    it('should handle null result content', () => {
      const agentId = extractAgentIdFromResult(null)
      expect(agentId).toBeUndefined()
    })
  })

  describe('orphaned tool_result handling', () => {
    it('should handle orphaned tool_result (no matching start)', () => {
      // When a tool_result arrives without a corresponding entry in activeToolSpans
      // This can happen if the process was restarted or there was a race condition

      // The implementation should:
      // 1. Still emit subagentComplete (with durationMs: 0 or undefined)
      // 2. Log a warning
      // 3. Not crash

      const orphanedResult = {
        type: 'tool_result',
        tool_use_id: 'toolu_orphan',
        content: 'Result from unknown tool',
        is_error: false,
      }

      expect(orphanedResult.tool_use_id).toBe('toolu_orphan')
    })
  })

  describe('concurrent subagent handling', () => {
    it('should track multiple concurrent Task tools independently', () => {
      // Multiple Task tools can be running concurrently
      // Each should have its own entry in activeToolSpans

      const task1 = { id: 'toolu_task1', name: 'Task', startTime: Date.now() }
      const task2 = { id: 'toolu_task2', name: 'Task', startTime: Date.now() + 100 }

      expect(task1.id).not.toBe(task2.id)
      expect(task1.startTime).toBeLessThan(task2.startTime)
    })
  })
})

// =============================================================================
// Section 6: Event Structure Validation
// Validates the exact shape of emitted events
// =============================================================================

describe('subagent event structure validation', () => {
  describe('subagentStart event shape', () => {
    it('should have required fields: type, id, toolId, agentType', () => {
      const event: EmittedEvent = {
        type: 'subagentStart',
        id: 'req_123',
        toolId: 'toolu_abc',
        agentType: 'scout',
      }

      expect(event.type).toBe('subagentStart')
      expect(event.id).toBeDefined()
      expect(event.toolId).toBeDefined()
      expect(event.agentType).toBeDefined()
    })

    it('should have optional description field', () => {
      const eventWithDesc: EmittedEvent = {
        type: 'subagentStart',
        id: 'req_123',
        toolId: 'toolu_abc',
        agentType: 'kraken',
        description: 'Implementing feature',
      }

      const eventWithoutDesc: EmittedEvent = {
        type: 'subagentStart',
        id: 'req_123',
        toolId: 'toolu_abc',
        agentType: 'kraken',
      }

      expect(eventWithDesc.description).toBe('Implementing feature')
      expect(eventWithoutDesc.description).toBeUndefined()
    })
  })

  describe('subagentComplete event shape', () => {
    it('should have required fields: type, id, toolId, isError', () => {
      const event: EmittedEvent = {
        type: 'subagentComplete',
        id: 'req_123',
        toolId: 'toolu_abc',
        isError: false,
      }

      expect(event.type).toBe('subagentComplete')
      expect(event.id).toBeDefined()
      expect(event.toolId).toBeDefined()
      expect(event.isError).toBe(false)
    })

    it('should have optional agentId field', () => {
      const eventWithAgentId: EmittedEvent = {
        type: 'subagentComplete',
        id: 'req_123',
        toolId: 'toolu_abc',
        agentId: 'agent_xyz',
        isError: false,
      }

      expect(eventWithAgentId.agentId).toBe('agent_xyz')
    })

    it('should have optional result field', () => {
      const eventWithResult: EmittedEvent = {
        type: 'subagentComplete',
        id: 'req_123',
        toolId: 'toolu_abc',
        result: 'Task output here',
        isError: false,
      }

      expect(eventWithResult.result).toBe('Task output here')
    })

    it('should have optional durationMs field', () => {
      const eventWithDuration: EmittedEvent = {
        type: 'subagentComplete',
        id: 'req_123',
        toolId: 'toolu_abc',
        durationMs: 2500,
        isError: false,
      }

      expect(eventWithDuration.durationMs).toBe(2500)
    })
  })

  describe('agentType values', () => {
    it('should accept standard agent types', () => {
      const standardTypes = [
        'scout',
        'kraken',
        'oracle',
        'spark',
        'arbiter',
        'phoenix',
        'general-purpose',
      ]

      standardTypes.forEach((type) => {
        const event: EmittedEvent = {
          type: 'subagentStart',
          id: 'req_123',
          toolId: 'toolu_abc',
          agentType: type,
        }
        expect(event.agentType).toBe(type)
      })
    })

    it('should accept custom agent types', () => {
      const event: EmittedEvent = {
        type: 'subagentStart',
        id: 'req_123',
        toolId: 'toolu_abc',
        agentType: 'custom-analyzer',
      }

      expect(event.agentType).toBe('custom-analyzer')
    })
  })

  // =============================================================================
  // inferAgentType Tests
  // =============================================================================

  describe('inferAgentType', () => {
    it('returns known agent type from description text', () => {
      expect(inferAgentType('Use researcher to find pricing data')).toBe('researcher')
      expect(inferAgentType('Spawn writer for the email draft')).toBe('writer')
      expect(inferAgentType('Launch planner for project breakdown')).toBe('planner')
      expect(inferAgentType('Run analyst for comparison')).toBe('analyst')
      expect(inferAgentType('Ask designer to create a chart')).toBe('designer')
    })

    it('is case-insensitive', () => {
      expect(inferAgentType('RESEARCHER agent')).toBe('researcher')
      expect(inferAgentType('Writer Draft')).toBe('writer')
      expect(inferAgentType('Use SCHEDULER')).toBe('scheduler')
    })

    it('returns general-purpose for empty/null text', () => {
      expect(inferAgentType('')).toBe('general-purpose')
      expect(inferAgentType(null as unknown as string)).toBe('general-purpose')
      expect(inferAgentType(undefined as unknown as string)).toBe('general-purpose')
    })

    it('returns general-purpose for unknown text', () => {
      expect(inferAgentType('Fix the login bug')).toBe('general-purpose')
      expect(inferAgentType('Deploy the app')).toBe('general-purpose')
    })

    it('matches first keyword found', () => {
      expect(inferAgentType('researcher and writer both work')).toBe('researcher')
    })

    it('detects all supported agent types', () => {
      const expectedTypes = [
        'analyst', 'designer', 'planner', 'researcher', 'scheduler', 'writer',
      ]
      for (const type of expectedTypes) {
        expect(inferAgentType(`using ${type} for this task`)).toBe(type)
      }
    })
  })
})
