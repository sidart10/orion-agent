// @vitest-environment node
/**
 * T3.1: IPC Protocol Versioning (Hello Event + Version Handshake)
 *
 * Tests for the protocol versioning system between Node.js sidecar and Rust.
 * The sidecar emits a "hello" event on startup with protocol version info.
 * Rust validates the version and logs accordingly.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resolve } from 'node:path';
import {
  HOST_PROTOCOL_VERSION,
  createHostHello,
  emitHostHello,
  readHostBirthAttestation,
} from '../../../src-tauri/sidecar/protocol/host-birth.mjs';

const serializedPublication = JSON.stringify({
  schemaVersion: 1,
  profileGeneration: '17',
  authority: {
    schemaVersion: 1,
    databasePath: resolve('.test-orion.db'),
    fileIdentity: { kind: 'node-stat-v1', dev: '1', ino: '2' },
    databaseInstanceId: 'a'.repeat(64),
  },
});
const birth = readHostBirthAttestation({
  ORION_PROCESS_GENERATION: '42',
  ORION_HOST_ROLE: 'manager',
  ORION_ACTIVE_DATABASE_PUBLICATION_V1: serializedPublication,
});

function helloEvent(sdkVersion = '0.2.37', sidecarVersion = '1.0.0') {
  return createHostHello(birth, { sdkVersion, sidecarVersion });
}

// =============================================================================
// 1. Hello Event JSON Shape
// =============================================================================

describe('T3.1: Protocol Versioning - Hello Event Shape', () => {
  it('PROTO-001: hello event has correct JSON shape for Rust deserialization', () => {
    const event = helloEvent();

    expect(event).toMatchObject({
      type: 'hello',
      protocolVersion: 3,
      processGeneration: 42,
      profileGeneration: '17',
      hostRole: 'manager',
    });
    expect(event.activeDatabasePublicationDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(typeof event.sdkVersion).toBe('string');
    expect(typeof event.sidecarVersion).toBe('string');
  });

  it('PROTO-002: hello event type is lowercase (not PascalCase)', () => {
    const event = helloEvent('1.0.0');
    expect(event.type).toBe('hello');
    expect(event.type).not.toBe('Hello');
    expect(event.type).not.toBe('HELLO');
  });

  it('PROTO-003: hello event has NO id field (not request-specific)', () => {
    expect(helloEvent('1.0.0')).not.toHaveProperty('id');
  });

  it('PROTO-004: protocolVersion is a number, not a string', () => {
    const event = helloEvent('1.0.0');
    expect(typeof event.protocolVersion).toBe('number');
    expect(Number.isInteger(event.protocolVersion)).toBe(true);
  });

  it('PROTO-005: hello event serializes to valid JSON matching Rust SidecarEvent', () => {
    const json = JSON.stringify(helloEvent());
    const parsed = JSON.parse(json);

    expect(parsed.type).toBe('hello');
    expect(parsed.protocolVersion).toBe(3);
    expect(parsed.processGeneration).toBe(42);
    expect(parsed.profileGeneration).toBe('17');
    expect(parsed.hostRole).toBe('manager');
    expect(parsed.activeDatabasePublicationDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(parsed.sdkVersion).toBe('0.2.37');
    expect(parsed.sidecarVersion).toBe('1.0.0');
  });
});

// =============================================================================
// 2. Protocol Version Constant
// =============================================================================

describe('T3.1: Protocol Versioning - PROTOCOL_VERSION constant', () => {
  it('PROTO-010: sdk-runner exports the strict host protocol version', async () => {
    const { PROTOCOL_VERSION } = await import(
      '../../../src-tauri/sidecar/sdk-runner.mjs'
    );
    expect(PROTOCOL_VERSION).toBe(HOST_PROTOCOL_VERSION);
    expect(PROTOCOL_VERSION).toBe(3);
  });
});

// =============================================================================
// 3. Hello Event Emission on Startup
// =============================================================================

describe('T3.1: Protocol Versioning - Hello emitted on startup', () => {
  let stdoutWriteSpy: ReturnType<typeof vi.spyOn>;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    stdoutWriteSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    stdoutWriteSpy.mockRestore();
    consoleErrorSpy.mockRestore();
  });

  it('PROTO-020: emit() produces hello event with correct structure on stdout', async () => {
    const { emit } = await import('../../../src-tauri/sidecar/protocol/emit.mjs');

    emitHostHello(emit, birth, {
      sdkVersion: '0.2.37',
      sidecarVersion: '0.1.0',
    });

    expect(stdoutWriteSpy).toHaveBeenCalled();
    const output = JSON.parse((stdoutWriteSpy.mock.calls[0][0] as string).trim());
    expect(output.type).toBe('hello');
    expect(output.protocolVersion).toBe(3);
    expect(output.processGeneration).toBe(42);
    expect(output.profileGeneration).toBe('17');
    expect(output.hostRole).toBe('manager');
    expect(output.sdkVersion).toBe('0.2.37');
    expect(output.sidecarVersion).toBe('0.1.0');
  });

  it('PROTO-021: hello event is emitted before any other events', async () => {
    const { emit } = await import('../../../src-tauri/sidecar/protocol/emit.mjs');

    const events: string[] = [];

    stdoutWriteSpy.mockImplementation((chunk: unknown) => {
      try {
        const parsed = JSON.parse((chunk as string).trim());
        events.push(parsed.type);
      } catch {
        // non-JSON output, skip
      }
      return true;
    });

    emitHostHello(emit, birth, {
      sdkVersion: 'test',
      sidecarVersion: '1.0.0',
    });
    emit({ type: 'pong' });

    expect(events[0]).toBe('hello');
    expect(events[1]).toBe('pong');
  });

  it('PROTO-022: PROTOCOL_VERSION constant is exported from sdk-runner', async () => {
    const mod = await import('../../../src-tauri/sidecar/sdk-runner.mjs');
    expect(mod.PROTOCOL_VERSION).toBeDefined();
    expect(mod.PROTOCOL_VERSION).toBe(3);
  });
});

// =============================================================================
// 4. Rust SidecarEvent Deserialization Contract
// =============================================================================

describe('T3.1: Protocol Versioning - Rust deserialization contract', () => {
  it('PROTO-030: hello JSON uses camelCase field names for serde compatibility', () => {
    const json = JSON.stringify(helloEvent());
    const parsed = JSON.parse(json);

    expect(parsed.type).toBe('hello');
    expect(parsed).toHaveProperty('protocolVersion');
    expect(parsed).toHaveProperty('processGeneration');
    expect(parsed).toHaveProperty('profileGeneration');
    expect(parsed).toHaveProperty('hostRole');
    expect(parsed).toHaveProperty('activeDatabasePublicationDigest');
    expect(parsed).toHaveProperty('sdkVersion');
    expect(parsed).toHaveProperty('sidecarVersion');

    expect(parsed).not.toHaveProperty('protocol_version');
    expect(parsed).not.toHaveProperty('process_generation');
    expect(parsed).not.toHaveProperty('profile_generation');
    expect(parsed).not.toHaveProperty('sdk_version');
    expect(parsed).not.toHaveProperty('sidecar_version');
  });

  it('PROTO-031: hello event fields match Rust struct field types', () => {
    const event = helloEvent();

    expect(typeof event.protocolVersion).toBe('number');
    expect(event.protocolVersion).toBeGreaterThan(0);
    expect(typeof event.processGeneration).toBe('number');
    expect(typeof event.profileGeneration).toBe('string');
    expect(typeof event.hostRole).toBe('string');
    expect(typeof event.activeDatabasePublicationDigest).toBe('string');
    expect(typeof event.sdkVersion).toBe('string');
    expect(event.sdkVersion.length).toBeGreaterThan(0);
    expect(typeof event.sidecarVersion).toBe('string');
    expect(event.sidecarVersion.length).toBeGreaterThan(0);
  });
});
