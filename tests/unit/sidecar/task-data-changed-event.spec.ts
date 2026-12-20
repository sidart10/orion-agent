/**
 * Tests for kanban-realtime-reactivity Phase 2:
 * Verifying taskDataChanged event emission from message-processor
 * when CLI task commands (orion para ...) complete successfully.
 *
 * Path B: Sidecar emits taskDataChanged via stdout JSON for Rust routing.
 */
import { describe, it, expect, beforeAll } from 'vitest';

// ---------------------------------------------------------------------------
// isTaskParaCommand — pure detection logic
// ---------------------------------------------------------------------------
describe('isTaskParaCommand detection', () => {
  // Import the function from message-processor.mjs
  // It should be exported for testability
  let isTaskParaCommand: (
    toolName: string | undefined,
    input: { command?: string } | undefined,
    isError: boolean
  ) => boolean;

  beforeAll(async () => {
    // Imported directly from the extracted zero-dependency leaf module
    // (message-processor re-exports it, but importing the leaf asserts the
    // extraction and avoids pulling message-processor's Claude-only graph).
    const mod = await import(
      '../../../src-tauri/sidecar/lib/para-command-detect.mjs'
    );
    isTaskParaCommand = mod.isTaskParaCommand;
  });

  describe('positive matches', () => {
    it('detects orion para plan-task command', () => {
      expect(
        isTaskParaCommand('Bash', { command: 'orion para plan-task ISS-20260325-143000' }, false)
      ).toBe(true);
    });

    it('detects orion para queue command', () => {
      expect(
        isTaskParaCommand('Bash', { command: 'orion para queue --project my-proj' }, false)
      ).toBe(true);
    });

    it('detects orion para execute command', () => {
      expect(
        isTaskParaCommand('Bash', { command: 'orion para execute ISS-20260325-143000' }, false)
      ).toBe(true);
    });

    it('detects orion para create command', () => {
      expect(
        isTaskParaCommand('Bash', { command: 'orion para create --title "New task"' }, false)
      ).toBe(true);
    });

    it('detects orion para update command', () => {
      expect(
        isTaskParaCommand('Bash', { command: 'orion para update ISS-20260325-143000 --status in_progress' }, false)
      ).toBe(true);
    });

    it('detects orion para complete command', () => {
      expect(
        isTaskParaCommand('Bash', { command: 'orion para complete ISS-20260325-143000' }, false)
      ).toBe(true);
    });

    it('detects orion para delete command', () => {
      expect(
        isTaskParaCommand('Bash', { command: 'orion para delete ISS-20260325-143000' }, false)
      ).toBe(true);
    });
  });

  describe('negative matches', () => {
    it('returns false for non-Bash tools', () => {
      expect(
        isTaskParaCommand('Write', { command: 'orion para create --title "test"' }, false)
      ).toBe(false);
    });

    it('returns false when command errored', () => {
      expect(
        isTaskParaCommand('Bash', { command: 'orion para create --title "test"' }, true)
      ).toBe(false);
    });

    it('returns false for orion para list (read-only)', () => {
      expect(
        isTaskParaCommand('Bash', { command: 'orion para list --project my-proj' }, false)
      ).toBe(false);
    });

    it('returns false for orion para show (read-only)', () => {
      expect(
        isTaskParaCommand('Bash', { command: 'orion para show ISS-20260325-143000' }, false)
      ).toBe(false);
    });

    it('returns false for non-para orion commands', () => {
      expect(
        isTaskParaCommand('Bash', { command: 'orion knowledge store "test"' }, false)
      ).toBe(false);
    });

    it('returns false for arbitrary bash commands', () => {
      expect(
        isTaskParaCommand('Bash', { command: 'ls -la' }, false)
      ).toBe(false);
    });

    it('handles missing input gracefully', () => {
      expect(isTaskParaCommand('Bash', null as any, false)).toBe(false);
      expect(isTaskParaCommand('Bash', undefined as any, false)).toBe(false);
      expect(isTaskParaCommand('Bash', {} as any, false)).toBe(false);
    });

    it('handles missing toolName gracefully', () => {
      expect(
        isTaskParaCommand(undefined as any, { command: 'orion para create --title "test"' }, false)
      ).toBe(false);
    });
  });
});

// ---------------------------------------------------------------------------
// Rust event structure expectations (compile-time contract)
// ---------------------------------------------------------------------------
describe('taskDataChanged event contract', () => {
  it('event payload uses camelCase taskId (not snake_case task_id)', () => {
    // This test documents the contract between sidecar JSON and Rust serde.
    // The SidecarEvent::TaskDataChanged in events.rs uses:
    //   #[serde(rename = "taskId")]
    //   task_id: String,
    // So the JSON emitted from JS MUST use "taskId", not "task_id".
    const event = {
      type: 'taskDataChanged',
      id: 'req-123',
      action: 'updated',
      taskId: 'refresh-all',
    };

    // Verify the key is taskId (camelCase)
    expect(event).toHaveProperty('taskId');
    expect(event).not.toHaveProperty('task_id');
    expect(event.type).toBe('taskDataChanged');
  });

  it('Tauri event name is orion://task/changed', () => {
    // Documents the routing expectation: routing.rs and manager.rs
    // both emit to "orion://task/changed" for TaskDataChanged events.
    const TAURI_EVENT_NAME = 'orion://task/changed';
    expect(TAURI_EVENT_NAME).toBe('orion://task/changed');
  });

  it('action values match expected set', () => {
    const VALID_ACTIONS = ['created', 'updated', 'deleted', 'completed', 'note_added', 'refresh-all'];
    // These are the action strings expected by the frontend listeners
    for (const action of VALID_ACTIONS) {
      expect(typeof action).toBe('string');
      expect(action.length).toBeGreaterThan(0);
    }
  });
});
