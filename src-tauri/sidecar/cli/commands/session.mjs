/**
 * CLI Session Commands
 *
 * Implements `orion session <list|history|context>`.
 * Replaces MCP tools: sessions_list, session_history, session_context.
 *
 * All queries are read-only against the Orion SQLite database.
 *
 * NOTE: Inline SQL has been extracted into ../../sessions/queries.mjs
 * (the single source of truth shared with MCP tools). This file is now
 * a thin CLI formatting wrapper that:
 *   - parses + clamps flags
 *   - opens/closes the DB
 *   - delegates queries to queries.mjs
 *   - translates `null` returns and thrown validation errors into
 *     `exitWithError`/`exitWithUsage` calls
 *   - formats results for ANSI/text or JSON output
 */

import { openDb } from "../db.mjs";
import { output, outputTable } from "../output.mjs";
import { exitWithError, exitWithUsage } from "../errors.mjs";
import {
  listSessions,
  sessionTranscript,
  sessionSummary,
  peekSession,
  activeSessions,
  VALID_SESSION_TYPES,
} from "../../sessions/queries.mjs";
import { getRegistry } from "../../sessions/registry.mjs";
import { withDelegationSpan } from "../../observability/langfuse-helpers.mjs";

/**
 * Clamp a number to [min, max].
 */
function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/**
 * Parse an integer flag with a default value.
 * Avoids the `|| default` pitfall where 0 is treated as falsy.
 */
function parseIntFlag(value, defaultValue) {
  if (value == null) return defaultValue;
  const n = parseInt(value, 10);
  return Number.isNaN(n) ? defaultValue : n;
}

// ========================================
// session list
// ========================================

async function handleList(flags, jsonMode) {
  const limit = clamp(parseIntFlag(flags.limit, 20), 1, 50);
  const sessionType = flags.type || null;
  const projectId = flags["project-id"] || null;

  const db = openDb(true);
  try {
    let sessions;
    try {
      sessions = await listSessions(db, {
        type: sessionType,
        projectId,
        limit,
      });
    } catch (err) {
      // listSessions throws on invalid `type`. CLI surfaces it via exitWithError.
      exitWithError(err.message, jsonMode);
    }

    if (jsonMode) {
      output(sessions, true);
    } else {
      // Map to table-friendly format (preserves snake-free key set + column order).
      const tableRows = sessions.map((s) => ({
        id: s.id,
        type: s.type,
        displayName: s.displayName || "",
        messageCount: s.messageCount,
        lastActive: s.lastActive || "",
      }));
      outputTable(
        tableRows,
        ["id", "type", "displayName", "messageCount", "lastActive"],
        false,
      );
    }
  } finally {
    db.close();
  }
}

// ========================================
// session history
// ========================================

async function handleHistory(positional, flags, jsonMode) {
  const sessionId = positional[0];
  if (!sessionId) {
    exitWithUsage(
      "session history",
      "orion session history <session-id> [--limit N] [--offset N]",
      jsonMode,
    );
  }

  const limit = clamp(parseIntFlag(flags.limit, 50), 1, 100);
  const offset = Math.min(parseIntFlag(flags.offset, 0), 10000);

  const db = openDb(true);
  try {
    const result = await sessionTranscript(db, sessionId, { offset, limit });

    if (!result) {
      // Mirrors the previous handler's behavior — close DB before exiting.
      db.close();
      exitWithError(`Session not found: ${sessionId}`, jsonMode);
    }

    const { metadata, messages, totalMessages, hasMore, nextOffset } = result;

    if (jsonMode) {
      output({ metadata, messages, totalMessages, hasMore, nextOffset }, true);
    } else {
      // Human-readable output
      process.stdout.write(`Session: ${metadata.displayName || metadata.id}\n`);
      process.stdout.write(
        `Type: ${metadata.type}  Messages: ${totalMessages}\n`,
      );
      if (metadata.title) process.stdout.write(`Title: ${metadata.title}\n`);
      process.stdout.write(`\n`);

      for (const msg of messages) {
        const truncated =
          msg.content && msg.content.length > 200
            ? msg.content.slice(0, 200) + "..."
            : msg.content || "";
        process.stdout.write(`[${msg.role}] ${truncated}\n`);
      }

      if (hasMore) {
        process.stdout.write(
          `\n... ${totalMessages - nextOffset} more messages. Use --offset ${nextOffset} to continue.\n`,
        );
      }
    }
  } finally {
    db.close();
  }
}

