/**
 * CapabilityNormalizer (#587 Phase B, D4).
 *
 * Pure mapping from the persisted user preferences Rust ships with every
 * query (`options.preferences`, snake_case keys from `user_preferences`) to
 * the Pi engine's capability channel (`options.capabilities`), which
 * `engine/pi-session.mjs` uses to drop `bash` / `write` / `edit` from the tool
 * surface and which `engine/pi-session-host.mjs` already folds into the
 * execution fingerprint (so a preference change evicts the cached session on
 * the next turn — no second fingerprint field is needed).
 *
 * Contract:
 *   - Persisted enum values are NOT changed (N/N-1 compatibility):
 *       file_edit_mode      'auto_accept' = Editable, 'read_only' = Read-only,
 *                           legacy 'prompt' = Editable on read (never written).
 *       code_execution_mode 'sandboxed' = Enabled, 'disabled' = Disabled.
 *   - Absent (`undefined` / `null` / '') means "not configured" → the default
 *     (Editable / Enabled). Rust always supplies both keys on the chat path;
 *     this branch exists for callers that never had preferences.
 *   - Any other value is malformed → fail SAFE: Read-only / Disabled.
 *   - Existing / future keys on `capabilities` are preserved, and an existing
 *     explicit capability wins over the preference (e.g. the CCW analysis
 *     sub-query pins `file_edit_mode: 'read_only'` regardless of settings).
 *
 * @module query/capability-normalizer
 */

export const FILE_EDIT_CAPABILITY = Object.freeze({
  EDITABLE: 'auto_accept',
  READ_ONLY: 'read_only',
});

export const CODE_EXECUTION_CAPABILITY = Object.freeze({
  ENABLED: 'sandboxed',
  DISABLED: 'disabled',
});

function isAbsent(value) {
  return value === undefined || value === null || value === '';
}

/**
 * @param {unknown} value - persisted `file_edit_mode`
 * @returns {'auto_accept' | 'read_only'}
 */
export function normalizeFileEditMode(value) {
  if (isAbsent(value)) return FILE_EDIT_CAPABILITY.EDITABLE;
  if (value === 'read_only') return FILE_EDIT_CAPABILITY.READ_ONLY;
  // 'prompt' is the legacy "Ask each time" value; on the Pi runtime it means
  // Editable (prompts come from the access profile, not from this toggle).
  if (value === 'auto_accept' || value === 'prompt') return FILE_EDIT_CAPABILITY.EDITABLE;
  return FILE_EDIT_CAPABILITY.READ_ONLY;
}

/**
 * @param {unknown} value - persisted `code_execution_mode`
 * @returns {'sandboxed' | 'disabled'}
 */
export function normalizeCodeExecutionMode(value) {
  if (isAbsent(value)) return CODE_EXECUTION_CAPABILITY.ENABLED;
  if (value === 'sandboxed') return CODE_EXECUTION_CAPABILITY.ENABLED;
  if (value === 'disabled') return CODE_EXECUTION_CAPABILITY.DISABLED;
  return CODE_EXECUTION_CAPABILITY.DISABLED;
}

/**
 * Map preferences into the capability channel without clobbering what is
 * already there.
 *
 * @param {Record<string, unknown> | null | undefined} preferences
 * @param {Record<string, unknown> | null | undefined} existingCapabilities
 * @returns {Record<string, unknown>} a NEW object (inputs are never mutated)
 */
export function normalizeCapabilities(preferences, existingCapabilities) {
  const prefs = preferences && typeof preferences === 'object' ? preferences : {};
  const existing =
    existingCapabilities && typeof existingCapabilities === 'object' ? existingCapabilities : {};
  return {
    ...existing,
    file_edit_mode: isAbsent(existing.file_edit_mode)
      ? normalizeFileEditMode(prefs.file_edit_mode)
      : existing.file_edit_mode,
    code_execution_mode: isAbsent(existing.code_execution_mode)
      ? normalizeCodeExecutionMode(prefs.code_execution_mode)
      : existing.code_execution_mode,
  };
}
