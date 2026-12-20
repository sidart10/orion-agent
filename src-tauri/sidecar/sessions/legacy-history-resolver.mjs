/**
 * Resolve the durable seed for one recognized legacy conversation.
 *
 * The active profile is derived only from ORION_DB_PATH. No profile or UID
 * directory is enumerated. Exact legacy session identity wins; the older
 * newest-transcript compatibility behavior intentionally does not exist at
 * this release-critical seam.
 *
 * @module sessions/legacy-history-resolver
 */

import { createHash } from "node:crypto";
import {
  lstatSync,
  opendirSync,
  realpathSync,
} from "node:fs";
import {
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { readLegacyTranscriptSnapshotAtExactPath } from "./legacy-transcript-reader.mjs";

const SAFE_ID = /^[a-zA-Z0-9_-]{1,200}$/;
const DEFAULT_MAX_TURNS = 20;
const MAX_CONTENT_CODE_POINTS = 1501;
const MAX_TOOLS_PER_TURN = 64;
const MAX_TOOL_NAME_CHARS = 200;
const MAX_PROJECT_ENTRIES = 256;
const MAX_EXACT_CANDIDATES = 16;
const MAX_TRANSCRIPT_BYTES = 16 * 1024 * 1024;
const MAX_CUMULATIVE_CANDIDATE_BYTES = 32 * 1024 * 1024;
const UNICODE_WHITE_SPACE = /^\p{White_Space}$/u;
const durableHistoryResolutions = new WeakMap();

const ERROR_MESSAGES = Object.freeze({
  LEGACY_HISTORY_AMBIGUOUS: "Legacy conversation history is ambiguous",
  LEGACY_HISTORY_UNAVAILABLE: "Legacy conversation history is unavailable",
  LEGACY_HISTORY_INVALID_INPUT: "Legacy conversation history identity is invalid",
  LEGACY_HISTORY_IO: "Legacy conversation history could not be read safely",
  LEGACY_HISTORY_UNSAFE_PATH: "Legacy conversation history path is unsafe",
  LEGACY_HISTORY_LIMIT_EXCEEDED: "Legacy conversation history exceeds a safety limit",
});

export class LegacyHistoryError extends Error {
  constructor(code) {
    super(ERROR_MESSAGES[code] ?? "Legacy conversation history resolution failed");
    this.name = "LegacyHistoryError";
    this.code = code;
  }
}

export function isLegacyHistoryError(error) {
  return (
    typeof error?.code === "string" &&
    error.code.startsWith("LEGACY_HISTORY_")
  );
}

/**
 * Return true only for the exact immutable receipt minted by this module.
 * Structural copies are intentionally not trusted at the host boundary.
 *
 * @param {unknown} value
 * @param {{conversationId: string, legacySdkSessionId: string|null}} [identity]
 * @returns {boolean}
 */
export function isDurableLegacyHistoryResolution(value, identity) {
  if (
    value === null ||
    (typeof value !== "object" && typeof value !== "function")
  ) {
    return false;
  }
  const metadata = durableHistoryResolutions.get(value);
  if (!metadata || metadata.consumed) return false;
  if (identity === undefined) return true;
  return (
    metadata.conversationId === identity?.conversationId &&
    metadata.legacySdkSessionId === identity?.legacySdkSessionId
  );
}

/**
 * Claim one resolver-minted receipt for the exact conversation identity.
 * Wrong identities and structural copies do not consume the genuine receipt;
 * successful claims are intentionally one-shot at the fresh-host boundary.
 *
 * @param {unknown} value
 * @param {{conversationId: string, legacySdkSessionId: string|null}} identity
 * @returns {object|null}
 */
export function consumeDurableLegacyHistoryResolution(value, identity) {
  if (!isDurableLegacyHistoryResolution(value, identity)) return null;
  const metadata = durableHistoryResolutions.get(value);
  metadata.consumed = true;
  return value;
}

/**
 * Classify the legacy-history identity carried by a runtime options bag.
 * A persisted legacy stamp is authoritative even when the old SDK id is no
 * longer present. Otherwise only an SDK id distinct from the Pi runtime id
 * is legacy evidence; an equal id is a cleaned pure-Pi identity.
 *
 * @param {{
 *   runtimeKind?: string|null,
 *   runtimeSessionId?: string|null,
 *   legacySdkSessionId?: string|null,
 *   sessionId?: string|null,
 * }} options
 * @returns {{ recognized: boolean, legacySdkSessionId: string|null }}
 */
export function classifyLegacyHistoryIdentity(options = {}) {
  const runtimeSessionId =
    typeof options.runtimeSessionId === "string" && options.runtimeSessionId
      ? options.runtimeSessionId
      : null;
  const explicitLegacyId =
    typeof options.legacySdkSessionId === "string" &&
    options.legacySdkSessionId &&
    options.legacySdkSessionId !== runtimeSessionId
      ? options.legacySdkSessionId
      : null;
  const wireLegacyId =
    typeof options.sessionId === "string" &&
    options.sessionId &&
    options.sessionId !== runtimeSessionId
      ? options.sessionId
      : null;
  const legacySdkSessionId = explicitLegacyId ?? wireLegacyId;
  return Object.freeze({
    recognized: options.runtimeKind === "legacy" || legacySdkSessionId !== null,
    legacySdkSessionId,
  });
}

function fail(code) {
  throw new LegacyHistoryError(code);
}

function normalizeMaxTurns(value) {
  if (!Number.isInteger(value) || value <= 0) return DEFAULT_MAX_TURNS;
  return Math.min(value, DEFAULT_MAX_TURNS);
}

function trimmedCodePoints(value) {
  const codePoints = Array.from(value);
  let start = 0;
  let end = codePoints.length;
  const isBoundaryWhitespace = (character) =>
    character === "\ufeff" || UNICODE_WHITE_SPACE.test(character);
  while (start < end && isBoundaryWhitespace(codePoints[start])) start += 1;
  while (end > start && isBoundaryWhitespace(codePoints[end - 1])) end -= 1;
  return codePoints.slice(start, end);
}

function normalizeBoundedContent(value) {
  return trimmedCodePoints(value).slice(0, MAX_CONTENT_CODE_POINTS).join("");
}

function isMissingPathError(error) {
  return error?.code === "ENOENT" || error?.code === "ENOTDIR";
}

function isContained(root, target) {
  const rel = relative(root, target);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  );
}