// ========================================
// session context
// ========================================

async function handleContext(positional, flags, jsonMode) {
  const sessionId = positional[0];
  if (!sessionId) {
    exitWithUsage(
      "session context",
      "orion session context <session-id>",
      jsonMode,
    );
  }

  const db = openDb(true);
  try {
    const result = await sessionSummary(db, sessionId);

    if (!result) {
      // Mirrors the previous handler's behavior — close DB before exiting.
      db.close();
      exitWithError(`Session not found: ${sessionId}`, jsonMode);
    }

    const {
      metadata,
      firstUserMessage,
      lastUserMessage,
      messageCount,
      userMessageCount,
      assistantMessageCount,
      topToolNames,
    } = result;

    if (jsonMode) {
      output(
        {
          metadata,
          firstUserMessage,
          lastUserMessage,
          messageCount,
          userMessageCount,
          assistantMessageCount,
          topToolNames,
        },
        true,
      );
    } else {
      // Human-readable output
      process.stdout.write(`Session: ${metadata.displayName || metadata.id}\n`);
      process.stdout.write(`Type: ${metadata.type}\n`);
      if (metadata.title) process.stdout.write(`Title: ${metadata.title}\n`);
      process.stdout.write(
        `Messages: ${messageCount} (${userMessageCount} user, ${assistantMessageCount} assistant)\n`,
      );
      process.stdout.write(`\n`);

      if (firstUserMessage) {
        process.stdout.write(`First message: ${firstUserMessage}\n`);
      }
      if (lastUserMessage) {
        process.stdout.write(`Last message: ${lastUserMessage}\n`);
      }
      if (topToolNames.length > 0) {
        process.stdout.write(`\nTop tools: ${topToolNames.join(", ")}\n`);
      }
    }
  } finally {
    db.close();
  }
}

// ========================================
// session peek (IMPL-006)
// ========================================
//
// Snapshot a live session: combine the in-memory registry entry (state,
// currentTool, message counts, spawnDepth) with the last 3 messages
// persisted to the DB. Renders one `state:` line plus one `last message:`
// line per message so it's grep-friendly for both humans and scripts.

async function handlePeek(positional, flags, jsonMode) {
  const sessionId = positional[0];
  if (!sessionId) {
    exitWithUsage("session peek", "orion session peek <session-id>", jsonMode);
  }

  const db = openDb(true);
  try {
    const registry = getRegistry();
    const result = await peekSession(db, registry, sessionId);

    if (!result) {
      // Mirror the other handlers: close DB before exiting.
      db.close();
      exitWithError(`Session not found: ${sessionId}`, jsonMode);
    }

    const { registryEntry, lastMessages } = result;

    if (jsonMode) {
      output({ registryEntry, lastMessages }, true);
    } else {
      // Human-readable output. The grep-target lines are `state:` and
      // `last message:` (verification: task spec requires these tokens).
      const state = registryEntry?.state ?? "unknown";
      process.stdout.write(`state: ${state}\n`);

      if (registryEntry) {
        if (registryEntry.currentTool) {
          process.stdout.write(`current tool: ${registryEntry.currentTool}\n`);
        }
        if (typeof registryEntry.messageCount === "number") {
          process.stdout.write(
            `messages (registry): ${registryEntry.messageCount}\n`,
          );
        }
        if (registryEntry.agentId) {
          process.stdout.write(`agent: ${registryEntry.agentId}\n`);
        }
      } else {
        // Registry has no entry but DB does — useful signal for the user
        // that this session is no longer live (or registry flag is off).
        process.stdout.write(`(no live registry entry — using DB only)\n`);
      }

      process.stdout.write(`\n`);

      if (lastMessages.length === 0) {
        process.stdout.write(`last message: (no messages)\n`);
      } else {
        for (const msg of lastMessages) {
          const text = msg.content || "";
          const truncated = text.length > 80 ? text.slice(0, 80) + "..." : text;
          process.stdout.write(`last message: [${msg.role}] ${truncated}\n`);
        }
      }
    }
  } finally {
    // exitWithError above already closed the DB and called process.exit, so
    // this finally is a no-op on the not-found path. On the happy path it
    // closes the connection.
    try {
      db.close();
    } catch {
      // Already closed (not-found path) — ignore.
    }
  }
}

