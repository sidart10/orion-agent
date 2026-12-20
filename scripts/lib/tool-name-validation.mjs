// Shared tool-name validation rules for prompt linting and vault write-time
// validation. Keep this module dependency-light: Rust-side callers can mirror
// the same JSON-backed decisions without pulling in the lint script.

// Banned patterns. Pi-core/MCP collisions are derived by
// scripts/lib/tool-collision-policy.mjs and recorded in the generated
// cross-engine manifest; prefixed authoring is rejected generically here.
// Each entry: { id, pattern: RegExp, reason: string }
// The `id` is a stable string used to cross-reference
// ALLOWLIST.banned_patterns_exempted in lint-no-prefixed-orion-tools.mjs.
export const BANNED_PATTERNS = [
  {
    id: 'mcp__orion__*',
    pattern: /mcp__orion__[A-Za-z_][A-Za-z0-9_]*/g,
    reason: 'F-006b: prefixed mcp__orion__* tool references in prompts are LEGACY_COMPAT - use bare tool names. See docs/architecture/skill-authoring.md (the bare-tool-name rule).',
  },
  {
    id: 'mcp__canvas__*',
    pattern: /mcp__canvas__[A-Za-z_][A-Za-z0-9_]*/g,
    reason: 'F-006b: prefixed mcp__canvas__* tool references in prompts are legacy transport names - use bare tool names. The Canvas surface is action-dispatched via mcp__canvas__canvas with HTML/file actions, not split-name tools.',
  },
  {
    id: 'mcp__orion-tools__*',
    pattern: /mcp__orion-tools__[A-Za-z_][A-Za-z0-9_]*/g,
    reason: 'F-006b: prefixed mcp__orion-tools__* tool references in prompts are LEGACY_COMPAT - use bare tool names. See docs/architecture/skill-authoring.md (the bare-tool-name rule).',
  },
  {
    id: 'mcp__canvas__render_widget',
    pattern: /mcp__canvas__render_widget\b/g,
    reason: 'Removed Canvas renderer: mcp__canvas__render_widget is not on the live surface. Generated visual artifacts use canvas({ action: "html", html: "..." }).',
  },
  {
    id: 'mcp__canvas__get_state',
    pattern: /mcp__canvas__get_state\b/g,
    reason: 'Removed split-name tool: mcp__canvas__get_state is not on the live Canvas surface. Use the dedicated canvas_snapshot tool for structural inspection.',
  },
  {
    id: 'recall',
    pattern: /(?:^|[\s`,\(\[\|"'-])recall(?=[\s`,\)\]\|"',]|$)/gm,
    reason: 'F-006b: "recall" is a legacy alias for knowledge_search; canonical authoring uses knowledge_search directly. See drift report (allowlisted in orion-help docs which document the alias).',
  },
  {
    id: 'remember_memory',
    pattern: /\bremember_memory\b/g,
    reason: 'F-006b: remember_memory was REMOVED - use CLI `orion knowledge store` (or the canonical bare-name path documented in orion-help). Authoring this name in new prompts is a regression.',
  },
];

const DECLARATION_FIELDS = new Set(['allowed-tools', 'tools']);

function stripInlineComment(value) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    if (ch === '"' && !inSingle) inDouble = !inDouble;
    if (ch === '#' && !inSingle && !inDouble) return value.slice(0, i);
  }
  return value;
}

