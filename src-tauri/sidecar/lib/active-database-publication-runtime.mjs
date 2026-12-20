// Ticket 3B runtime adapter — the ONE sanctioned bridge between the live
// sidecar and the frozen active-database publication core.
//
// Contract (docs/architecture/spec9-ticket-3b-active-database-cutover.md):
// - This module is the ONLY production source allowed to reference the
//   publication core or its factory. The boundary verifier
//   (scripts/verify-active-db-authority-dormancy.mjs) enforces exactly-one
//   reference; adding another importer is a build-breaking violation.
// - The controller is process-wide, constructed exactly once from the host
//   birth attestation, BEFORE the host reports readiness. Construction after
//   readiness, double construction, and access before construction all throw.
// - The controller-owned settlement-promise contract lives in the core and is
//   not re-wrapped here: callers receive the core's Q promise directly, so
//   every Q observer still runs only after lease handles are revoked/closed.
import { createActiveDatabasePublicationController } from './active-database-publication-core.mjs';

const ERROR_MESSAGES = Object.freeze({
  PUBLICATION_RUNTIME_ALREADY_INITIALIZED:
    'Active database publication runtime is already initialized',
  PUBLICATION_RUNTIME_NOT_INITIALIZED:
    'Active database publication runtime is not initialized',
  PUBLICATION_RUNTIME_BIRTH_INVALID:
    'Active database publication runtime requires a host birth attestation',
});

export class ActiveDatabasePublicationRuntimeError extends Error {
  constructor(code) {
    const safeCode = Object.hasOwn(ERROR_MESSAGES, code)
      ? code
      : 'PUBLICATION_RUNTIME_NOT_INITIALIZED';
    super(ERROR_MESSAGES[safeCode]);
    this.name = 'ActiveDatabasePublicationRuntimeError';
    Object.defineProperties(this, {
      code: { value: safeCode, enumerable: true, writable: false, configurable: false },
      recoverable: { value: false, enumerable: true, writable: false, configurable: false },
    });
  }
}

function raise(code) {
  throw new ActiveDatabasePublicationRuntimeError(code);
}

let controller = null;

/**
 * Construct the process-wide publication controller from the validated host
 * birth attestation. Must be called exactly once, after
 * `readHostBirthAttestation()` succeeds and before the host emits `ready`.
 *
 * @param {object} params
 * @param {object} params.birth - trusted attestation from
 *   `protocol/host-birth.mjs::readHostBirthAttestation` (processGeneration is
 *   the only field consumed here; trust was already established by the reader).
 * @param {() => void} params.fatal - fail-closed callback invoked when the
 *   controller poisons itself; the host process must not continue serving.
 */
export function initializeActiveDatabasePublicationRuntime({ birth, fatal } = {}) {
  if (controller !== null) {
    raise('PUBLICATION_RUNTIME_ALREADY_INITIALIZED');
  }
  if (
    !birth ||
    typeof birth !== 'object' ||
    !Number.isSafeInteger(birth.processGeneration) ||
    birth.processGeneration < 1
  ) {
    raise('PUBLICATION_RUNTIME_BIRTH_INVALID');
  }
  controller = createActiveDatabasePublicationController({
    processGeneration: birth.processGeneration,
    fatal,
  });
  return controller;
}

/** The process-wide controller. Throws before initialization (fail closed). */
export function getActiveDatabasePublicationController() {
  if (controller === null) {
    raise('PUBLICATION_RUNTIME_NOT_INITIALIZED');
  }
  return controller;
}

/** Test-only: reset the singleton so isolated specs can re-initialize. */
export function _resetActiveDatabasePublicationRuntimeForTest() {
  controller = null;
}