// ========================================
// session active (IMPL-007)
// ========================================
//
// "What's running right now?" — snapshot of currently-active sessions.
//
// IMPORTANT v1 limitation: the in-memory `sessions/registry.mjs` lives
// inside the running sidecar process. The CLI is a SEPARATE node
// subprocess (spawned by the `orion` binary) and has no IPC channel to
// the sidecar. So this command CANNOT read the live registry directly.
//
// As a pragmatic v1, we fall back to the `session_index` DB table,
// filtered by a freshness window (default 30 minutes). That gives a
// reasonable answer to "what's been active recently?" even without the
// live registry's state/currentTool fields.
//
// When a future IPC bridge is added, callers can pass a registry
// instance to `activeSessions()` and the same function will merge live
// state on top of the DB rows automatically.

async function handleActive(flags, jsonMode) {
  const limit = clamp(parseIntFlag(flags.limit, 20), 1, 50);
  const freshnessMinutes = Math.max(
    0,
    parseIntFlag(flags["freshness-minutes"], 30),
  );

  const db = openDb(true);
  try {
    // Pass `null` for the registry — the CLI process has no in-memory
    // sidecar registry to consult. activeSessions() degrades gracefully
    // to DB-only mode (state/currentTool will be null on every row, but
    // displayName/lastActive/type come through fine).
    const { rows, registryAvailable } = await activeSessions(db, null, {
      limit,
      freshnessMinutes,
    });

    if (jsonMode) {
      output({ rows, registryAvailable }, true);
    } else {
      // Human-readable. The grep-target lines are `state:` (per row in
      // the table) and the header `active sessions:` so scripts can
      // detect output cleanly.
      if (rows.length === 0) {
        process.stdout.write(`active sessions: 0\n`);
        process.stdout.write(
          `(no sessions active in the last ${freshnessMinutes} minutes)\n`,
        );
      } else {
        process.stdout.write(`active sessions: ${rows.length}\n`);
        if (!registryAvailable) {
          // Make the limitation visible to the human — they may be
          // wondering why state shows as "unknown" for every row.
          process.stdout.write(
            `(registry unreachable from CLI — showing DB-only fallback; state/currentTool will be 'unknown')\n`,
          );
        }
        process.stdout.write(`\n`);

        // Table-friendly mapping: registry-only rows have no displayName,
        // null-state rows render as "unknown".
        const tableRows = rows.map((r) => ({
          sessionId: r.sessionId,
          type: r.type,
          displayName: r.displayName || "(no name)",
          agent: r.agentId || "—",
          state: r.state || "unknown",
          currentTool: r.currentTool || "—",
          lastActive: r.lastActive || "—",
          source: r.source,
        }));
        outputTable(
          tableRows,
          [
            "sessionId",
            "type",
            "displayName",
            "agent",
            "state",
            "currentTool",
            "lastActive",
            "source",
          ],
          false,
        );
      }
    }
  } finally {
    db.close();
  }
}