export function normalizeToolToken(raw) {
  if (raw == null) return '';
  let token = String(raw).trim();
  if (!token) return '';
  token = stripInlineComment(token).trim();
  token = token.replace(/^[\s,\[\]`"'{}]+|[\s,\[\]`"'{}]+$/g, '');
  if (!token) return '';
  token = token.replace(/\(\*\)$/u, '');
  token = token.replace(/\([^)]*\)$/u, '');
  return token.trim();
}

function shouldSkipToken(token) {
  return (
    !token ||
    token === '[]' ||
    token === '-' ||
    token.startsWith('skill:') ||
    token.startsWith('<') ||
    token.endsWith(':')
  );
}

function splitToolList(value) {
  const cleaned = stripInlineComment(String(value || '')).trim();
  if (!cleaned) return [];
  const withoutBrackets = cleaned.replace(/^\[/, '').replace(/\]$/, '');
  const parts = withoutBrackets.includes(',')
    ? withoutBrackets.split(',')
    : withoutBrackets.split(/\s+/);
  return parts.map(normalizeToolToken).filter((token) => !shouldSkipToken(token));
}

function sourceFor(content, filePath) {
  const isMarkdown = /\.md$/i.test(filePath || '');
  if (!isMarkdown) return { source: content, lineOffset: 0 };
  const normalized = content.replace(/^\uFEFF/u, '');
  if (!normalized.startsWith('---\n')) return { source: '', lineOffset: 0 };
  const end = normalized.indexOf('\n---', 4);
  if (end === -1) return { source: '', lineOffset: 0 };
  return { source: normalized.slice(4, end), lineOffset: 1 };
}

/**
 * Extract declared tool names from YAML-ish frontmatter/config. This is narrow
 * by design: prose documentation can mention tools freely, but `allowed-tools:`
 * and agent `tools:` declarations are authoring contracts.
 *
 * @param {string} content
 * @param {{ filePath?: string }} [options]
 * @returns {Array<{ token: string, line: number }>}
 */
export function extractDeclaredToolRefs(content, options = {}) {
  const { source, lineOffset } = sourceFor(
    String(content || ''),
    options.filePath || '',
  );
  if (!source) return [];

  const refs = [];
  const lines = source.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const match = line.match(/^(\s*)(allowed-tools|tools)\s*:\s*(.*)$/);
    if (!match || !DECLARATION_FIELDS.has(match[2])) continue;

    const baseIndent = match[1].length;
    const inlineValue = match[3].trim();
    if (inlineValue) {
      for (const token of splitToolList(inlineValue)) {
        refs.push({ token, line: i + 1 + lineOffset });
      }
      continue;
    }

    for (let j = i + 1; j < lines.length; j += 1) {
      const child = lines[j];
      if (!child.trim() || child.trim().startsWith('#')) continue;
      const childIndent = child.match(/^(\s*)/)?.[1].length ?? 0;
      if (childIndent <= baseIndent) break;
      const item = child.match(/^\s*-\s*(.+)$/);
      if (!item) continue;
      for (const token of splitToolList(item[1])) {
        refs.push({ token, line: j + 1 + lineOffset });
      }
    }
  }
  return refs;
}

function declaredRefs(input, options) {
  if (Array.isArray(input)) {
    return input.map((token) => ({ token: normalizeToolToken(token), line: 1 }));
  }
  return extractDeclaredToolRefs(String(input || ''), options);
}

/**
 * Validate declared tool references against the generated cross-engine manifest.
 *
 * @param {string|string[]} input Either file text or an array of declared names.
 * @param {{ tools?: Record<string, {piProxyOnly:boolean}> }} manifest
 * @param {{ filePath?: string }} [options]
 * @returns {{ errors: Array<{token:string,line:number,reason:string}>, warnings: Array<{token:string,line:number,reason:string}> }}
 */
export function validateToolRefs(input, manifest, options = {}) {
  const tools = manifest?.tools || {};
  const errors = [];
  const warnings = [];

  for (const ref of declaredRefs(input, options)) {
    const token = normalizeToolToken(ref.token);
    if (shouldSkipToken(token)) continue;

    for (const banned of BANNED_PATTERNS) {
      banned.pattern.lastIndex = 0;
      if (banned.pattern.test(token)) {
        errors.push({ token, line: ref.line, reason: banned.reason });
      }
      banned.pattern.lastIndex = 0;
    }

    // Spec 9 Task 13: Orion is Pi-only, so PRESENCE in the manifest is the
    // availability signal — the claude/pi booleans are gone. Mirrors
    // src-tauri/src/commands/tool_validation.rs.
    const availability = tools[token];
    if (!availability) {
      errors.push({
        token,
        line: ref.line,
        reason: `Declared tool "${token}" does not resolve on the Pi runtime (absent from src/lib/generated/cross-engine-tools.json).`,
      });
      continue;
    }

    if (availability.piProxyOnly) {
      warnings.push({
        token,
        line: ref.line,
        reason: `Declared tool "${token}" resolves on Pi through the OpenAI-route MCP proxy; non-OpenAI Pi routes bridge it directly.`,
      });
    }
  }

  return { errors, warnings };
}
