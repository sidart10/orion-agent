/**
 * PARA Project CLI Detection (zero-dependency leaf).
 *
 * Pure helpers for the "a project was created through the `orion para
 * create-entity` CLI" detection path used by Pi's
 * engine/pi-hooks.mjs (createProjectDetectMiddleware, bash).
 *
 * This leaf was extracted during the former dual-engine runtime so Pi and the
 * removed Claude Agent SDK PostToolUse hook shared one definition. That
 * historical comparison caught a Pi projectContextChange producer drift that
 * silently broke auto-select (the emitted shape no longer deserialized into
 * SidecarEvent::ProjectContextChange). Keeping the parsing definition singular
 * still prevents that class of drift inside the Pi path.
 *
 * ZERO imports — keep this a pure leaf module.
 */

/** `orion para create-entity` invocation (any argument order). */
const CREATE_ENTITY_RE = /orion\s+para\s+create-entity\b/;
/** ...restricted to `--type project`. */
const TYPE_PROJECT_RE = /--type\s+project\b/;

/** Max recursion depth when unwrapping a tool result into text. */
const MAX_RESULT_DEPTH = 5;

/**
 * Detect whether a Bash command creates a PARA *project* via the orion CLI.
 *
 * @param {string|undefined|null} command
 * @returns {boolean}
 */
export function isCreateEntityProjectCommand(command) {
  if (typeof command !== "string" || !command) return false;
  return CREATE_ENTITY_RE.test(command) && TYPE_PROJECT_RE.test(command);
}

/**
 * Unwrap a Bash tool result into its text output.
 *
 * A Pi ToolDefinition's execute() resolves to whatever the pi-coding-agent SDK
 * builds (`{ output }` / `{ content: [{type:'text'}] }`). The legacy string and
 * `{ stdout }` shapes came from the removed Claude Agent SDK PostToolUse hook
 * and remain tolerated as backward-compatible input shapes. This is the same
 * defensive-unwrap approach as canvas/visible-artifact-result.mjs
 * (`resultPayloads`).
 *
 * @param {unknown} value
 * @param {number} [depth]
 * @returns {string} Extracted text, or '' when nothing text-like is present.
 */
export function extractResultText(value, depth = 0) {
  if (depth > MAX_RESULT_DEPTH || value == null) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => extractResultText(item, depth + 1))
      .filter(Boolean)
      .join("\n");
  }
  if (typeof value !== "object") return "";

  // MCP-style text block.
  if (value.type === "text" && typeof value.text === "string") return value.text;

  for (const key of ["stdout", "output", "text"]) {
    if (typeof value[key] === "string" && value[key]) return value[key];
  }
  if (Array.isArray(value.content)) {
    const fromContent = extractResultText(value.content, depth + 1);
    if (fromContent) return fromContent;
  }
  if (value.details && typeof value.details === "object") {
    const fromDetails = extractResultText(value.details, depth + 1);
    if (fromDetails) return fromDetails;
  }
  return "";
}

/**
 * Parse `orion para create-entity` output into project info.
 *
 * Handles both the JSON form (`--json`) and the human text form
 * ("Created project: Name (slug) → /path"). The text matcher anchors on the
 * LAST `(slug)` before the arrow so parenthesised project names still parse.
 *
 * @param {string|undefined|null} stdout
 * @returns {{ slug: string, path: string } | null}
 */
export function parseCreateEntityOutput(stdout) {
  if (!stdout) return null;
  // JSON output (--json flag)
  try {
    const parsed = JSON.parse(stdout);
    if (parsed.slug && parsed.path) return { slug: parsed.slug, path: parsed.path };
  } catch {
    /* not JSON, try text */
  }
  // Text output: "Created project: Name (slug) → /path/to/project"
  const m = stdout.match(/\(([^)]+)\)\s*→\s*(.+)$/m);
  if (m) return { slug: m[1], path: m[2].trim() };
  return null;
}