// ========================================
// session spawn (IMPL-010)
// ========================================
//
// `orion session spawn --agent <id> --prompt '...' [--project <id>]
//                      [--display-name '...'] [--dry-run]`
//
// Mirrors the `mcp__orion__spawn_session` MCP tool but is invoked from the
// terminal instead of from Orion. Because CLI invocation is itself an
// explicit user action (the user typed the command), this path bypasses the
// Orion-only / depth-0 gate that protects the MCP tool — the gate exists to
// prevent agents from auto-spawning unsupervised work, NOT to prevent the
// human from delegating from a shell.
//
// Both the MCP tool and this CLI subcommand share the same direct-DB-write
// path because Tauri commands aren't reachable from the sidecar (the sidecar
// IS in-process for the SDK but separate from the Tauri main process). The
// SQL exactly mirrors `commands/session.rs::create_session_programmatically`.
//
// On success: prints `{sessionId, conversationId, mode}` as JSON to stdout
// (text mode also prints JSON so it's pipeable by default). With `--dry-run`,
// nothing is written; the would-be values are computed and printed instead.

const SPAWN_USAGE =
  "orion session spawn --agent <agent-id> --prompt '<text>' " +
  "[--project <project-id>] [--display-name '<name>'] [--dry-run]\n" +
  "\n" +
  "  --agent         (required) Agent to run in the spawned session.\n" +
  "  --prompt        (required) First user message for the spawned session.\n" +
  "  --project       Optional PARA project ID to scope the spawn to.\n" +
  "  --display-name  Optional human-readable name. Defaults to '{agent} • HH:MM'.\n" +
  "  --dry-run       Validate inputs and print would-be IDs without writing.\n" +
  "\n" +
  "  Note: CLI invocation bypasses the Orion-only gate that limits the\n" +
  "        spawn_session MCP tool to depth-0 chat sessions, because typing\n" +
  "        the command IS explicit user action.";

