/**
 * Continuity Schema (IMPL-001)
 *
 * Defines the harness-grade continuity record shape and the `normalize()` function
 * that produces a valid record from arbitrary input. The schema is permissive:
 * validates shape, drops malformed entries, caps strings, caps arrays, and trims
 * the total serialized size by removing the OLDEST history entries first.
 *
 * No I/O. No mutation of caller-owned input. Pure data-shape work.
 */

// ---------------------------------------------------------------------------
// Caps (exported so tests and store can reason about size)
// ---------------------------------------------------------------------------

export const SCHEMA_VERSION = 1;

/** Cap for short string fields (objective, IDs, paths, summaries). */
export const CAP_STRING = 200;
/** Cap for longer-body fields (decision text, summary body, recent exchange content). */
export const CAP_BODY = 4000;

/** Cap on the number of entries in each array. Trim oldest first on overflow. */
export const CAP_USER_DIRECTIVES = 16;
export const CAP_SOURCE_OF_TRUTH = 16;
export const CAP_DECISIONS = 32;
export const CAP_FILES_TOUCHED = 64;
export const CAP_ARTIFACTS = 32;
export const CAP_PENDING_ACTIONS = 32;
export const CAP_OPEN_QUESTIONS = 16;
export const CAP_VERIFICATION = 32;
export const CAP_COMPACT_SUMMARIES = 8;
export const CAP_RECENT_EXCHANGE = 16;
/**
 * IMPL-007: lifecycle-evidence cap (compactEvents[]). Compaction events fire
 * often (Pi `compaction_start` / `compaction_end` per turn that triggers it),
 * so the cap is larger than CAP_COMPACT_SUMMARIES which holds summary-bearing
 * entries.
 */
export const CAP_COMPACT_EVENTS = 32;

/** Cap on total serialized record size in bytes. Overflow trims oldest history. */
export const CAP_TOTAL_BYTES = 256 * 1024; // 256 KB

const VALID_ENGINES = new Set(['claude', 'pi']);
const VALID_FILE_OPS = new Set(['read', 'write', 'edit']);
const VALID_ARTIFACT_KINDS = new Set(['mockup', 'doc', 'code', 'test', 'run-output']);
const VALID_ARTIFACT_STATUS = new Set(['draft', 'locked', 'verified']);
const VALID_DECISION_SOURCES = new Set(['user', 'assistant', 'compact', 'system']);
const VALID_ACTION_OWNERS = new Set(['user', 'agent', 'system']);
const VALID_ACTION_STATUSES = new Set(['pending', 'in_progress', 'blocked', 'done']);
const VALID_VERIFICATION_STATUSES = new Set(['passed', 'failed', 'not_run']);
// 'unknown' is accepted (IMPL-003): PostCompact payloads may arrive without a
// `trigger` field, and we want to PRESERVE that fidelity instead of silently
// rebranding it as 'auto'. recordCompactSummary() normalizes missing/invalid
// triggers to 'unknown' before persistence so coerceCompactSummary keeps it.
const VALID_COMPACT_TRIGGERS = new Set(['manual', 'auto', 'provider', 'unknown']);
const VALID_TURN_ROLES = new Set(['user', 'assistant', 'tool', 'system']);
// IMPL-007: phase values for compactEvents[] lifecycle entries.
const VALID_COMPACT_EVENT_PHASES = new Set(['start', 'end']);

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Returns a canonical empty continuity record.
 *
 * @param {string|null} [conversationId]
 * @returns {object}
 */
export function emptyRecord(conversationId = null) {
  const now = new Date().toISOString();
  return {
    schemaVersion: SCHEMA_VERSION,
    conversationId: typeof conversationId === 'string' && conversationId ? conversationId : null,
    sdkSessionId: null,
    createdAt: now,
    updatedAt: now,
    engines: [],
    currentObjective: null,
    userDirectives: [],
    sourceOfTruth: [],
    decisions: [],
    filesTouched: [],
    artifacts: [],
    pendingActions: [],
    openQuestions: [],
    verification: [],
    compactSummaries: [],
    /**
     * IMPL-007: lifecycle evidence for compaction events that lack a
     * summary body (e.g. Pi `compaction_start` / `compaction_end`). Distinct
     * from `compactSummaries[]` which requires `summary` text. Not rendered
     * by the formatter — kept as observability evidence for post-compact
     * recovery correlation.
     *
     * Entry shape: { phase: 'start'|'end', engine: 'claude'|'pi', trigger?: string, ts: string }
     */
    compactEvents: [],
    recentExchange: [],
  };
}

/**
 * Normalize arbitrary input into a valid continuity record.
 *
 * - Drops malformed entries (silently — these are not user-facing).
 * - Caps strings, caps arrays, caps total serialized bytes.
 * - Trims OLDEST entries first when an array overflows.
 * - Returns a `warnings[]` array describing what was trimmed/dropped.
 *
 * @param {unknown} input
 * @returns {{ record: object, warnings: string[] }}
 */
