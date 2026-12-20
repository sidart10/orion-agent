/**
 * Visible canvas artifact detection.
 *
 * A query can legitimately answer by rendering to the canvas without emitting
 * final assistant text. The engine lifecycle uses this helper to distinguish a
 * valid artifact-only turn from a genuinely empty/safety-filtered response.
 */

const VISIBLE_CANVAS_ACTIONS = new Set(['html_artifact', 'open_file']);
const CANVAS_TOOL_NAMES = new Set(['canvas', 'mcp__canvas__canvas']);
const VISIBLE_CANVAS_INPUT_ACTIONS = new Set(['html', 'open_file']);

export function createVisibleArtifactTracker() {
  return {
    count: 0,
    last: null,
  };
}

export function noteVisibleArtifactToolResult(tracker, opts = {}) {
  if (!tracker || !isVisibleArtifactToolResult(opts)) return false;
  const payload = findVisiblePayload(opts.result, opts.input);
  tracker.count += 1;
  tracker.last = {
    toolName: opts.toolName || null,
    action: payload?.action || opts.input?.action || null,
    title: payload?.title || opts.input?.title || null,
    contentLength: finiteNumberOrNull(payload?.contentLength),
  };
  return true;
}

export function hasVisibleArtifactResult(result) {
  return !!(
    result &&
    (result.visibleArtifactCount > 0 ||
      (result.visibleArtifact && typeof result.visibleArtifact === 'object'))
  );
}

export function isVisibleArtifactToolResult({ toolName, input, result, isError } = {}) {
  if (isError) return false;
  if (!isCanvasToolName(toolName) && !isVisibleCanvasInput(input)) return false;
  return !!findVisiblePayload(result, input);
}

function findVisiblePayload(result, input) {
  for (const payload of resultPayloads(result)) {
    if (!payload || typeof payload !== 'object') continue;
    if (payload.success === false) continue;
    if (VISIBLE_CANVAS_ACTIONS.has(payload.action)) return payload;
  }

  if (isVisibleCanvasInput(input)) {
    for (const payload of resultPayloads(result)) {
      if (!payload || typeof payload !== 'object') continue;
      if (payload.success === false) continue;
      if (payload.success === true || payload.action) {
        return {
          action: payload.action || input.action,
          title: payload.title || input.title,
          contentLength: finiteNumberOrNull(payload.contentLength),
        };
      }
    }
  }

  return null;
}

function isCanvasToolName(toolName) {
  return typeof toolName === 'string' && CANVAS_TOOL_NAMES.has(toolName);
}

function isVisibleCanvasInput(input) {
  return !!(input && typeof input === 'object' && VISIBLE_CANVAS_INPUT_ACTIONS.has(input.action));
}

function resultPayloads(value, depth = 0) {
  if (depth > 5 || value == null) return [];
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return [];
    try {
      return resultPayloads(JSON.parse(trimmed), depth + 1);
    } catch {
      return [];
    }
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => resultPayloads(item, depth + 1));
  }
  if (typeof value !== 'object') return [];
  if (value.type === 'text' && typeof value.text === 'string') {
    return resultPayloads(value.text, depth + 1);
  }
  const out = [value];
  if (Array.isArray(value.content)) {
    out.push(...value.content.flatMap((item) => resultPayloads(item, depth + 1)));
  }
  return out;
}

function finiteNumberOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