function inspectDirectory(path, allowedRoot = null, { missingOk = false } = {}) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if (missingOk && isMissingPathError(error)) return null;
    fail("LEGACY_HISTORY_IO");
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    fail("LEGACY_HISTORY_UNSAFE_PATH");
  }
  let real;
  try {
    real = realpathSync(path);
  } catch {
    fail("LEGACY_HISTORY_IO");
  }
  if (allowedRoot && !isContained(allowedRoot, real)) {
    fail("LEGACY_HISTORY_UNSAFE_PATH");
  }
  return real;
}

function activeRoots(dbPath, appDataDir) {
  const roots = [];
  const seen = new Set();
  const profileRoot =
    typeof dbPath === "string" && dbPath.length > 0 ? dirname(dbPath) : null;

  for (const candidate of [
    profileRoot ? { sourceKind: "profile-jsonl", root: profileRoot } : null,
    typeof appDataDir === "string" && appDataDir.length > 0
      ? { sourceKind: "device-jsonl", root: appDataDir }
      : null,
  ]) {
    if (!candidate) continue;
    const lexicalRoot = resolve(candidate.root);
    const realRoot = inspectDirectory(lexicalRoot, null, { missingOk: true });
    if (!realRoot || seen.has(realRoot)) continue;
    seen.add(realRoot);
    roots.push({ ...candidate, root: realRoot });
  }
  return roots;
}