export function normalize(input) {
  const warnings = [];

  if (input === null || input === undefined || typeof input !== 'object' || Array.isArray(input)) {
    warnings.push('input was not a plain object; returning empty record');
    return { record: emptyRecord(), warnings };
  }

  const src = /** @type {Record<string, unknown>} */ (input);
  const out = emptyRecord(typeof src.conversationId === 'string' ? src.conversationId : null);

  // Preserve createdAt if present and valid, else keep emptyRecord's value.
  if (typeof src.createdAt === 'string') {
    out.createdAt = src.createdAt;
  }
  // updatedAt: always refresh to now-ish unless the caller explicitly wants to preserve.
  if (typeof src.updatedAt === 'string') {
    out.updatedAt = src.updatedAt;
  }

  // schemaVersion: coerce missing/invalid to current.
  if (typeof src.schemaVersion === 'number' && Number.isFinite(src.schemaVersion)) {
    out.schemaVersion = src.schemaVersion;
  } else {
    out.schemaVersion = SCHEMA_VERSION;
  }

  // sdkSessionId
  if (typeof src.sdkSessionId === 'string' && src.sdkSessionId) {
    out.sdkSessionId = capStr(src.sdkSessionId, CAP_STRING);
  }

  // engines: dedupe into the {claude, pi} subset.
  if (Array.isArray(src.engines)) {
    const seen = new Set();
    for (const e of src.engines) {
      if (typeof e === 'string' && VALID_ENGINES.has(e)) seen.add(e);
    }
    out.engines = [...seen];
  }

  // currentObjective
  if (typeof src.currentObjective === 'string' && src.currentObjective.length > 0) {
    const cap = capStr(src.currentObjective, CAP_STRING);
    if (cap.length < src.currentObjective.length) {
      warnings.push(`currentObjective trimmed to ${CAP_STRING} chars`);
    }
    out.currentObjective = cap;
  }

  // userDirectives: array of strings.
  if (Array.isArray(src.userDirectives)) {
    const before = src.userDirectives.length;
    const cleaned = src.userDirectives
      .filter(s => typeof s === 'string' && s.length > 0)
      .map(s => capStr(s, CAP_BODY));
    out.userDirectives = capArr(cleaned, CAP_USER_DIRECTIVES);
    if (cleaned.length < before) warnings.push('userDirectives: dropped malformed entries');
    if (cleaned.length > CAP_USER_DIRECTIVES) {
      warnings.push(`userDirectives trimmed from ${cleaned.length} to ${CAP_USER_DIRECTIVES}`);
    }
  }

  // sourceOfTruth: [{ kind, path }]
  if (Array.isArray(src.sourceOfTruth)) {
    const cleaned = src.sourceOfTruth
      .map(coerceSourceOfTruth)
      .filter(Boolean);
    if (cleaned.length < src.sourceOfTruth.length) warnings.push('sourceOfTruth: dropped malformed entries');
    out.sourceOfTruth = capArr(cleaned, CAP_SOURCE_OF_TRUTH);
  }

  // decisions
  if (Array.isArray(src.decisions)) {
    const before = src.decisions.length;
    const cleaned = src.decisions.map(coerceDecision).filter(Boolean);
    const longBodies = cleaned.filter(d => d._trimmed).length;
    if (cleaned.length < before) warnings.push('decisions: dropped malformed entries');
    if (longBodies > 0) warnings.push('decisions: trimmed oversize text bodies');
    out.decisions = capArr(cleaned.map(stripPrivate), CAP_DECISIONS);
    if (cleaned.length > CAP_DECISIONS) {
      warnings.push(`decisions trimmed from ${cleaned.length} to ${CAP_DECISIONS}`);
    }
  }

  // filesTouched
  if (Array.isArray(src.filesTouched)) {
    const before = src.filesTouched.length;
    const cleaned = src.filesTouched.map(coerceFileTouched).filter(Boolean);
    if (cleaned.length < before) warnings.push('filesTouched: dropped malformed entries');
    out.filesTouched = capArr(cleaned, CAP_FILES_TOUCHED);
  }

  // artifacts
  if (Array.isArray(src.artifacts)) {
    const cleaned = src.artifacts.map(coerceArtifact).filter(Boolean);
    out.artifacts = capArr(cleaned, CAP_ARTIFACTS);
  }

  // pendingActions
  if (Array.isArray(src.pendingActions)) {
    const cleaned = src.pendingActions.map(coerceAction).filter(Boolean);
    out.pendingActions = capArr(cleaned, CAP_PENDING_ACTIONS);
  }

  // openQuestions
  if (Array.isArray(src.openQuestions)) {
    const cleaned = src.openQuestions.map(coerceQuestion).filter(Boolean);
    out.openQuestions = capArr(cleaned, CAP_OPEN_QUESTIONS);
  }

  // verification
  if (Array.isArray(src.verification)) {
    const cleaned = src.verification.map(coerceVerification).filter(Boolean);
    out.verification = capArr(cleaned, CAP_VERIFICATION);
  }

  // compactSummaries
  if (Array.isArray(src.compactSummaries)) {
    const before = src.compactSummaries.length;
    const cleaned = src.compactSummaries.map(coerceCompactSummary).filter(Boolean);
    if (cleaned.length < before) warnings.push('compactSummaries: dropped malformed entries');
    out.compactSummaries = capArr(cleaned, CAP_COMPACT_SUMMARIES);
    if (cleaned.length > CAP_COMPACT_SUMMARIES) {
      warnings.push(`compactSummaries trimmed from ${cleaned.length} to ${CAP_COMPACT_SUMMARIES}`);
    }
  }

  // compactEvents (IMPL-007)
  if (Array.isArray(src.compactEvents)) {
    const before = src.compactEvents.length;
    const cleaned = src.compactEvents.map(coerceCompactEvent).filter(Boolean);
    if (cleaned.length < before) warnings.push('compactEvents: dropped malformed entries');
    out.compactEvents = capArr(cleaned, CAP_COMPACT_EVENTS);
    if (cleaned.length > CAP_COMPACT_EVENTS) {
      warnings.push(`compactEvents trimmed from ${cleaned.length} to ${CAP_COMPACT_EVENTS}`);
    }
  }

  // recentExchange
  if (Array.isArray(src.recentExchange)) {
    const before = src.recentExchange.length;
    const cleaned = src.recentExchange.map(coerceTurn).filter(Boolean);
    if (cleaned.length < before) warnings.push('recentExchange: dropped malformed entries');
    out.recentExchange = capArr(cleaned, CAP_RECENT_EXCHANGE);
    if (cleaned.length > CAP_RECENT_EXCHANGE) {
      warnings.push(`recentExchange trimmed from ${cleaned.length} to ${CAP_RECENT_EXCHANGE}`);
    }
  }

  // Total-size enforcement. Trim oldest history first.
  enforceTotalSize(out, warnings);

  return { record: out, warnings };
}

