/**
 * Continuity Formatter (IMPL-001)
 *
 * Renders a continuity record into a prompt-ready string for one of three modes:
 *
 *   - 'claude-stale-session'   — XML-ish tagged block injected into the Claude
 *                                system prompt during stale-session recovery.
 *                                Layout matches the existing buildContextSummary()
 *                                style (Claude prefers structured XML tags).
 *   - 'claude-session-start'   — Same XML-ish layout, used at fresh session start
 *                                when prior structured continuity exists.
 *   - 'pi-cross-engine'        — Plain-text bulleted layout matching the existing
 *                                buildCrossEngineContext() style. Pi tools prefer
 *                                bullets over XML.
 *
 * Output is hard-capped at FORMATTER_OUTPUT_CAP_BYTES (16 KB). When the body
 * exceeds the cap, oldest entries are trimmed first (compactSummaries and
 * recentExchange shed entries before structured state).
 *
 * Returns '' for null/empty records — callers MUST not inject a placeholder.
 */

export const FORMATTER_OUTPUT_CAP_BYTES = 16 * 1024;

const KNOWN_MODES = new Set(['claude-stale-session', 'claude-session-start', 'pi-cross-engine']);

/**
 * Format a continuity record for prompt injection.
 *
 * @param {object|null} record
 * @param {{ mode: 'claude-stale-session'|'claude-session-start'|'pi-cross-engine' }} opts
 * @returns {string}
 */
export function formatContinuityPrompt(record, opts = {}) {
  if (!record || typeof record !== 'object') return '';
  if (isEmptyContinuity(record)) return '';

  const mode = KNOWN_MODES.has(opts.mode) ? opts.mode : 'claude-stale-session';

  let body = mode === 'pi-cross-engine'
    ? renderPlainText(record)
    : renderXml(record, mode);

  // Hard cap at 16 KB. Trim oldest history first, then re-render.
  // To keep the contract simple and deterministic, we don't re-render; we
  // truncate at a clean line boundary.
  if (Buffer.byteLength(body, 'utf8') > FORMATTER_OUTPUT_CAP_BYTES) {
    body = truncateToCap(body, FORMATTER_OUTPUT_CAP_BYTES);
  }
  return body;
}

// ---------------------------------------------------------------------------
// Renderers
// ---------------------------------------------------------------------------

