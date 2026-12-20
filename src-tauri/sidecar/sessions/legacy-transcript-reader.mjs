/**
 * Legacy Claude transcript parser and compatibility reader.
 *
 * WHY THIS EXISTS. `run-pi-engine.mjs` seeds a converting legacy conversation
 * from `query/conversation-context.mjs` — an Orion-side cache that
 * `cleanupStaleFiles()` unlinks at a 7-day mtime cutoff on every sidecar
 * start. On origin/main that did not matter: a legacy conversation resumed
 * through the Claude SDK's own `{appData}/sdk-sessions/` JSONL at full
 * fidelity, so the cache was an optimization. Under Pi-only EVERY resume goes
 * through the bridge, which made the 7-day cache the ONLY seed input — so a
 * legacy conversation untouched for a week converted to a Pi session with no
 * history at all.
 *
 * This is the same shape as the `cleanupOldSessionDirs` regression fixed in
 * 75045c1a4, and its second half: there the evidence was being DELETED, here
 * the evidence survives on disk but was no longer READ.
 *
 * `sessions/legacy-session-bridge.mjs` records the Claude JSONL as
 * "probe/forensic input only ... NEVER deleted", and 75045c1a4 made that
 * guarantee true by retaining the interactive tier unconditionally. The
 * release-critical, profile-aware selection and DB fallback now live in
 * `legacy-history-resolver.mjs`; this module owns bounded JSONL parsing and a
 * fail-soft compatibility API only.
 *
 * READ-ONLY. This module opens the legacy artifacts and never writes, moves,
 * or unlinks them. Output is the same turn shape the cache produces
 * (`{role, content, tools?}`), so it flows down the EXISTING preamble path
 * (`buildCrossEngineContext` — same rendering, same caps, no new Pi surface).
 *
 * @module sessions/legacy-transcript-reader
 */

import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

/** Same id shape `ensureConfigDir` accepts — blocks traversal and long names. */
const SAFE_CONVERSATION_ID = /^[a-zA-Z0-9_-]{1,200}$/;

/**
 * Only the tail of a transcript can survive the downstream caps, so reads are
 * bounded. A partial leading line is discarded rather than parsed.
 */
const MAX_TAIL_BYTES = 8 * 1024 * 1024;
const MAX_TRANSCRIPT_BYTES = 16 * 1024 * 1024;
const MAX_CONTENT_CODE_POINTS = 1501;
const MAX_TOOLS_PER_TURN = 64;
const MAX_TOOL_NAME_CHARS = 200;
const UNICODE_WHITE_SPACE = /^\p{White_Space}$/u;

/**
 * Turn budget handed downstream. `buildCrossEngineContext` re-caps to
 * `PI_CROSS_ENGINE_CONTEXT_CONTRACT.maxRecentMessages` (20) and truncates
 * content; this bound only keeps the intermediate array small.
 */
const DEFAULT_MAX_TURNS = 20;

function normalizeMaxTurns(value) {
  if (!Number.isInteger(value) || value <= 0) return DEFAULT_MAX_TURNS;
  return Math.min(value, DEFAULT_MAX_TURNS);
}

function normalizeBoundaryContent(value) {
  const codePoints = Array.from(value);
  let start = 0;
  let end = codePoints.length;
  const isBoundaryWhitespace = (character) =>
    character === "\ufeff" || UNICODE_WHITE_SPACE.test(character);
  while (start < end && isBoundaryWhitespace(codePoints[start])) start += 1;
  while (end > start && isBoundaryWhitespace(codePoints[end - 1])) end -= 1;
  return codePoints.slice(start, end).join("");
}

function truncateContent(value) {
  return Array.from(value).slice(0, MAX_CONTENT_CODE_POINTS).join("");
}

function normalizeToolName(value) {
  if (typeof value !== "string") return "tool";
  return value.trim().slice(0, MAX_TOOL_NAME_CHARS) || "tool";
}

