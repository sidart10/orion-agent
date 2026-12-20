/**
 * Subagent JSONL Writer (R2) — append-only per-conversation event log
 *
 * Path: {vault}/.orion/subagent-events/{rootConversationId}/events.jsonl
 * Rotation: 50MB threshold; keep last 3 rotated files
 * Size check: every 100 appends (amortized)
 * Vault-null guard: requireVaultRoot() — append returns false when no vault
 *
 * R2 writer is fire-and-forget from caller (no await); crash safety > perf.
 */

import {
  appendFileSync,
  statSync,
  renameSync,
  readdirSync,
  unlinkSync,
  mkdirSync,
  existsSync,
} from "fs";
import { join } from "path";
import { requireVaultRoot } from "../lib/paths.mjs";

const DEFAULT_ROTATE_BYTES = 50 * 1024 * 1024; // 50MB
const SIZE_CHECK_INTERVAL = 100; // appends
const KEEP_ROTATED = 3;

export class SubagentJsonlWriter {
  /**
   * @param {string} rootConversationId - The spawning agent's conversation ID.
   * @param {{ rotateAtBytes?: number }} [options]
   */
  constructor(rootConversationId, options = {}) {
    if (!rootConversationId) throw new Error("rootConversationId required");
    this.rootConversationId = rootConversationId;
    this.rotateAtBytes = options.rotateAtBytes ?? DEFAULT_ROTATE_BYTES;
    this.sequence = 0;
    this.appendsSinceCheck = 0;
  }

  /**
   * Append an event record to the JSONL file.
   * Returns true on success, false if no vault is active or on write error.
   * Synchronous — safe to call fire-and-forget from caller.
   *
   * @param {Record<string, unknown>} unit - Opaque event payload (treated as OrionEventUnit).
   * @returns {boolean}
   */
  append(unit) {
    const vaultRoot = requireVaultRoot();
    if (!vaultRoot) return false;

    try {
      const dir = join(
        vaultRoot,
        ".orion",
        "subagent-events",
        this.rootConversationId,
      );
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
      }

      const file = join(dir, "events.jsonl");
      const record = {
        ...unit,
        rootConversationId: this.rootConversationId,
        sequence: this.sequence++,
        appendedAt: new Date().toISOString(),
      };

      appendFileSync(file, JSON.stringify(record) + "\n");

      // Amortized rotation check — avoid fs.stat on every write
      this.appendsSinceCheck++;
      if (this.appendsSinceCheck >= SIZE_CHECK_INTERVAL) {
        this.appendsSinceCheck = 0;
        this._maybeRotate(file, dir);
      }

      return true;
    } catch (err) {
      // Don't throw — writer failures must not break the query
      console.error(`[subagent-jsonl] append failed: ${err.message}`);
      return false;
    }
  }

  /**
   * Check file size and rotate if threshold exceeded.
   * Rotation: events.jsonl -> events-{ISOtimestamp}.jsonl
   * Cleanup: keep only the last KEEP_ROTATED rotated files.
   *
   * @param {string} file - Path to the active events.jsonl file.
   * @param {string} dir  - Directory containing the file.
   */
  _maybeRotate(file, dir) {
    try {
      let size;
      try {
        size = statSync(file).size;
      } catch {
        // File may not exist yet if dir was just created
        return;
      }

      if (size < this.rotateAtBytes) return;

      // Rotate: events.jsonl -> events-{ISOtimestamp}.jsonl
      // Replace colons and dots so the name is filesystem-safe on Windows too
      const ts = new Date().toISOString().replace(/[:.]/g, "-");
      const rotated = join(dir, `events-${ts}.jsonl`);
      renameSync(file, rotated);

      // Cleanup: keep last KEEP_ROTATED rotated files (delete older ones)
      const rotatedFiles = readdirSync(dir)
        .filter((name) => name.startsWith("events-") && name.endsWith(".jsonl"))
        .sort(); // ISO timestamp embedded in name — lexicographic = chronological

      const toDelete = rotatedFiles.slice(
        0,
        Math.max(0, rotatedFiles.length - KEEP_ROTATED),
      );
      for (const name of toDelete) {
        try {
          unlinkSync(join(dir, name));
        } catch {
          // Best-effort cleanup — ignore individual unlink failures
        }
      }
    } catch (err) {
      console.error(`[subagent-jsonl] rotation failed: ${err.message}`);
    }
  }
}

export default SubagentJsonlWriter;
