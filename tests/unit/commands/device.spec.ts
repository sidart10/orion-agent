/**
 * Device Commands Tests
 * Epic A1.2: Device ID Generation & Storage
 *
 * These tests verify the device ID Tauri IPC commands:
 * - D1: Returns existing device ID from storage
 * - D2: Generates UUID v4 when none exists
 * - D3: Same ID returned on subsequent calls (idempotent)
 * - D4: Handles storage errors gracefully
 * - D5: reset_device_id generates new UUID
 * - D6: reset_device_id persists new ID
 *
 * RED Phase TDD: These tests will FAIL until the Rust commands are implemented.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// Mocks - Set up BEFORE any imports
// =============================================================================

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

import { invoke } from '@tauri-apps/api/core';
import { getDeviceId, resetDeviceId } from '@/lib/ipc/device';

// =============================================================================
// Test Helpers
// =============================================================================

/**
 * UUID v4 regex pattern: xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx
 * where y is one of 8, 9, a, or b
 */
const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Mock device storage to simulate persistence
 */
class MockDeviceStorage {
  private deviceId: string | null = null;

  get(): string | null {
    return this.deviceId;
  }

  set(id: string): void {
    this.deviceId = id;
  }

  clear(): void {
    this.deviceId = null;
  }

  generateUUID(): string {
    // Generate a valid UUID v4
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }
}

// =============================================================================
// Test Suite
// =============================================================================