/**
 * Locate the Claude JSONL transcript for a conversation.
 *
 * Layout (the Claude SDK writing under `CLAUDE_CONFIG_DIR`, which
 * `query/session-config.mjs::ensureSessionConfigDir` points at the
 * per-conversation dir):
 *
 *   {appData}/sdk-sessions/{conversationId}/projects/{encoded-cwd}/{sdkSessionId}.jsonl
 *
 * A conversation may carry several (one per cwd it ran under, e.g. after a
 * project switch). `legacySdkSessionId` selects the exact one the DB recorded;
 * without it the most recently written file wins. Release-critical resume
 * never uses that fallback; `legacy-history-resolver.mjs` requires an exact
 * identity across the active-profile and device-root layouts.
 *
 * @param {{
 *   conversationId: string,
 *   legacySdkSessionId?: string|null,
 *   appDataDir?: string|null,
 * }} params
 * @returns {string|null} Absolute path, or null when there is no transcript.
 */
export function locateLegacyTranscript({
  conversationId,
  legacySdkSessionId = null,
  appDataDir = process.env.ORION_APP_DATA_DIR,
} = {}) {
  if (!appDataDir || typeof conversationId !== "string") return null;
  if (!SAFE_CONVERSATION_ID.test(conversationId)) return null;

  const projectsRoot = join(appDataDir, "sdk-sessions", conversationId, "projects");
  if (!existsSync(projectsRoot)) return null;

  const candidates = [];
  let projectDirs;
  try {
    projectDirs = readdirSync(projectsRoot);
  } catch {
    return null;
  }
  for (const projectDir of projectDirs) {
    const dir = join(projectsRoot, projectDir);
    let files;
    try {
      if (!statSync(dir).isDirectory()) continue;
      files = readdirSync(dir);
    } catch {
      continue;
    }
    for (const file of files) {
      if (!file.endsWith(".jsonl")) continue;
      const path = join(dir, file);
      try {
        const stat = statSync(path);
        if (!stat.isFile() || stat.size === 0) continue;
        candidates.push({ path, file, mtimeMs: stat.mtimeMs });
      } catch {
        // Unreadable candidate — the next one may still serve.
      }
    }
  }
  if (candidates.length === 0) return null;

  if (typeof legacySdkSessionId === "string" && legacySdkSessionId) {
    const exact = candidates.find((c) => c.file === `${legacySdkSessionId}.jsonl`);
    if (exact) return exact.path;
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates[0].path;
}

function isMissingPathError(error) {
  return error?.code === "ENOENT" || error?.code === "ENOTDIR";
}

function transcriptFailure(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function isContained(root, target) {
  const rel = relative(root, target);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  );
}

function sameFileIdentity(left, right) {
  return left?.dev === right?.dev && left?.ino === right?.ino;
}

function sameStableSnapshot(left, right) {
  return (
    sameFileIdentity(left, right) &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs
  );
}

function optionalOpenFlag(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function inspectTranscriptPathBeforeOpen(path, allowedRoots, boundedBytes) {
  let pathStat;
  try {
    pathStat = lstatSync(path, { bigint: true });
  } catch (error) {
    if (isMissingPathError(error)) return null;
    transcriptFailure(
      "LEGACY_TRANSCRIPT_IO",
      "Legacy transcript path could not be inspected",
    );
  }
  if (pathStat.isSymbolicLink() || !pathStat.isFile()) {
    transcriptFailure(
      "LEGACY_TRANSCRIPT_UNSAFE_PATH",
      "Legacy transcript path is unsafe",
    );
  }
  if (typeof pathStat.nlink !== "bigint" || pathStat.nlink < 0n) {
    transcriptFailure(
      "LEGACY_TRANSCRIPT_UNSAFE_PATH",
      "Legacy transcript path metadata is unsafe",
    );
  }
  if (pathStat.nlink === 0n) return null;
  if (typeof pathStat.size !== "bigint" || pathStat.size < 0n) {
    transcriptFailure(
      "LEGACY_TRANSCRIPT_UNSAFE_PATH",
      "Legacy transcript path metadata is unsafe",
    );
  }
  if (pathStat.size > BigInt(boundedBytes)) {
    transcriptFailure(
      "LEGACY_TRANSCRIPT_LIMIT_EXCEEDED",
      "Legacy transcript exceeds the read limit",
    );
  }

  let realPath;
  try {
    realPath = realpathSync(path);
  } catch (error) {
    if (isMissingPathError(error)) return null;
    transcriptFailure(
      "LEGACY_TRANSCRIPT_IO",
      "Legacy transcript path could not be resolved",
    );
  }
  for (const root of allowedRoots) {
    if (!isContained(root, realPath)) {
      transcriptFailure(
        "LEGACY_TRANSCRIPT_UNSAFE_PATH",
        "Legacy transcript path escapes its allowed root",
      );
    }
  }
  return pathStat;
}

function tailText(bytes) {
  if (bytes.length <= MAX_TAIL_BYTES) return bytes.toString("utf8");
  const text = bytes.subarray(bytes.length - MAX_TAIL_BYTES).toString("utf8");
  const firstNewline = text.indexOf("\n");
  return firstNewline === -1 ? "" : text.slice(firstNewline + 1);
}

/**
 * Validate that the pathname still names the descriptor's regular file.
 * A vanished pathname is an unavailable candidate (the resolver may use its
 * bounded DB fallback); replacement, symlink, or containment drift is unsafe.
 *
 * @returns {object|null}
 */
function validateDescriptorPath(path, descriptorStat, allowedRoots) {
  let pathStat;
  try {
    pathStat = lstatSync(path, { bigint: true });
  } catch (error) {
    if (isMissingPathError(error)) return null;
    transcriptFailure(
      "LEGACY_TRANSCRIPT_IO",
      "Legacy transcript path could not be inspected",
    );
  }
  if (pathStat.isSymbolicLink() || !pathStat.isFile()) {
    transcriptFailure(
      "LEGACY_TRANSCRIPT_UNSAFE_PATH",
      "Legacy transcript path is unsafe",
    );
  }
  if (!sameFileIdentity(descriptorStat, pathStat)) {
    transcriptFailure(
      "LEGACY_TRANSCRIPT_UNSAFE_PATH",
      "Legacy transcript path changed during inspection",
    );
  }

  let realPath;
  try {
    realPath = realpathSync(path);
  } catch (error) {
    if (isMissingPathError(error)) return null;
    transcriptFailure(
      "LEGACY_TRANSCRIPT_IO",
      "Legacy transcript path could not be resolved",
    );
  }
  for (const root of allowedRoots) {
    if (!isContained(root, realPath)) {
      transcriptFailure(
        "LEGACY_TRANSCRIPT_UNSAFE_PATH",
        "Legacy transcript path escapes its allowed root",
      );
    }
  }
  return pathStat;
}

/**
 * Pull the conversation-bearing parts out of one JSONL entry.
 *
 * `message.content` is either a plain string or an array of blocks. Only
 * `text` is conversation content: `thinking` is internal reasoning, `tool_use`
 * becomes a tool summary (the shape `buildCrossEngineContext` already
 * renders), and `tool_result` resolves an earlier `tool_use`'s status.
 *
 * @param {object} entry
 * @returns {{text: string, toolUses: Array<{id: string|null, name: string}>,
 *   toolResults: Array<{id: string|null, isError: boolean}>}|null}
 */
function extractEntryParts(entry) {
  const content = entry?.message?.content;
  if (typeof content === "string") {
    return { text: content, toolUses: [], toolResults: [] };
  }
  if (!Array.isArray(content)) return null;

  let text = "";
  const toolUses = [];
  const toolResults = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") {
      text = text ? `${text}\n${block.text}` : block.text;
    } else if (block.type === "tool_use") {
      toolUses.push({
        id: typeof block.id === "string" ? block.id : null,
        name: typeof block.name === "string" ? block.name : "tool",
      });
    } else if (block.type === "tool_result") {
      toolResults.push({
        id: typeof block.tool_use_id === "string" ? block.tool_use_id : null,
        isError: block.is_error === true,
      });
    }
  }
  return { text, toolUses, toolResults };
}

