/**
 * Device IPC Wrapper Tests
 * Epic A1 Story A1.2 - Device ID Generation & Storage
 *
 * TDD Phase: RED - Tests for TypeScript wrappers around Tauri device commands
 *
 * These tests verify the IPC wrappers for:
 * 1. getDeviceId() - Retrieves or generates device UUID
 * 2. resetDeviceId() - Generates new device UUID
 *
 * The implementation file src/lib/ipc/device.ts does NOT exist yet.
 * These tests will FAIL until the implementation is created.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Mock Setup
// =============================================================================

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

import { invoke } from '@tauri-apps/api/core';

// Import will fail until implementation exists
import { getDeviceId, resetDeviceId } from '@/lib/ipc/device';

// =============================================================================
// Test Constants
// =============================================================================

const VALID_UUID_V4 = '550e8400-e29b-41d4-a716-446655440000';
const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// =============================================================================
// getDeviceId() Tests
// =============================================================================

describe('Device IPC Wrappers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('getDeviceId()', () => {
    // W1: Calls correct Tauri command
    it('calls invoke with get_device_id command', async () => {
      vi.mocked(invoke).mockResolvedValue(VALID_UUID_V4);

      await getDeviceId();

      expect(invoke).toHaveBeenCalledWith('get_device_id');
    });

    // W2: Returns device ID as string
    it('returns device ID as string', async () => {
      vi.mocked(invoke).mockResolvedValue(VALID_UUID_V4);

      const result = await getDeviceId();

      expect(typeof result).toBe('string');
      expect(result).toBe(VALID_UUID_V4);
    });

    // W3: Propagates Tauri invoke errors
    it('propagates invoke errors', async () => {
      vi.mocked(invoke).mockRejectedValue(new Error('IPC failed'));

      await expect(getDeviceId()).rejects.toThrow('IPC failed');
    });
  });

  // ===========================================================================
  // resetDeviceId() Tests
  // ===========================================================================

  describe('resetDeviceId()', () => {
    // W4: Calls correct Tauri command
    it('calls invoke with reset_device_id command', async () => {
      vi.mocked(invoke).mockResolvedValue('550e8400-e29b-41d4-a716-446655440099');

      await resetDeviceId();

      expect(invoke).toHaveBeenCalledWith('reset_device_id');
    });

    // W5: Returns new device ID
    it('returns new device ID', async () => {
      const newDeviceId = '550e8400-e29b-41d4-a716-446655440099';
      vi.mocked(invoke).mockResolvedValue(newDeviceId);

      const result = await resetDeviceId();

      expect(result).toBe(newDeviceId);
      expect(result).toMatch(UUID_V4_REGEX);
    });
  });
});