function findExactCandidates(
  root,
  sourceKind,
  conversationId,
  legacySdkSessionId,
  budget,
) {
  const sdkSessionsRoot = inspectDirectory(join(root, "sdk-sessions"), root, {
    missingOk: true,
  });
  if (!sdkSessionsRoot) return [];
  const conversationRoot = inspectDirectory(
    join(sdkSessionsRoot, conversationId),
    root,
    { missingOk: true },
  );
  if (!conversationRoot) return [];
  const projectsRoot = inspectDirectory(
    join(conversationRoot, "projects"),
    root,
    { missingOk: true },
  );
  if (!projectsRoot) return [];
  let projectsDir;
  try {
    projectsDir = opendirSync(projectsRoot);
  } catch (error) {
    if (isMissingPathError(error)) return [];
    fail("LEGACY_HISTORY_IO");
  }

  const filename = `${legacySdkSessionId}.jsonl`;
  const matches = [];
  try {
    let projectDir;
    while ((projectDir = projectsDir.readSync()) !== null) {
      budget.projectEntries += 1;
      if (budget.projectEntries > MAX_PROJECT_ENTRIES) {
        fail("LEGACY_HISTORY_LIMIT_EXCEEDED");
      }
      if (projectDir.isSymbolicLink()) fail("LEGACY_HISTORY_UNSAFE_PATH");
      if (!projectDir.isDirectory()) continue;
      const projectRoot = inspectDirectory(
        join(projectsRoot, projectDir.name),
        root,
      );
      const path = join(projectRoot, filename);
      let stat;
      try {
        stat = lstatSync(path);
      } catch (error) {
        if (isMissingPathError(error)) continue;
        fail("LEGACY_HISTORY_IO");
      }
      if (stat.isSymbolicLink() || !stat.isFile()) {
        fail("LEGACY_HISTORY_UNSAFE_PATH");
      }
      if (stat.size > MAX_TRANSCRIPT_BYTES) {
        fail("LEGACY_HISTORY_LIMIT_EXCEEDED");
      }
      if (stat.size === 0) continue;
      matches.push({ path, root, projectRoot, sourceKind });
      budget.exactCandidates += 1;
      if (budget.exactCandidates > MAX_EXACT_CANDIDATES) {
        fail("LEGACY_HISTORY_LIMIT_EXCEEDED");
      }
    }
  } catch (error) {
    if (isLegacyHistoryError(error)) throw error;
    if (isMissingPathError(error)) return [];
    fail("LEGACY_HISTORY_IO");
  } finally {
    try {
      projectsDir.closeSync();
    } catch {
      /* read-only directory descriptor cleanup */
    }
  }
  matches.sort((left, right) => left.path.localeCompare(right.path));
  return matches;
}

function readCandidateSnapshot(candidate, maxTurns, maxBytes) {
  try {
    return readLegacyTranscriptSnapshotAtExactPath({
      path: candidate.path,
      maxTurns,
      maxBytes,
      allowedRoots: [candidate.root, candidate.projectRoot],
    });
  } catch (error) {
    if (error?.code === "LEGACY_TRANSCRIPT_UNSAFE_PATH") {
      fail("LEGACY_HISTORY_UNSAFE_PATH");
    }
    if (error?.code === "LEGACY_TRANSCRIPT_LIMIT_EXCEEDED") {
      fail("LEGACY_HISTORY_LIMIT_EXCEEDED");
    }
    if (error?.code === "LEGACY_TRANSCRIPT_UNAVAILABLE") {
      return null;
    }
    fail("LEGACY_HISTORY_IO");
  }
}

function validateOptionalIdentity(value) {
  return value === null || (typeof value === "string" && value.length > 0);
}

/**
 * Validate the synchronous, query-bound authority receipt minted by Rust.
 * This function deliberately performs no filesystem access and no mutation:
 * callers can reject malformed query authority before inspecting any profile
 * roots, and sdk-runner can adopt the path only after every field agrees.
 */
