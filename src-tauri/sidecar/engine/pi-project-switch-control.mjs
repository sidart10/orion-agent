/**
 * Node control adapter for the Task 8C project-switch archive path.
 *
 * The Rust `switch_conversation_project` command dispatches one attested
 * `archivePiProjectSwitch` control request while holding the per-conversation
 * query lease, and awaits exactly one `piProjectSwitchArchived` response before
 * it opens the short CAS transaction. This module builds that single response
 * event: it reuses the accepted archive primitive
 * (`archivePiProjectSwitchPersistence`) unchanged, maps its terminal status to
 * the Rust action vocabulary, and stamps the same env-derived owner/generation
 * attestation the sibling `preparePiLineageEvent` uses. The event is delivered
 * only to the id-correlated Rust waiter (registry/routing.rs); it is never
 * emitted to a frontend window.
 */

import {
  archivePiProjectSwitchPersistence,
  PiProjectSwitchStateError,
} from "./pi-project-switch-state.mjs";

/**
 * Terminal `runArchive` statuses → the exact action strings the Rust decoder
 * accepts (`PROJECT_SWITCH_ACTIONS`). Any other status is a corrupt primitive
 * result and fails closed rather than inventing an action.
 */
const ARCHIVE_STATUS_TO_ACTION = {
  noPersistence: "noPersistence",
  archived: "archived",
  adopted: "adopted",
};

/**
 * Owner + process-generation attestation, read only from the sidecar's own
 * bound-identity env (never echoed from the request). A misrouted or replaced
 * generation therefore fails the Rust decoder's exact-match closed rather than
 * silently mutating another conversation's state.
 */
function projectSwitchAttestation() {
  return {
    conversationId: process.env.ORION_BOUND_CONVERSATION_ID ?? "",
    executionOwnerConversationId: process.env.ORION_BOUND_CONVERSATION_ID ?? "",
    processGeneration: process.env.ORION_PROCESS_GENERATION ?? "",
  };
}

/**
 * Build the single `piProjectSwitchArchived` response for one control request.
 *
 * @param {{ id?: string, conversationId?: string, expectedRuntimeSessionId?: string | null, inputDigest?: string }} command
 * @param {(input: { conversationId?: string, expectedRuntimeSessionId: string | null }) => Promise<{ status?: string }>} [archive]
 *   Injectable for tests; defaults to the accepted archive primitive.
 * @returns {Promise<object>} exactly one response event (success or typed failure)
 */
export async function preparePiProjectSwitchArchivedEvent(
  command,
  archive = archivePiProjectSwitchPersistence,
) {
  const attestation = projectSwitchAttestation();
  const id = command?.id;
  const inputDigest = command?.inputDigest;
  try {
    const result = await archive({
      conversationId: command?.conversationId,
      // The Rust command omits the field entirely when the prior runtime
      // identity is NULL (skip_serializing_if). Normalize the resulting
      // `undefined` to `null` so the primitive validates the clear-runtime
      // path instead of rejecting it as an invalid non-string.
      expectedRuntimeSessionId: command?.expectedRuntimeSessionId ?? null,
    });
    const action = ARCHIVE_STATUS_TO_ACTION[result?.status];
    if (!action) {
      throw new PiProjectSwitchStateError(
        "PI_PROJECT_SWITCH_STATE_CORRUPT",
        "project-switch archive returned an unknown terminal status",
      );
    }
    return {
      type: "piProjectSwitchArchived",
      id,
      success: true,
      inputDigest,
      action,
      ...attestation,
    };
  } catch (error) {
    const typed = error instanceof PiProjectSwitchStateError;
    return {
      type: "piProjectSwitchArchived",
      id,
      success: false,
      inputDigest,
      code: typed ? error.code : "PI_PROJECT_SWITCH_IO_FAILED",
      message: typed
        ? error.message
        : "Pi project-switch archive failed unexpectedly",
      ...attestation,
    };
  }
}
