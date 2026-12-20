/**
 * Shared media path extraction utilities.
 * Used by useCanvasToolInterceptor to parse file paths from tool result JSON.
 */

/**
 * Extract media file paths from tool result JSON.
 * Looks for common path field names and recurses into nested results.
 */
export function extractMediaPaths(result: unknown): string[] {
  if (!result || typeof result !== 'object') return []
  const paths: string[] = []
  const obj = result as Record<string, unknown>
  for (const key of ['path', 'image_path', 'video_path', 'output_path', 'pdf_path', 'audio_path']) {
    if (typeof obj[key] === 'string') paths.push(obj[key] as string)
  }
  if (Array.isArray(obj.paths)) {
    paths.push(...obj.paths.filter((p): p is string => typeof p === 'string'))
  }
  if (Array.isArray(obj.results)) {
    for (const item of obj.results) {
      paths.push(...extractMediaPaths(item))
    }
  }
  return paths
}

/**
 * Safely parse a tool result that may be a JSON string, MCP content array, or already an object.
 * MCP tools return content arrays like [{ type: 'text', text: '{"image_path": "..."}' }].
 */
export function parseToolResult(result: unknown): unknown {
  // Handle MCP content array: [{ type: 'text', text: '...' }]
  if (Array.isArray(result)) {
    const textBlock = result.find(
      (item): item is { type: string; text: string } =>
        item && typeof item === 'object' && 'type' in item && 'text' in item && item.type === 'text'
    )
    if (textBlock) {
      return parseToolResult(textBlock.text)
    }
    return null
  }
  if (typeof result === 'string') {
    try {
      return JSON.parse(result)
    } catch {
      return null
    }
  }
  return result
}

/**
 * Parse Bash tool result for orion_action JSON.
 * Bash results contain mixed output (uv install logs, warnings, JSON result).
 * Scans lines in reverse for compact single-line JSON first (fast path),
 * then falls back to extracting multi-line JSON blocks (pretty-printed output).
 */
export function extractOrionActionFromBash(result: unknown): {
  action: string;
  type: string;
  paths: string[];
  metadata?: Record<string, unknown>;
} | null {
  const text = typeof result === 'string'
    ? result
    : Array.isArray(result)
      ? (result as Array<{ type?: string; text?: string }>).find(
          (i) => i?.type === 'text')?.text ?? ''
      : '';
  if (!text) return null;

  const lines = text.split('\n');

  // Fast path: single-line compact JSON (expected from CLI with forced jsonMode)
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed.orion_action === 'media' && parsed.success) {
        return {
          action: 'media',
          type: parsed.type || 'unknown',
          paths: parsed.paths || extractMediaPaths(parsed),
          metadata: parsed.metadata,
        };
      }
    } catch { /* not single-line JSON, continue */ }
  }

  // Fallback: multi-line JSON (pretty-printed output).
  // Find the last '{' line and collect everything from there to the matching '}'.
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].trim() !== '{') continue;
    const block = lines.slice(i).join('\n');
    try {
      const parsed = JSON.parse(block);
      if (parsed.orion_action === 'media' && parsed.success) {
        return {
          action: 'media',
          type: parsed.type || 'unknown',
          paths: parsed.paths || extractMediaPaths(parsed),
          metadata: parsed.metadata,
        };
      }
    } catch { /* incomplete block, skip */ }
  }

  return null;
}