/**
 * Parse a Claude JSONL transcript into cross-engine context turns.
 *
 * Excluded, deliberately:
 *  - non-conversation record types (`queue-operation`, `progress`,
 *    `attachment`, `file-history-snapshot`, `last-prompt`, ...);
 *  - `isSidechain` entries — subagent traffic, not this conversation;
 *  - `isMeta` entries — system-injected context blobs (routinely tens of KB),
 *    never something the user said;
 *  - `thinking` blocks — internal reasoning.
 *
 * A `user` record carrying only `tool_result` blocks is a tool round-trip, not
 * a user turn, so consecutive assistant work coalesces into one turn.
 *
 * @param {string} text Raw JSONL (possibly a tail slice).
 * @param {number} maxTurns
 * @returns {Array<{role: 'user'|'assistant', content: string,
 *   tools?: Array<{name: string, isError: boolean}>}>}
 */
export function parseLegacyTranscript(text, maxTurns = DEFAULT_MAX_TURNS) {
  const boundedMaxTurns = normalizeMaxTurns(maxTurns);
  const turns = [];
  /** tool_use id → the emitted tool record, so a later result can flag it. */
  const toolsById = new Map();

  for (const line of text.split("\n")) {
    if (!line) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // Corrupt/partial line — the rest of the file is still usable.
    }
    const role = entry?.type;
    if (role !== "user" && role !== "assistant") continue;
    if (entry.isSidechain === true || entry.isMeta === true) continue;

    const parts = extractEntryParts(entry);
    if (!parts) continue;

    for (const result of parts.toolResults) {
      if (result.isError && result.id && toolsById.has(result.id)) {
        toolsById.get(result.id).isError = true;
      }
    }

    const trimmed = normalizeBoundaryContent(parts.text);
    if (!trimmed && parts.toolUses.length === 0) continue;

    const last = turns.length > 0 ? turns[turns.length - 1] : null;
    let turn = last && last.role === role ? last : null;
    if (!turn) {
      turn = { role, content: "" };
      turns.push(turn);
    }
    if (trimmed) {
      turn.content = truncateContent(
        turn.content ? `${turn.content}\n${trimmed}` : trimmed,
      );
    }
    for (const use of parts.toolUses) {
      if (!turn.tools) turn.tools = [];
      if (turn.tools.length >= MAX_TOOLS_PER_TURN) continue;
      const record = { name: normalizeToolName(use.name), isError: false };
      turn.tools.push(record);
      if (use.id) toolsById.set(use.id, record);
    }
  }

  return turns.length > boundedMaxTurns ? turns.slice(-boundedMaxTurns) : turns;
}

