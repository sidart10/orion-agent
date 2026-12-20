/**
 * CapabilityNormalizer (#587 Phase B, D4) — pure mapping tests.
 *
 * Replaces the coverage of the deleted Claude-SDK-shaped
 * `applyCapabilityPreferences` (tests/unit/sidecar/capability-preferences.spec.ts):
 * the surviving behaviours are read-only file editing and disabled code
 * execution reaching the engine, unknown values failing safe, and legacy
 * values normalizing forward. Web-search ownership stays in the neutral MCP
 * catalog (query/neutral-mcp-catalog.mjs) and is asserted there.
 */

import { describe, expect, it } from 'vitest';
import {
  CODE_EXECUTION_CAPABILITY,
  FILE_EDIT_CAPABILITY,
  normalizeCapabilities,
  normalizeCodeExecutionMode,
  normalizeFileEditMode,
} from '../../../../src-tauri/sidecar/query/capability-normalizer.mjs';

describe('normalizeFileEditMode', () => {
  it.each([
    ['auto_accept', 'auto_accept'],
    ['read_only', 'read_only'],
    // legacy "Ask each time" → Editable (prompts come from the access profile)
    ['prompt', 'auto_accept'],
    [undefined, 'auto_accept'],
    [null, 'auto_accept'],
    ['', 'auto_accept'],
  ])('maps %s → %s', (input, expected) => {
    expect(normalizeFileEditMode(input)).toBe(expected);
  });

  it.each(['editable', 'READ_ONLY', 'yes', 42, {}, true])(
    'fails safe to read_only for malformed value %s',
    (input) => {
      expect(normalizeFileEditMode(input)).toBe(FILE_EDIT_CAPABILITY.READ_ONLY);
    },
  );
});

describe('normalizeCodeExecutionMode', () => {
  it.each([
    ['sandboxed', 'sandboxed'],
    ['disabled', 'disabled'],
    [undefined, 'sandboxed'],
    [null, 'sandboxed'],
    ['', 'sandboxed'],
  ])('maps %s → %s', (input, expected) => {
    expect(normalizeCodeExecutionMode(input)).toBe(expected);
  });

  it.each(['enabled', 'DISABLED', 'unsandboxed', 1, [], false])(
    'fails safe to disabled for malformed value %s',
    (input) => {
      expect(normalizeCodeExecutionMode(input)).toBe(CODE_EXECUTION_CAPABILITY.DISABLED);
    },
  );
});

describe('normalizeCapabilities', () => {
  it('maps the two Rust-shipped preference keys into the capability channel', () => {
    expect(
      normalizeCapabilities(
        { file_edit_mode: 'read_only', code_execution_mode: 'disabled', web_search_enabled: 'enabled' },
        undefined,
      ),
    ).toEqual({ file_edit_mode: 'read_only', code_execution_mode: 'disabled' });
  });

  it('defaults to Editable / Enabled when no preferences were supplied', () => {
    expect(normalizeCapabilities(undefined, undefined)).toEqual({
      file_edit_mode: 'auto_accept',
      code_execution_mode: 'sandboxed',
    });
    expect(normalizeCapabilities(null, null)).toEqual({
      file_edit_mode: 'auto_accept',
      code_execution_mode: 'sandboxed',
    });
  });

  it('preserves existing and future capability keys', () => {
    const existing = { pi_sandbox: { fileRoot: '/x' }, model_switch_mode: 'ask' };
    const result = normalizeCapabilities({ file_edit_mode: 'auto_accept' }, existing);
    expect(result).toMatchObject(existing);
    expect(result.file_edit_mode).toBe('auto_accept');
    expect(result.code_execution_mode).toBe('sandboxed');
  });

  it('lets an explicit existing capability win over the preference (CCW analysis pins read-only)', () => {
    const result = normalizeCapabilities(
      { file_edit_mode: 'auto_accept', code_execution_mode: 'sandboxed' },
      { file_edit_mode: 'read_only' },
    );
    expect(result.file_edit_mode).toBe('read_only');
    expect(result.code_execution_mode).toBe('sandboxed');
  });

  it('never mutates its inputs and never emits undefined', () => {
    const prefs = Object.freeze({ file_edit_mode: 'read_only' });
    const existing = Object.freeze({ pi_sandbox: null });
    const result = normalizeCapabilities(prefs, existing);
    expect(result).not.toBe(existing);
    expect(Object.values(result)).not.toContain(undefined);
  });

  it('ignores preference values that are not objects', () => {
    expect(normalizeCapabilities('read_only' as never, undefined)).toEqual({
      file_edit_mode: 'auto_accept',
      code_execution_mode: 'sandboxed',
    });
  });
});
