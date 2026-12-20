/**
 * Library IPC — wrappers for the library pin commands (v3 Library, Pinned
 * landing). Pins are file-truth in `<vault>/.orion/library-pins.yaml`; these
 * commands read/write that registry. See src-tauri/src/commands/library.rs.
 */

import { invoke } from "@tauri-apps/api/core";
import { logger } from "@/lib/logger";

/** One pinnable item type (mirrors VALID_PIN_TYPES in library.rs). */
export type LibraryPinType = "folder" | "contact" | "media" | "artifact";

export interface LibraryPin {
  pinType: LibraryPinType;
  /** Vault-relative path (e.g. "Projects/board-deck-q2"). */
  path: string;
  /** ISO-8601 timestamp. */
  pinnedAt: string;
}

/** List all library pins. Empty array when no vault / no pins yet. */
export async function listLibraryPins(): Promise<LibraryPin[]> {
  try {
    return await invoke<LibraryPin[]>("library_list_pins");
  } catch (error) {
    logger.error("[Library] Failed to list pins:", error);
    return [];
  }
}

/**
 * Pin or unpin one item. Returns the full updated pin list (single
 * round-trip replace). Throws on invalid input so callers can surface it.
 */
export async function setLibraryPin(
  pinType: LibraryPinType,
  path: string,
  pinned: boolean,
): Promise<LibraryPin[]> {
  return await invoke<LibraryPin[]>("library_set_pin", {
    pinType,
    path,
    pinned,
  });
}