function renderXml(r, mode) {
  const lines = [];
  const tag = mode === 'claude-session-start' ? 'continuity reason="session-start"' : 'continuity reason="stale-session-recovery"';
  lines.push('');
  lines.push(`<${tag}>`);
  lines.push('Use this as best-effort recovery context. Prefer explicit user instructions, current filesystem state, and named decisions over stale transcript words.');

  if (r.currentObjective) {
    lines.push(`  <objective>${xmlSafe(r.currentObjective)}</objective>`);
  }

  if (Array.isArray(r.userDirectives) && r.userDirectives.length > 0) {
    lines.push('  <user_directives>');
    for (const d of r.userDirectives) lines.push(`    - ${xmlSafe(d)}`);
    lines.push('  </user_directives>');
  }

  if (Array.isArray(r.sourceOfTruth) && r.sourceOfTruth.length > 0) {
    lines.push('  <source_of_truth>');
    for (const s of r.sourceOfTruth) {
      lines.push(`    - [${xmlSafe(s.kind)}] ${xmlSafe(s.path)}`);
    }
    lines.push('  </source_of_truth>');
  }

  if (Array.isArray(r.decisions) && r.decisions.length > 0) {
    lines.push('  <decisions>');
    for (const d of r.decisions) {
      const id = d.id ? `${d.id}: ` : '';
      lines.push(`    - ${id}${xmlSafe(d.text)} (${xmlSafe(d.source)})`);
    }
    lines.push('  </decisions>');
  }

  if (Array.isArray(r.filesTouched) && r.filesTouched.length > 0) {
    lines.push('  <files_touched>');
    for (const f of r.filesTouched) {
      const ops = (f.operations || []).join(',');
      lines.push(`    - ${xmlSafe(f.path)} [${ops}]`);
    }
    lines.push('  </files_touched>');
  }

  if (Array.isArray(r.artifacts) && r.artifacts.length > 0) {
    lines.push('  <artifacts>');
    for (const a of r.artifacts) {
      lines.push(`    - ${xmlSafe(a.path)} (${xmlSafe(a.kind)}, ${xmlSafe(a.status)})`);
    }
    lines.push('  </artifacts>');
  }

  if (Array.isArray(r.pendingActions) && r.pendingActions.length > 0) {
    lines.push('  <pending_actions>');
    for (const p of r.pendingActions) {
      const id = p.id ? `${p.id}: ` : '';
      lines.push(`    - ${id}${xmlSafe(p.text)} (owner=${xmlSafe(p.owner)}, status=${xmlSafe(p.status)})`);
    }
    lines.push('  </pending_actions>');
  }

  if (Array.isArray(r.openQuestions) && r.openQuestions.length > 0) {
    lines.push('  <open_questions>');
    for (const q of r.openQuestions) {
      const id = q.id ? `${q.id}: ` : '';
      const blocking = q.blocking ? ' (blocking)' : '';
      lines.push(`    - ${id}${xmlSafe(q.text)}${blocking}`);
    }
    lines.push('  </open_questions>');
  }

  if (Array.isArray(r.verification) && r.verification.length > 0) {
    lines.push('  <verification>');
    for (const v of r.verification) {
      lines.push(`    - ${xmlSafe(v.command)} [${xmlSafe(v.status)}]`);
    }
    lines.push('  </verification>');
  }

  if (Array.isArray(r.compactSummaries) && r.compactSummaries.length > 0) {
    lines.push('  <compact_summaries>');
    for (const c of r.compactSummaries) {
      lines.push(`    - [${xmlSafe(c.engine)}, ${xmlSafe(c.trigger)}] ${xmlSafe(c.summary)}`);
    }
    lines.push('  </compact_summaries>');
  }

  if (Array.isArray(r.recentExchange) && r.recentExchange.length > 0) {
    lines.push('  <recent_exchange>');
    for (const t of r.recentExchange) {
      const role = capitalizeRole(t.role);
      lines.push(`    [${role}]: ${xmlSafe(t.content)}`);
    }
    lines.push('  </recent_exchange>');
  }

  lines.push('</continuity>');
  return lines.join('\n');
}