/**
 * Open and consume one immutable descriptor snapshot. The pathname is never
 * reopened: raw-byte hashing and bounded-tail parsing both use this fd.
 *
 * `null` means the exact candidate vanished before/during validation. Unsafe
 * replacement and mutation remain typed failures; callers must not substitute
 * another transcript identity.
 *
 * @param {{
 *   path: string,
 *   maxTurns?: number,
 *   maxBytes?: number,
 *   allowedRoots?: Array<string>,
 * }} params
 * @returns {{
 *   turns: Array<{role: 'user'|'assistant', content: string,
 *     tools?: Array<{name: string, isError: boolean}>}>|null,
 *   bytesSha256: string,
 *   byteLength: number,
 * }|null}
 */
export function readLegacyTranscriptSnapshotAtExactPath({
  path,
  maxTurns = DEFAULT_MAX_TURNS,
  maxBytes = MAX_TRANSCRIPT_BYTES,
  allowedRoots = [],
} = {}) {
  if (typeof path !== "string" || path.length === 0) {
    throw new TypeError(
      "readLegacyTranscriptSnapshotAtExactPath requires a path",
    );
  }
  const boundedBytes = Math.min(
    MAX_TRANSCRIPT_BYTES,
    Number.isSafeInteger(maxBytes) && maxBytes >= 0
      ? maxBytes
      : MAX_TRANSCRIPT_BYTES,
  );
  const normalizedRoots = Array.isArray(allowedRoots)
    ? allowedRoots
        .filter((root) => typeof root === "string" && root.length > 0)
        .map((root) => resolve(root))
    : [];

  const noFollow = optionalOpenFlag(constants.O_NOFOLLOW);
  const nonBlock = optionalOpenFlag(constants.O_NONBLOCK);
  // Secure open flags prevent symlink/FIFO hazards where the host supports
  // them, but they do not bind the descriptor to the exact file that was
  // enumerated. Always retain a BigInt metadata snapshot and compare it to the
  // opened descriptor before allocating or reading bytes.
  const preflight = inspectTranscriptPathBeforeOpen(
    path,
    normalizedRoots,
    boundedBytes,
  );
  if (!preflight) return null;

  let fd;
  try {
    try {
      fd = openSync(path, constants.O_RDONLY | noFollow | nonBlock);
    } catch (error) {
      if (isMissingPathError(error)) return null;
      if (error?.code === "ELOOP" || error?.code === "EMLINK") {
        transcriptFailure(
          "LEGACY_TRANSCRIPT_UNSAFE_PATH",
          "Legacy transcript path is unsafe",
        );
      }
      transcriptFailure(
        "LEGACY_TRANSCRIPT_IO",
        "Legacy transcript could not be opened safely",
      );
    }

    let before;
    try {
      before = fstatSync(fd, { bigint: true });
    } catch {
      transcriptFailure(
        "LEGACY_TRANSCRIPT_IO",
        "Legacy transcript descriptor could not be inspected",
      );
    }
    if (!before.isFile()) {
      transcriptFailure(
        "LEGACY_TRANSCRIPT_UNSAFE_PATH",
        "Legacy transcript descriptor is not a regular file",
      );
    }
    if (
      typeof before.size !== "bigint" ||
      before.size < 0n ||
      before.size > BigInt(boundedBytes)
    ) {
      transcriptFailure(
        "LEGACY_TRANSCRIPT_LIMIT_EXCEEDED",
        "Legacy transcript exceeds the read limit",
      );
    }
    if (typeof before.nlink !== "bigint" || before.nlink < 0n) {
      transcriptFailure(
        "LEGACY_TRANSCRIPT_UNSAFE_PATH",
        "Legacy transcript descriptor metadata is unsafe",
      );
    }
    if (before.nlink === 0n) return null;
    if (!sameStableSnapshot(preflight, before)) {
      transcriptFailure(
        "LEGACY_TRANSCRIPT_UNSAFE_PATH",
        "Legacy transcript changed before it was opened",
      );
    }
    const initialPathStat = validateDescriptorPath(
      path,
      before,
      normalizedRoots,
    );
    if (!initialPathStat) return null;
    if (!sameStableSnapshot(before, initialPathStat)) {
      if (initialPathStat.size > BigInt(boundedBytes)) {
        transcriptFailure(
          "LEGACY_TRANSCRIPT_LIMIT_EXCEEDED",
          "Legacy transcript exceeds the read limit",
        );
      }
      transcriptFailure(
        "LEGACY_TRANSCRIPT_UNSAFE_PATH",
        "Legacy transcript changed during inspection",
      );
    }

    const beforeSize = Number(before.size);
    const bytes = Buffer.alloc(beforeSize);
    let offset = 0;
    while (offset < bytes.length) {
      let count;
      try {
        count = readSync(fd, bytes, offset, bytes.length - offset, null);
      } catch {
        transcriptFailure(
          "LEGACY_TRANSCRIPT_IO",
          "Legacy transcript descriptor could not be read",
        );
      }
      if (count === 0) break;
      offset += count;
      if (offset > boundedBytes) {
        transcriptFailure(
          "LEGACY_TRANSCRIPT_LIMIT_EXCEEDED",
          "Legacy transcript exceeds the read limit",
        );
      }
    }

    const extra = Buffer.allocUnsafe(1);
    let extraCount;
    try {
      extraCount = readSync(fd, extra, 0, 1, null);
    } catch {
      transcriptFailure(
        "LEGACY_TRANSCRIPT_IO",
        "Legacy transcript descriptor could not be read",
      );
    }
    if (extraCount > 0) {
      if (offset + extraCount > boundedBytes) {
        transcriptFailure(
          "LEGACY_TRANSCRIPT_LIMIT_EXCEEDED",
          "Legacy transcript exceeds the read limit",
        );
      }
      transcriptFailure(
        "LEGACY_TRANSCRIPT_UNSAFE_PATH",
        "Legacy transcript changed while it was read",
      );
    }

    let after;
    try {
      after = fstatSync(fd, { bigint: true });
    } catch {
      transcriptFailure(
        "LEGACY_TRANSCRIPT_IO",
        "Legacy transcript descriptor could not be re-inspected",
      );
    }
    if (after.size > BigInt(boundedBytes)) {
      transcriptFailure(
        "LEGACY_TRANSCRIPT_LIMIT_EXCEEDED",
        "Legacy transcript exceeds the read limit",
      );
    }
    if (after.nlink === 0n) return null;
    if (offset !== beforeSize || !sameStableSnapshot(before, after)) {
      transcriptFailure(
        "LEGACY_TRANSCRIPT_UNSAFE_PATH",
        "Legacy transcript changed while it was read",
      );
    }
    const finalPathStat = validateDescriptorPath(path, after, normalizedRoots);
    if (!finalPathStat) return null;
    if (!sameStableSnapshot(after, finalPathStat)) {
      if (finalPathStat.size > BigInt(boundedBytes)) {
        transcriptFailure(
          "LEGACY_TRANSCRIPT_LIMIT_EXCEEDED",
          "Legacy transcript exceeds the read limit",
        );
      }
      transcriptFailure(
        "LEGACY_TRANSCRIPT_UNSAFE_PATH",
        "Legacy transcript changed during inspection",
      );
    }

    const turns = parseLegacyTranscript(tailText(bytes), maxTurns);
    return {
      turns: turns.length > 0 ? turns : null,
      bytesSha256: createHash("sha256").update(bytes).digest("hex"),
      byteLength: bytes.length,
    };
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* read-only descriptor cleanup */
      }
    }
  }
}