function validateAuthorityEnvelope(
  fallback,
  {
    conversationId,
    sessionId,
    runtimeKind,
    runtimeSessionId,
    queryLegacySdkSessionId,
    dbPath,
  },
) {
  if (
    !fallback ||
    typeof fallback !== "object" ||
    fallback.identityStatus !== "authoritative" ||
    fallback.conversationId !== conversationId ||
    typeof dbPath !== "string" ||
    !isAbsolute(dbPath) ||
    typeof fallback.databasePath !== "string" ||
    !isAbsolute(fallback.databasePath) ||
    resolve(fallback.databasePath) !== resolve(dbPath)
  ) {
    fail("LEGACY_HISTORY_UNSAFE_PATH");
  }

  if (
    !["unknown", "legacy", "pi"].includes(fallback.runtimeKind) ||
    !validateOptionalIdentity(fallback.sdkSessionId) ||
    !validateOptionalIdentity(fallback.sessionId) ||
    !validateOptionalIdentity(fallback.runtimeSessionId) ||
    !validateOptionalIdentity(fallback.legacySdkSessionId)
  ) {
    fail("LEGACY_HISTORY_UNSAFE_PATH");
  }

  const canonicalSessionId =
    fallback.runtimeSessionId ?? fallback.sdkSessionId ?? null;
  if (
    fallback.sessionId !== canonicalSessionId ||
    (runtimeKind ?? "unknown") !== fallback.runtimeKind ||
    (sessionId ?? null) !== fallback.sessionId ||
    (runtimeSessionId ?? null) !== fallback.runtimeSessionId ||
    (queryLegacySdkSessionId ?? null) !== fallback.legacySdkSessionId
  ) {
    fail("LEGACY_HISTORY_UNSAFE_PATH");
  }

  return resolve(fallback.databasePath);
}

/**
 * Adopt the Rust-attested active database path at query ingress.
 *
 * Validation is synchronous and mutation is last, so a malformed query can
 * neither inherit a prior profile nor poison a later query. Non-legacy/fresh
 * queries carry no fallback and intentionally leave the process default alone.
 *
 * @param {object|null|undefined} options
 * @param {Record<string, string|undefined>} env
 * @returns {string|null}
 */
export function adoptQueryProfileAuthority(options = {}, env = process.env) {
  const queryOptions = options && typeof options === "object" ? options : {};
  const fallback = queryOptions.legacyHistoryFallback ?? null;
  const legacyIdentity = classifyLegacyHistoryIdentity(queryOptions);

  if (!fallback && !legacyIdentity.recognized) {
    return null;
  }
  if (!fallback) {
    fail("LEGACY_HISTORY_UNSAFE_PATH");
  }

  const databasePath = validateAuthorityEnvelope(fallback, {
    conversationId: queryOptions.conversationId,
    sessionId: queryOptions.sessionId,
    runtimeKind: queryOptions.runtimeKind,
    runtimeSessionId: queryOptions.runtimeSessionId,
    queryLegacySdkSessionId: queryOptions.legacySdkSessionId,
    dbPath: fallback.databasePath,
  });
  env.ORION_DB_PATH = databasePath;
  return databasePath;
}

