/**
 * Event Emitter Tests - SDK Runner Decomposition (TD-009)
 *
 * Tests for the extracted event-emitter.mjs module.
 * CRITICAL: Event types must remain camelCase.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import {
  emit,
  log,
  debugLog,
  beginHostProtocolBootBuffer,
  flushHostProtocolBootBuffer,
} from '../../../src-tauri/sidecar/protocol/emit.mjs';

describe('event-emitter', () => {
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

  describe('emit()', () => {
    it('writes JSON to stdout via process.stdout.write', () => {
      const event = { type: 'text', id: 'req_1', content: 'hello' };
      emit(event);
      expect(stdoutWriteSpy).toHaveBeenCalledTimes(1);
      const output = (stdoutWriteSpy.mock.calls[0][0] as string).trim();
      expect(JSON.parse(output)).toEqual(event);
    });

    it('preserves camelCase event types', () => {
      emit({ type: 'toolStart', id: 'req_1', toolId: 't1', name: 'Bash' });
      const output = JSON.parse((stdoutWriteSpy.mock.calls[0][0] as string).trim());
      expect(output.type).toBe('toolStart');
    });

    it('preserves camelCase for toolComplete', () => {
      emit({ type: 'toolComplete', id: 'req_1', toolId: 't1', isError: false });
      const output = JSON.parse((stdoutWriteSpy.mock.calls[0][0] as string).trim());
      expect(output.type).toBe('toolComplete');
    });

    it('does NOT log emissions to stderr by default (debug-gated via ORION_SDK_DEBUG)', () => {
      // emit() routes its per-event trace through debugLog(), which only
      // writes to stderr when ORION_SDK_DEBUG=true was set at module load.
      emit({ type: 'pong' });
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    it('handles complex nested objects', () => {
      const event = {
        type: 'toolStart',
        id: 'req_1',
        toolId: 't1',
        name: 'Bash',
        input: { command: 'ls -la', timeout: 5000 },
      };
      emit(event);
      const output = JSON.parse((stdoutWriteSpy.mock.calls[0][0] as string).trim());
      expect(output.input.command).toBe('ls -la');
    });
  });

  describe('log()', () => {
    it('writes to stderr with [sdk-runner] prefix', () => {
      log('test message');
      expect(consoleErrorSpy).toHaveBeenCalledWith('[sdk-runner] test message');
    });

    it('does not write to stdout', () => {
      log('test message');
      expect(stdoutWriteSpy).not.toHaveBeenCalled();
    });
  });

  describe('debugLog()', () => {
    it('is a function', () => {
      expect(typeof debugLog).toBe('function');
    });

    it('does not throw when called', () => {
      expect(() => debugLog('test')).not.toThrow();
    });
  });

  describe('host protocol boot buffer', () => {
    // Regression (#584 handshake): the Rust host readers require the child's
    // first two stdout lines to be exactly hello then ready. Boot init emits
    // events (e.g. agentsReloaded) between them — the buffer must hold those
    // back until ready is on the wire, then flush in order.
    afterEach(() => {
      // Reset module buffering state regardless of test outcome.
      flushHostProtocolBootBuffer();
    });

    const writtenTypes = () =>
      stdoutWriteSpy.mock.calls.map((call) => JSON.parse((call[0] as string).trim()).type);

    it('holds non-protocol events until flush, keeping hello/ready first', () => {
      beginHostProtocolBootBuffer();
      emit({ type: 'hello', protocolVersion: 3 });
      emit({ type: 'agentsReloaded', cause: 'boot' });
      emit({ type: 'mcpIndexReloaded', cause: 'boot' });
      emit({ type: 'ready', protocolVersion: 3 });
      expect(writtenTypes()).toEqual(['hello', 'ready']);

      flushHostProtocolBootBuffer();
      expect(writtenTypes()).toEqual(['hello', 'ready', 'agentsReloaded', 'mcpIndexReloaded']);
    });

    it('emits directly once flushed', () => {
      beginHostProtocolBootBuffer();
      flushHostProtocolBootBuffer();
      emit({ type: 'text', id: 'req_1', content: 'after boot' });
      expect(writtenTypes()).toEqual(['text']);
    });

    it('does not buffer at all when never armed', () => {
      emit({ type: 'agentsReloaded', cause: 'boot' });
      expect(writtenTypes()).toEqual(['agentsReloaded']);
    });
  });
});