/**
 * Compatibility shape for callers that need only parsed turns. It uses the
 * same descriptor snapshot as release resolution and never reopens the path.
 *
 * @param {{ path: string, maxTurns?: number }} params
 * @returns {Array<{role: 'user'|'assistant', content: string,
 *   tools?: Array<{name: string, isError: boolean}>}>|null}
 */
export function readLegacyTranscriptAtExactPath(params = {}) {
  return readLegacyTranscriptSnapshotAtExactPath(params)?.turns ?? null;
}

/**
 * Read a conversation's legacy Claude transcript as cross-engine context turns.
 *
 * Read-only and fail-soft for compatibility callers. Recognized legacy
 * conversion must use `resolveLegacyConversationHistory`, whose typed
 * missing/ambiguous failures deliberately block a blank conversion.
 *
 * @param {{
 *   conversationId: string,
 *   legacySdkSessionId?: string|null,
 *   appDataDir?: string|null,
 *   maxTurns?: number,
 * }} params
 * @returns {Array<{role: 'user'|'assistant', content: string,
 *   tools?: Array<{name: string, isError: boolean}>}>|null}
 *   Turns, or null when there is no readable transcript.
 */
export function readLegacyTranscript({
  conversationId,
  legacySdkSessionId = null,
  appDataDir = process.env.ORION_APP_DATA_DIR,
  maxTurns = DEFAULT_MAX_TURNS,
} = {}) {
  try {
    const path = locateLegacyTranscript({ conversationId, legacySdkSessionId, appDataDir });
    if (!path) return null;
    return readLegacyTranscriptAtExactPath({ path, maxTurns });
  } catch {
    return null;
  }
}