function renderPlainText(r) {
  const lines = [];
  lines.push('');
  lines.push('---');
  lines.push('Previous Conversation Context (cross-engine)');
  lines.push('This conversation was started in a different engine. Below is structured continuity from prior turns; continue naturally, building on what was decided.');
  lines.push('---');
  lines.push('');

  if (r.currentObjective) {
    lines.push(`Objective: ${r.currentObjective}`);
    lines.push('');
  }

  if (Array.isArray(r.userDirectives) && r.userDirectives.length > 0) {
    lines.push('User directives:');
    for (const d of r.userDirectives) lines.push(`- ${d}`);
    lines.push('');
  }

  if (Array.isArray(r.decisions) && r.decisions.length > 0) {
    lines.push('Decisions:');
    for (const d of r.decisions) {
      const id = d.id ? `${d.id}: ` : '';
      lines.push(`- ${id}${d.text}`);
    }
    lines.push('');
  }

  if (Array.isArray(r.filesTouched) && r.filesTouched.length > 0) {
    lines.push('Files touched:');
    for (const f of r.filesTouched) {
      const ops = (f.operations || []).join(',');
      lines.push(`- ${f.path} [${ops}]`);
    }
    lines.push('');
  }

  if (Array.isArray(r.pendingActions) && r.pendingActions.length > 0) {
    lines.push('Pending actions:');
    for (const p of r.pendingActions) {
      const id = p.id ? `${p.id}: ` : '';
      lines.push(`- ${id}${p.text} (${p.status})`);
    }
    lines.push('');
  }

  if (Array.isArray(r.openQuestions) && r.openQuestions.length > 0) {
    lines.push('Open questions:');
    for (const q of r.openQuestions) {
      const id = q.id ? `${q.id}: ` : '';
      const blocking = q.blocking ? ' (blocking)' : '';
      lines.push(`- ${id}${q.text}${blocking}`);
    }
    lines.push('');
  }

  if (Array.isArray(r.verification) && r.verification.length > 0) {
    lines.push('Verification:');
    for (const v of r.verification) {
      lines.push(`- ${v.command} [${v.status}]`);
    }
    lines.push('');
  }

  if (Array.isArray(r.compactSummaries) && r.compactSummaries.length > 0) {
    lines.push('Compact summaries:');
    for (const c of r.compactSummaries) {
      lines.push(`- [${c.engine}, ${c.trigger}] ${c.summary}`);
    }
    lines.push('');
  }

  if (Array.isArray(r.recentExchange) && r.recentExchange.length > 0) {
    lines.push('Recent exchange:');
    for (const t of r.recentExchange) {
      const role = capitalizeRole(t.role);
      lines.push(`[${role}]: ${t.content}`);
    }
    lines.push('');
  }

  lines.push('---');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Predicate: returns true when a continuity record has no structured payload
 * worth rendering. Mirrors the formatter's gating semantics — when this returns
 * true, `formatContinuityPrompt` emits `''`.
 *
 * Factored out in IMPL-006 (previously duplicated in `conversation-context.mjs`
 * and `lifecycle-hooks.mjs` as `isEmptyContinuity`). Both consumers now import
 * from here; the formatter still calls it internally during render gating.
 *
 * The `engines` field is intentionally NOT inspected — engines is metadata
 * recording which engines have produced patches, not user-facing content.
 *
 * @param {object|null|undefined} r
 * @returns {boolean}
 */
export function isEmptyContinuity(r) {
  if (!r || typeof r !== 'object') return true;
  if (r.currentObjective) return false;
  const arrays = [
    'userDirectives',
    'sourceOfTruth',
    'decisions',
    'filesTouched',
    'artifacts',
    'pendingActions',
    'openQuestions',
    'verification',
    'compactSummaries',
    'recentExchange',
  ];
  for (const k of arrays) {
    if (Array.isArray(r[k]) && r[k].length > 0) return false;
  }
  return true;
}

function xmlSafe(s) {
  if (s === null || s === undefined) return '';
  // Light escaping — these blocks are read by Claude, not HTML-rendered.
  return String(s).replace(/[<>&]/g, ch => {
    if (ch === '<') return '&lt;';
    if (ch === '>') return '&gt;';
    return '&amp;';
  });
}

function capitalizeRole(role) {
  if (typeof role !== 'string' || role.length === 0) return 'Assistant';
  return role.charAt(0).toUpperCase() + role.slice(1);
}

function truncateToCap(body, capBytes) {
  const suffix = '\n... (truncated)';
  const suffixBytes = Buffer.byteLength(suffix, 'utf8');
  const budget = capBytes - suffixBytes;
  // Walk back until the body + suffix fits the cap.
  let truncated = body;
  while (Buffer.byteLength(truncated, 'utf8') > budget) {
    const overshoot = Buffer.byteLength(truncated, 'utf8') - budget;
    const cut = Math.max(1, Math.ceil(overshoot * 1.05));
    truncated = truncated.slice(0, Math.max(0, truncated.length - cut));
  }
  const lastNewline = truncated.lastIndexOf('\n');
  const cleaned = lastNewline > 0 ? truncated.slice(0, lastNewline) : truncated;
  return cleaned + suffix;
}