// ---------------------------------------------------------------------------
// Coercers (return the normalized entry or null on malformed input)
// ---------------------------------------------------------------------------

function coerceSourceOfTruth(v) {
  if (!isPlainObject(v)) return null;
  if (typeof v.path !== 'string' || v.path.length === 0) return null;
  return {
    kind: typeof v.kind === 'string' ? capStr(v.kind, CAP_STRING) : 'doc',
    path: capStr(v.path, CAP_STRING),
  };
}

function coerceDecision(v) {
  if (!isPlainObject(v)) return null;
  const text = typeof v.text === 'string' ? v.text : null;
  if (!text) return null;
  const capped = capStr(text, CAP_BODY);
  const entry = {
    id: typeof v.id === 'string' ? capStr(v.id, CAP_STRING) : null,
    text: capped,
    source: VALID_DECISION_SOURCES.has(v.source) ? v.source : 'system',
    ts: typeof v.ts === 'string' ? capStr(v.ts, CAP_STRING) : null,
  };
  if (capped.length < text.length) entry._trimmed = true;
  return entry;
}

function coerceFileTouched(v) {
  if (!isPlainObject(v)) return null;
  if (typeof v.path !== 'string' || v.path.length === 0) return null;
  const opsRaw = Array.isArray(v.operations) ? v.operations : [];
  const ops = [...new Set(opsRaw.filter(o => typeof o === 'string' && VALID_FILE_OPS.has(o)))];
  return {
    path: capStr(v.path, CAP_STRING),
    operations: ops,
    lastTouchedAt: typeof v.lastTouchedAt === 'string' ? capStr(v.lastTouchedAt, CAP_STRING) : null,
  };
}

function coerceArtifact(v) {
  if (!isPlainObject(v)) return null;
  if (typeof v.path !== 'string' || v.path.length === 0) return null;
  return {
    path: capStr(v.path, CAP_STRING),
    kind: typeof v.kind === 'string' && VALID_ARTIFACT_KINDS.has(v.kind) ? v.kind : 'doc',
    status: typeof v.status === 'string' && VALID_ARTIFACT_STATUS.has(v.status) ? v.status : 'draft',
  };
}

function coerceAction(v) {
  if (!isPlainObject(v)) return null;
  const text = typeof v.text === 'string' ? v.text : null;
  if (!text) return null;
  return {
    id: typeof v.id === 'string' ? capStr(v.id, CAP_STRING) : null,
    text: capStr(text, CAP_BODY),
    owner: VALID_ACTION_OWNERS.has(v.owner) ? v.owner : 'agent',
    status: VALID_ACTION_STATUSES.has(v.status) ? v.status : 'pending',
  };
}

