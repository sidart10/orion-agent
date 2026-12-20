/**
 * Sidebar pins IPC — wrappers for the sidebar pin commands (Phase 2: Pinned
 * group + drag reorder). Pins are file-truth in
 * `<vault>/.orion/sidebar-pins.yaml`; these commands read/write that registry.
 * Keyed by a STABLE id (project / session id), so a renamed/moved entity keeps
 * its pin. See src-tauri/src/commands/sidebar_pins.rs.
 */

import { invoke } from "@tauri-apps/api/core";
import { logger } from "@/lib/logger";

/** One pinnable kind (mirrors VALID_PIN_KINDS in sidebar_pins.rs). */
export type SidebarPinKind = "project" | "session";

export interface SidebarPin {
  kind: SidebarPinKind;
  /** Stable id of the pinned entity (project id or session id). */
  id: string;
  /** ISO-8601 timestamp. */
  pinnedAt: string;
}

/** List all sidebar pins. Empty array when no vault / no pins yet. */
export async function listSidebarPins(): Promise<SidebarPin[]> {
  try {
    return await invoke<SidebarPin[]>("sidebar_list_pins");
  } catch (error) {
    logger.error("[Sidebar] Failed to list pins:", error);
    return [];
  }
}

/**
 * Pin or unpin one item. Returns the full updated pin list (single
 * round-trip replace). Throws on invalid input so callers can surface it.
 */
export async function setSidebarPin(
  kind: SidebarPinKind,
  id: string,
  pinned: boolean,
): Promise<SidebarPin[]> {
  return await invoke<SidebarPin[]>("sidebar_set_pin", {
    kind,
    id,
    pinned,
  });
}

/**
 * Reorder the pin list to match `orderedIds`. Ids not present are appended in
 * their current order (never dropped). Returns the full updated list.
 */
export async function reorderSidebarPins(
  orderedIds: string[],
): Promise<SidebarPin[]> {
  return await invoke<SidebarPin[]>("sidebar_reorder_pins", {
    orderedIds,
  });
}