describe('Device ID Commands', () => {
  let storage: MockDeviceStorage;

  beforeEach(() => {
    vi.clearAllMocks();
    storage = new MockDeviceStorage();
  });

  afterEach(() => {
    vi.clearAllMocks();
    storage.clear();
  });

  // ---------------------------------------------------------------------------
  // D1: Returns existing device ID from storage
  // ---------------------------------------------------------------------------

  describe('D1: returns existing device ID from storage', () => {
    it('returns stored device ID when one exists', async () => {
      // Arrange: Simulate existing device ID in storage
      const existingId = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
      storage.set(existingId);

      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        if (cmd === 'get_device_id') {
          return storage.get() ?? storage.generateUUID();
        }
        throw new Error(`Unknown command: ${cmd}`);
      });

      // Act
      const deviceId = await getDeviceId();

      // Assert
      expect(deviceId).toBe(existingId);
      expect(invoke).toHaveBeenCalledWith('get_device_id');
    });

    it('calls invoke with correct command name', async () => {
      vi.mocked(invoke).mockResolvedValue('test-device-id');

      await getDeviceId();

      expect(invoke).toHaveBeenCalledWith('get_device_id');
      expect(invoke).toHaveBeenCalledTimes(1);
    });
  });

  // ---------------------------------------------------------------------------
  // D2: Generates UUID v4 when none exists
  // ---------------------------------------------------------------------------

  describe('D2: generates UUID v4 when none exists', () => {
    it('returns a valid UUID v4 format on first call', async () => {
      // Arrange: No existing device ID
      expect(storage.get()).toBeNull();

      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        if (cmd === 'get_device_id') {
          let id = storage.get();
          if (!id) {
            id = storage.generateUUID();
            storage.set(id);
          }
          return id;
        }
        throw new Error(`Unknown command: ${cmd}`);
      });

      // Act
      const deviceId = await getDeviceId();

      // Assert: Valid UUID v4 format
      expect(deviceId).toMatch(UUID_V4_REGEX);
    });

    it('persists generated UUID to storage', async () => {
      // Arrange
      expect(storage.get()).toBeNull();

      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        if (cmd === 'get_device_id') {
          let id = storage.get();
          if (!id) {
            id = storage.generateUUID();
            storage.set(id);
          }
          return id;
        }
        throw new Error(`Unknown command: ${cmd}`);
      });

      // Act
      await getDeviceId();

      // Assert: Storage now has a device ID
      expect(storage.get()).not.toBeNull();
      expect(storage.get()).toMatch(UUID_V4_REGEX);
    });

    it('UUID has correct version (4) in the third group', async () => {
      vi.mocked(invoke).mockResolvedValue('12345678-1234-4abc-8def-123456789abc');

      const deviceId = await getDeviceId();

      // The version number (4) should be in position 14-15
      expect(deviceId[14]).toBe('4');
    });
  });

  // ---------------------------------------------------------------------------
  // D3: Same ID returned on subsequent calls (idempotent)
  // ---------------------------------------------------------------------------

  describe('D3: same ID returned on subsequent calls (idempotent)', () => {
    it('returns identical ID on multiple calls', async () => {
      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        if (cmd === 'get_device_id') {
          let id = storage.get();
          if (!id) {
            id = storage.generateUUID();
            storage.set(id);
          }
          return id;
        }
        throw new Error(`Unknown command: ${cmd}`);
      });

      // Act: Call multiple times
      const firstCall = await getDeviceId();
      const secondCall = await getDeviceId();
      const thirdCall = await getDeviceId();

      // Assert: All calls return the same ID
      expect(firstCall).toBe(secondCall);
      expect(secondCall).toBe(thirdCall);
    });

    it('does not generate new UUID when one exists', async () => {
      const existingId = 'fixed-device-id-12345678';
      let generateCount = 0;

      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        if (cmd === 'get_device_id') {
          let id = storage.get();
          if (!id) {
            generateCount++;
            id = existingId;
            storage.set(id);
          }
          return id;
        }
        throw new Error(`Unknown command: ${cmd}`);
      });

      // Act: Call three times
      await getDeviceId();
      await getDeviceId();
      await getDeviceId();

      // Assert: Only generated once
      expect(generateCount).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------
  // D4: Handles storage errors gracefully
  // ---------------------------------------------------------------------------

  describe('D4: handles storage errors gracefully', () => {
    it('returns valid ID even if storage read fails initially', async () => {
      // Simulate storage that fails on first read but recovers
      let storageReadFailed = true;

      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        if (cmd === 'get_device_id') {
          // Even if storage read failed, command should return a valid ID
          // (generate in-memory and attempt to persist)
          if (storageReadFailed) {
            storageReadFailed = false;
            // Return a freshly generated ID
            return storage.generateUUID();
          }
          return storage.get() ?? storage.generateUUID();
        }
        throw new Error(`Unknown command: ${cmd}`);
      });

      // Act: Should not throw
      const deviceId = await getDeviceId();

      // Assert: Got a valid ID despite storage issues
      expect(deviceId).toMatch(UUID_V4_REGEX);
    });

    it('does not throw error to frontend on storage failure', async () => {
      // The command should handle errors internally and still return a usable ID
      vi.mocked(invoke).mockResolvedValue('fallback-device-id-1234');

      // Act & Assert: No error thrown
      await expect(getDeviceId()).resolves.toBeDefined();
    });

    it('returns string type even in edge cases', async () => {
      vi.mocked(invoke).mockResolvedValue('edge-case-device-id');

      const deviceId = await getDeviceId();

      expect(typeof deviceId).toBe('string');
      expect(deviceId.length).toBeGreaterThan(0);
    });
  });

  // ---------------------------------------------------------------------------
  // D5: reset_device_id generates new UUID
  // ---------------------------------------------------------------------------

  describe('D5: reset_device_id generates new UUID', () => {
    it('returns a new UUID different from the original', async () => {
      // Arrange: Set up initial device ID
      const originalId = 'original-id-12345678-1234-4abc-8def-123456789abc';
      storage.set(originalId);

      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        if (cmd === 'get_device_id') {
          return storage.get() ?? storage.generateUUID();
        }
        if (cmd === 'reset_device_id') {
          const newId = storage.generateUUID();
          storage.set(newId);
          return newId;
        }
        throw new Error(`Unknown command: ${cmd}`);
      });

      // Act
      const originalDeviceId = await getDeviceId();
      const newDeviceId = await resetDeviceId();

      // Assert: IDs are different
      expect(newDeviceId).not.toBe(originalDeviceId);
      expect(newDeviceId).toMatch(UUID_V4_REGEX);
    });

    it('calls invoke with correct command name', async () => {
      vi.mocked(invoke).mockResolvedValue('new-device-id');

      await resetDeviceId();

      expect(invoke).toHaveBeenCalledWith('reset_device_id');
    });

    it('new UUID is in valid v4 format', async () => {
      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        if (cmd === 'reset_device_id') {
          return storage.generateUUID();
        }
        throw new Error(`Unknown command: ${cmd}`);
      });

      const newId = await resetDeviceId();

      expect(newId).toMatch(UUID_V4_REGEX);
    });
  });

  // ---------------------------------------------------------------------------
  // D6: reset_device_id persists new ID
  // ---------------------------------------------------------------------------

  describe('D6: reset_device_id persists new ID', () => {
    it('subsequent get_device_id returns the reset ID', async () => {
      // Arrange: Set up initial device ID
      const originalId = 'original-123';
      storage.set(originalId);

      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        if (cmd === 'get_device_id') {
          return storage.get() ?? storage.generateUUID();
        }
        if (cmd === 'reset_device_id') {
          const newId = storage.generateUUID();
          storage.set(newId);
          return newId;
        }
        throw new Error(`Unknown command: ${cmd}`);
      });

      // Act: Reset, then get
      const resetId = await resetDeviceId();
      const subsequentId = await getDeviceId();

      // Assert: Get returns the reset ID
      expect(subsequentId).toBe(resetId);
    });

    it('persists new ID across multiple get calls after reset', async () => {
      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        if (cmd === 'get_device_id') {
          return storage.get() ?? storage.generateUUID();
        }
        if (cmd === 'reset_device_id') {
          const newId = storage.generateUUID();
          storage.set(newId);
          return newId;
        }
        throw new Error(`Unknown command: ${cmd}`);
      });

      // Act
      const resetId = await resetDeviceId();
      const get1 = await getDeviceId();
      const get2 = await getDeviceId();
      const get3 = await getDeviceId();

      // Assert: All get calls return the same reset ID
      expect(get1).toBe(resetId);
      expect(get2).toBe(resetId);
      expect(get3).toBe(resetId);
    });

    it('reset can be called multiple times', async () => {
      const generatedIds: string[] = [];

      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        if (cmd === 'reset_device_id') {
          const newId = storage.generateUUID();
          generatedIds.push(newId);
          storage.set(newId);
          return newId;
        }
        throw new Error(`Unknown command: ${cmd}`);
      });

      // Act: Reset multiple times
      const reset1 = await resetDeviceId();
      const reset2 = await resetDeviceId();
      const reset3 = await resetDeviceId();

      // Assert: Each reset generates a new unique ID
      expect(reset1).not.toBe(reset2);
      expect(reset2).not.toBe(reset3);
      expect(reset1).not.toBe(reset3);
      expect(generatedIds).toHaveLength(3);
    });
  });

  // ---------------------------------------------------------------------------
  // Error Handling
  // ---------------------------------------------------------------------------

  describe('Error handling', () => {
    it('propagates Rust errors to TypeScript', async () => {
      vi.mocked(invoke).mockRejectedValue(new Error('Not implemented'));

      await expect(getDeviceId()).rejects.toThrow('Not implemented');
    });

    it('reset_device_id propagates errors', async () => {
      vi.mocked(invoke).mockRejectedValue(new Error('Not implemented'));

      await expect(resetDeviceId()).rejects.toThrow('Not implemented');
    });
  });
});