function validateDatabaseFallback(
  fallback,
  {
    conversationId,
    sessionId,
    runtimeKind,
    runtimeSessionId,
    legacySdkSessionId,
    queryLegacySdkSessionId,
    dbPath,
    maxTurns,
  },
) {
  validateAuthorityEnvelope(fallback, {
    conversationId,
    sessionId,
    runtimeKind,
    runtimeSessionId,
    queryLegacySdkSessionId,
    dbPath,
  });
  const fallbackIdentity = classifyLegacyHistoryIdentity(fallback);
  if (
    fallbackIdentity.legacySdkSessionId !== (legacySdkSessionId ?? null)
  ) {
    fail("LEGACY_HISTORY_UNSAFE_PATH");
  }

  if (!Array.isArray(fallback.turns)) {
    fail("LEGACY_HISTORY_UNSAFE_PATH");
  }
  if (fallback.databaseStatus === "unavailable") {
    if (fallback.turns.length !== 0) fail("LEGACY_HISTORY_UNSAFE_PATH");
    return [];
  }
  if (
    fallback.databaseStatus !== "available" ||
    fallback.turns.length === 0
  ) {
    fail("LEGACY_HISTORY_UNSAFE_PATH");
  }
  if (fallback.turns.length > DEFAULT_MAX_TURNS) {
    fail("LEGACY_HISTORY_LIMIT_EXCEEDED");
  }

  const turns = fallback.turns.map((turn) => {
    const contentCodePoints =
      typeof turn?.content === "string"
        ? trimmedCodePoints(turn.content)
        : [];
    if (
      !turn ||
      typeof turn !== "object" ||
      (turn.role !== "user" && turn.role !== "assistant") ||
      typeof turn.content !== "string" ||
      contentCodePoints.length === 0 ||
      contentCodePoints.length > MAX_CONTENT_CODE_POINTS
    ) {
      fail("LEGACY_HISTORY_UNSAFE_PATH");
    }
    return { role: turn.role, content: contentCodePoints.join("") };
  });
  return turns.slice(-maxTurns);
}

function freezeTurns(turns) {
  const boundedTurns = turns.slice(-DEFAULT_MAX_TURNS);
  return Object.freeze(
    boundedTurns
      .map((turn) => {
        const role = turn?.role;
        if (role !== "user" && role !== "assistant") return null;
        const content =
          typeof turn?.content === "string"
            ? normalizeBoundedContent(turn.content)
            : "";
        const tools = Array.isArray(turn?.tools)
          ? turn.tools.slice(0, MAX_TOOLS_PER_TURN).map((tool) => {
              const rawName = typeof tool?.name === "string" ? tool.name.trim() : "";
              return Object.freeze({
                name: rawName.slice(0, MAX_TOOL_NAME_CHARS) || "tool",
                isError: tool?.isError === true,
              });
            })
          : [];
        if (!content && tools.length === 0) return null;
        const frozen = {
          role,
          content,
          ...(tools.length > 0 ? { tools: Object.freeze(tools) } : {}),
        };
        return Object.freeze(frozen);
      })
      .filter(Boolean),
  );
}

function resolvedHistory(turns, sourceKind, identity, aliases = []) {
  const frozenTurns = freezeTurns(turns);
  const evidence = Object.freeze({
    sourceKind,
    turnCount: frozenTurns.length,
    turnsSha256: createHash("sha256")
      .update(JSON.stringify(frozenTurns))
      .digest("hex"),
    aliases: Object.freeze([...aliases]),
  });
  const resolution = Object.freeze({ turns: frozenTurns, evidence });
  durableHistoryResolutions.set(resolution, {
    conversationId: identity.conversationId,
    legacySdkSessionId: identity.legacySdkSessionId,
    consumed: false,
  });
  return resolution;
}

/**
 * @param {{
 *   conversationId: string,
 *   sessionId?: string|null,
 *   runtimeKind?: string|null,
 *   runtimeSessionId?: string|null,
 *   legacySdkSessionId?: string|null,
 *   queryLegacySdkSessionId?: string|null,
 *   dbPath?: string|null,
 *   appDataDir?: string|null,
 *   maxTurns?: number,
 *   databaseFallback?: object|null,
 * }} params
 * @returns {{
 *   turns: ReadonlyArray<object>,
 *   evidence: {
 *     sourceKind: 'profile-jsonl'|'device-jsonl'|'database',
 *     turnCount: number,
 *     turnsSha256: string,
 *     aliases: ReadonlyArray<string>,
 *   },
 * }}
 * @throws {LegacyHistoryError}
 */