function coerceQuestion(v) {
  if (!isPlainObject(v)) return null;
  const text = typeof v.text === 'string' ? v.text : null;
  if (!text) return null;
  return {
    id: typeof v.id === 'string' ? capStr(v.id, CAP_STRING) : null,
    text: capStr(text, CAP_BODY),
    blocking: Boolean(v.blocking),
  };
}

function coerceVerification(v) {
  if (!isPlainObject(v)) return null;
  const command = typeof v.command === 'string' ? v.command : null;
  if (!command) return null;
  return {
    command: capStr(command, CAP_BODY),
    status: VALID_VERIFICATION_STATUSES.has(v.status) ? v.status : 'not_run',
    ts: typeof v.ts === 'string' ? capStr(v.ts, CAP_STRING) : null,
  };
}

function coerceCompactSummary(v) {
  if (!isPlainObject(v)) return null;
  const summary = typeof v.summary === 'string' ? v.summary : null;
  if (!summary) return null;
  return {
    trigger: VALID_COMPACT_TRIGGERS.has(v.trigger) ? v.trigger : 'auto',
    engine: VALID_ENGINES.has(v.engine) ? v.engine : 'claude',
    summary: capStr(summary, CAP_BODY),
    ts: typeof v.ts === 'string' ? capStr(v.ts, CAP_STRING) : null,
  };
}

/**
 * IMPL-007: coercer for compactEvents[] entries. Returns the normalized
 * entry or null on malformed input.
 *
 * Required fields: `phase` MUST be 'start' or 'end' AND `engine` MUST be
 * 'claude' or 'pi'. Without those two, the entry has no evidence value, so
 * we drop it (matches coerceCompactSummary's drop-on-missing-summary semantic).
 * `trigger` defaults to 'unknown' when missing/invalid. `ts` is captured as
 * a capped string; null when missing.
 */
function coerceCompactEvent(v) {
  if (!isPlainObject(v)) return null;
  if (!VALID_COMPACT_EVENT_PHASES.has(v.phase)) return null;
  if (!VALID_ENGINES.has(v.engine)) return null;
  return {
    phase: v.phase,
    engine: v.engine,
    trigger: VALID_COMPACT_TRIGGERS.has(v.trigger) ? v.trigger : 'unknown',
    ts: typeof v.ts === 'string' ? capStr(v.ts, CAP_STRING) : null,
  };
}

function coerceTurn(v) {
  if (!isPlainObject(v)) return null;
  const content = typeof v.content === 'string' ? v.content : null;
  if (!content) return null;
  return {
    role: VALID_TURN_ROLES.has(v.role) ? v.role : 'assistant',
    content: capStr(content, CAP_BODY),
    ts: typeof v.ts === 'string' ? capStr(v.ts, CAP_STRING) : null,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function capStr(s, max) {
  if (typeof s !== 'string') return '';
  if (s.length <= max) return s;
  return s.slice(0, max);
}

function capArr(arr, max) {
  if (arr.length <= max) return arr;
  // Trim oldest (front) first; keep most recent at the back.
  return arr.slice(arr.length - max);
}

function stripPrivate(o) {
  if (!o) return o;
  const { _trimmed: _drop, ...rest } = o;
  return rest;
}

/**
 * Trim oldest history entries until the serialized record fits CAP_TOTAL_BYTES.
 * Order of victims: recentExchange (oldest), compactEvents (oldest),
 * compactSummaries (oldest), decisions (oldest), filesTouched (oldest),
 * verification (oldest).
 *
 * IMPL-007 inserted `compactEvents` AFTER recentExchange and BEFORE
 * compactSummaries: compactEvents fires often as lifecycle evidence with no
 * summary text, so trimming it before compactSummaries (which carries real
 * recovery content) preserves user value when the record overflows.
 */
function enforceTotalSize(record, warnings) {
  const victims = [
    'recentExchange',
    'compactEvents',
    'compactSummaries',
    'decisions',
    'filesTouched',
    'verification',
  ];
  let trimmedAny = false;
  let guard = 0;
  while (Buffer.byteLength(JSON.stringify(record), 'utf8') > CAP_TOTAL_BYTES && guard < 10000) {
    let trimmedThisRound = false;
    for (const field of victims) {
      if (Array.isArray(record[field]) && record[field].length > 0) {
        record[field].shift();
        trimmedAny = true;
        trimmedThisRound = true;
        break;
      }
    }
    if (!trimmedThisRound) break; // nothing left to trim
    guard += 1;
  }
  if (trimmedAny) warnings.push(`record size exceeded ${CAP_TOTAL_BYTES} bytes — trimmed oldest history to fit`);
}
