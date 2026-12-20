import { describe, expect, it } from 'vitest';

import {
  createVisibleArtifactTracker,
  hasVisibleArtifactResult,
  isVisibleArtifactToolResult,
  noteVisibleArtifactToolResult,
} from '../../../../src-tauri/sidecar/canvas/visible-artifact-result.mjs';

describe('visible artifact result detection', () => {
  it('recognizes a successful canvas html artifact result', () => {
    expect(
      isVisibleArtifactToolResult({
        toolName: 'mcp__canvas__canvas',
        input: { action: 'html', title: 'Comparison' },
        result: {
          success: true,
          action: 'html_artifact',
          title: 'Comparison',
          contentLength: 1200,
        },
        isError: false,
      }),
    ).toBe(true);
  });

  it('recognizes Claude-style text-wrapped JSON tool output', () => {
    expect(
      isVisibleArtifactToolResult({
        toolName: 'mcp__canvas__canvas',
        input: { action: 'html' },
        result: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              action: 'html_artifact',
              title: 'HTML Artifact',
              contentLength: 42,
            }),
          },
        ],
        isError: false,
      }),
    ).toBe(true);
  });

  it('does not recognize failed or non-visible canvas calls', () => {
    expect(
      isVisibleArtifactToolResult({
        toolName: 'mcp__canvas__canvas',
        input: { action: 'html' },
        result: { success: false, action: 'html_artifact' },
        isError: false,
      }),
    ).toBe(false);

    expect(
      isVisibleArtifactToolResult({
        toolName: 'mcp__canvas__canvas',
        input: { action: 'get_state' },
        result: { success: true, action: 'get_state' },
        isError: false,
      }),
    ).toBe(false);
  });

  it('records visible artifact evidence on a tracker', () => {
    const tracker = createVisibleArtifactTracker();

    const noted = noteVisibleArtifactToolResult(tracker, {
      toolName: 'canvas',
      input: { action: 'html', title: 'Launch page' },
      result: { success: true, action: 'html_artifact', contentLength: 99 },
      isError: false,
    });

    expect(noted).toBe(true);
    expect(hasVisibleArtifactResult({ visibleArtifactCount: tracker.count })).toBe(true);
    expect(tracker.last).toEqual({
      toolName: 'canvas',
      action: 'html_artifact',
      title: 'Launch page',
      contentLength: 99,
    });
  });
});