export function resolveLegacyConversationHistory({
  conversationId,
  sessionId = null,
  runtimeKind = "unknown",
  runtimeSessionId = null,
  legacySdkSessionId,
  queryLegacySdkSessionId = legacySdkSessionId,
  dbPath = process.env.ORION_DB_PATH,
  appDataDir = process.env.ORION_APP_DATA_DIR,
  maxTurns = DEFAULT_MAX_TURNS,
  databaseFallback = null,
} = {}) {
  if (
    typeof conversationId !== "string" ||
    !SAFE_ID.test(conversationId) ||
    (legacySdkSessionId != null &&
      (typeof legacySdkSessionId !== "string" ||
        !SAFE_ID.test(legacySdkSessionId)))
  ) {
    fail("LEGACY_HISTORY_INVALID_INPUT");
  }

  const boundedMaxTurns = normalizeMaxTurns(maxTurns);
  const resolutionIdentity = Object.freeze({
    conversationId,
    legacySdkSessionId: legacySdkSessionId ?? null,
  });
  // The Rust host owns the active WAL-aware SQLite connection. Validate its
  // authority envelope before even enumerating JSONL roots so a reconnect
  // window cannot let a stale-profile sidecar read an old profile's files.
  const databaseTurns = validateDatabaseFallback(databaseFallback, {
    ...resolutionIdentity,
    sessionId,
    runtimeKind,
    runtimeSessionId,
    queryLegacySdkSessionId,
    dbPath,
    maxTurns: boundedMaxTurns,
  });
  const candidates = [];
  if (legacySdkSessionId != null) {
    const budget = { projectEntries: 0, exactCandidates: 0 };
    for (const { root, sourceKind } of activeRoots(dbPath, appDataDir)) {
      candidates.push(
        ...findExactCandidates(
          root,
          sourceKind,
          conversationId,
          legacySdkSessionId,
          budget,
        ),
      );
    }
  }

  if (candidates.length > 0) {
    const selectedCandidate =
      candidates.find((candidate) => candidate.sourceKind === "profile-jsonl") ??
      candidates[0];
    const snapshots = [];
    let cumulativeBytes = 0;
    let selectedUnavailable = false;
    for (const candidate of candidates) {
      const remainingBytes =
        MAX_CUMULATIVE_CANDIDATE_BYTES - cumulativeBytes;
      const snapshot = readCandidateSnapshot(
        candidate,
        boundedMaxTurns,
        remainingBytes,
      );
      if (!snapshot) {
        if (candidate === selectedCandidate) selectedUnavailable = true;
        continue;
      }
      cumulativeBytes += snapshot.byteLength;
      if (cumulativeBytes > MAX_CUMULATIVE_CANDIDATE_BYTES) {
        fail("LEGACY_HISTORY_LIMIT_EXCEEDED");
      }
      snapshots.push({ candidate, ...snapshot });
    }

    if (
      new Set(snapshots.map((snapshot) => snapshot.bytesSha256)).size > 1
    ) {
      fail("LEGACY_HISTORY_AMBIGUOUS");
    }

    if (!selectedUnavailable) {
      const selected = snapshots.find(
        (snapshot) => snapshot.candidate === selectedCandidate,
      );
      const aliases = [
        ...new Set(
          snapshots
            .filter((snapshot) => snapshot !== selected)
            .map((snapshot) => snapshot.candidate.sourceKind)
            .filter(
              (sourceKind) => sourceKind !== selected?.candidate.sourceKind,
            ),
        ),
      ];
      if (selected?.turns?.length > 0) {
        return resolvedHistory(
          selected.turns,
          selected.candidate.sourceKind,
          resolutionIdentity,
          aliases,
        );
      }
    }
  }

  if (databaseTurns.length > 0) {
    return resolvedHistory(databaseTurns, "database", resolutionIdentity);
  }

  fail("LEGACY_HISTORY_UNAVAILABLE");
}