async function handleSpawn(flags, jsonMode) {
  const agentId = typeof flags.agent === "string" ? flags.agent.trim() : "";
  const prompt = typeof flags.prompt === "string" ? flags.prompt : "";
  const projectId =
    typeof flags.project === "string" && flags.project.length > 0
      ? flags.project
      : null;
  const displayNameFlag =
    typeof flags["display-name"] === "string" &&
    flags["display-name"].length > 0
      ? flags["display-name"]
      : null;
  const dryRun = !!flags["dry-run"];

  if (!agentId) {
    exitWithUsage("session spawn", SPAWN_USAGE, jsonMode);
  }
  if (!prompt || prompt.length === 0) {
    exitWithUsage("session spawn", SPAWN_USAGE, jsonMode);
  }

  // Compute the would-be identifiers BEFORE the DB write so dry-run can show
  // them. Format mirrors commands/session.rs and memory/tools.mjs spawn_session.
  const { randomUUID } = await import("node:crypto");
  const newSessionId = `orion-spawn-${randomUUID()}`;
  const conversationId = `conv_${newSessionId.replace("orion-", "")}`;
  const now = new Date();
  const nowIso = now.toISOString().replace(/\.\d{3}Z$/, "Z");
  const hhmm = now.toISOString().slice(11, 16);
  const resolvedDisplayName = displayNameFlag ?? `${agentId} • ${hhmm}`;
  const sessionTypeRow = "agent";
  const mode = "background"; // CLI always backgrounds — terminal user owns own focus.

  if (dryRun) {
    const result = {
      dryRun: true,
      wouldCreate: {
        sessionId: newSessionId,
        conversationId,
        type: sessionTypeRow,
        displayName: resolvedDisplayName,
        agentId,
        projectId,
        mode,
      },
      validation: { ok: true },
    };
    if (jsonMode) {
      output(result, true);
    } else {
      // Pipeable JSON even in text mode — `--json` only changes flatness.
      process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    }
    return;
  }

  // ── Spawn execution wrapped in Langfuse delegation span (IMPL-010) ──
  // CLI has no parent session, so parentSessionId is `cli:<process-id>` to
  // distinguish CLI-initiated spawns from agent-initiated ones in Langfuse.
  const parentSessionId = `cli:${process.pid}`;

  let result;
  try {
    result = await withDelegationSpan(
      { parentSessionId, agentId, prompt },
      async () => {
        const db = openDb(false); // writable connection
        try {
          db.exec("BEGIN");
          try {
            const convStmt = db.prepare(
              `INSERT INTO conversations (id, type, started_at, message_count, project_id)
               VALUES (?, ?, ?, 0, ?)
               ON CONFLICT(id) DO NOTHING`,
            );
            convStmt.run(conversationId, sessionTypeRow, nowIso, projectId);

            const idxStmt = db.prepare(
              `INSERT INTO session_index (id, conversation_id, type, display_name, last_active, is_active)
               VALUES (?, ?, ?, ?, ?, 1)
               ON CONFLICT(id) DO UPDATE SET last_active = excluded.last_active, is_active = 1`,
            );
            idxStmt.run(
              newSessionId,
              conversationId,
              sessionTypeRow,
              resolvedDisplayName,
              nowIso,
            );

            db.exec("COMMIT");
          } catch (txErr) {
            try {
              db.exec("ROLLBACK");
            } catch {
              /* ignore rollback failure */
            }
            throw txErr;
          }
        } finally {
          try {
            db.close();
          } catch {
            /* ignore close failure */
          }
        }

        // Best-effort registry upsert. If the registry singleton is reachable
        // from the CLI process (it is — same module load) AND the feature
        // flag is on, the spawn shows up in `orion session active` immediately.
        // If the flag is off, this is a no-op shim and we don't care.
        try {
          const registry = getRegistry();
          registry.upsert({
            sessionId: newSessionId,
            conversationId,
            agentId,
            projectId,
            state: "running",
            startedAt: Date.now(),
            lastMessageAt: Date.now(),
            currentTool: null,
            messageCount: 0,
            spawnDepth: 0, // CLI-initiated spawns are top-level by definition
            parentSessionId: null,
          });
        } catch {
          /* non-fatal — DB row is committed regardless */
        }

        return {
          sessionId: newSessionId,
          conversationId,
          mode,
          agentId,
          projectId,
          displayName: resolvedDisplayName,
        };
      },
    );
  } catch (err) {
    exitWithError(
      `Failed to spawn session: ${err && err.message ? err.message : String(err)}`,
      jsonMode,
    );
    return; // unreachable, but keeps the type checker happy
  }

  if (jsonMode) {
    output(result, true);
  } else {
    // Pipeable JSON in text mode too. The convergence criteria require
    // `{sessionId, conversationId}` printed to stdout; we include mode etc.
    // for completeness — same shape as the MCP tool's success body.
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  }
}

// ========================================
// Router
// ========================================

/**
 * Route to the appropriate session subcommand.
 * @param {string|null} command - Subcommand name
 * @param {string[]} positional - Positional arguments after the subcommand
 * @param {Record<string, unknown>} flags - Parsed flags
 * @param {boolean} jsonMode - Whether to output JSON
 */
export async function run(command, positional, flags, jsonMode) {
  // --help on the spawn subcommand prints usage even without --agent/--prompt.
  if (command === "spawn" && (flags.help || flags.h)) {
    process.stdout.write(SPAWN_USAGE + "\n");
    return;
  }

  switch (command) {
    case "list":
      return handleList(flags, jsonMode);
    case "history":
      return handleHistory(positional, flags, jsonMode);
    case "context":
      return handleContext(positional, flags, jsonMode);
    case "peek":
      return handlePeek(positional, flags, jsonMode);
    case "active":
      return handleActive(flags, jsonMode);
    case "spawn":
      return handleSpawn(flags, jsonMode);
    default:
      exitWithError(
        `Unknown session command: ${command || "(none)"}. Available: list, history, context, peek, active, spawn`,
        jsonMode,
      );
  }
}

// Re-export VALID_SESSION_TYPES for any consumer (e.g., help text generators)
// that previously imported it from this module.
export { VALID_SESSION_TYPES };
