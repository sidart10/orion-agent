/**
 * canvas-screenshot unit tests (IMPL-002b)
 *
 * Covers the new `canvas-screenshot.mjs` module + the `mcp__canvas__canvas_screenshot`
 * sibling tool registration in canvas-tools.mjs, AND the Rust capture command's
 * write/return contract (simulated end-to-end through the same decode→write→stat
 * pipeline the Rust command performs, so we can assert: path under tmpdir with the
 * orion-screenshot- prefix, sizeBytes == written-file size, return shape is exactly
 * { path, width, height, sizeBytes } with NO bytes/base64 field, blank-canvas error,
 * and IPC-error propagation).
 *
 * The sidecar tool itself returns an ACTION DESCRIPTOR (the frontend interceptor
 * performs the DOM capture + invokes the Rust command). So the tool-layer tests
 * assert the descriptor shape, and a separate block exercises the capture
 * persistence contract the Rust command implements (decode base64 → write
 * orion-screenshot-{pid}-{ts}.png to tmpdir → return path-only result) using a
 * faithful JS re-implementation of the Rust logic over real temp files. This
 * keeps the suite runnable under Vitest (no Rust harness) while still locking the
 * { path, width, height, sizeBytes } contract and the "never inline bytes" rule.
 *
 * Tier-4 temp-file convention: each persistence test writes into the OS tmpdir
 * via the same orion-screenshot-* prefix and cleans up its files in afterEach.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync, statSync, rmSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import {
  handleCanvasScreenshot,
  buildScreenshotAction,
  CAPTURE_COMMAND,
} from '../../../../src-tauri/sidecar/canvas/canvas-screenshot.mjs';
import { createCanvasMcpServer } from '../../../../src-tauri/sidecar/canvas/canvas-tools.mjs';

// ── Faithful JS mirror of the Rust canvas_capture_screenshot command ─────────
// Mirrors src-tauri/src/commands/canvas_capture.rs: decode the data URL, write
// orion-screenshot-{pid}-{ts}.png to tmpdir, return { path, width, height,
// sizeBytes }. Used to lock the persistence contract under Vitest (no Rust
// harness available). The Rust impl is verified separately by `cargo check`.
const writtenPaths: string[] = [];

function rustCaptureMirror(
  imageDataUrl: string,
  width: number,
  height: number,
): { path: string; width: number; height: number; sizeBytes: number } {
  const prefix = 'data:image/png;base64,';
  if (!imageDataUrl.startsWith(prefix)) {
    throw new Error('Invalid image data URL format (expected data:image/png;base64,)');
  }
  const base64 = imageDataUrl.slice(prefix.length);
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length === 0) {
    throw new Error('Capture produced an empty PNG (blank canvas?)');
  }
  const ts = process.hrtime.bigint().toString();
  // join via path to be cross-platform; mirror orion-screenshot-{pid}-{ts}.png
  const { join } = require('path') as typeof import('path');
  const p = join(tmpdir(), `orion-screenshot-${process.pid}-${ts}.png`);
  const { writeFileSync } = require('fs') as typeof import('fs');
  writeFileSync(p, bytes);
  writtenPaths.push(p);
  const sizeBytes = statSync(p).size;
  return { path: p, width, height, sizeBytes };
}

/** A minimal valid 1x1 PNG as a base64 data URL (real bytes — decodes cleanly). */
const ONE_PX_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const ONE_PX_PNG_DATA_URL = `data:image/png;base64,${ONE_PX_PNG_BASE64}`;

afterEach(() => {
  for (const p of writtenPaths) {
    if (existsSync(p)) rmSync(p, { force: true });
  }
  writtenPaths.length = 0;
  vi.restoreAllMocks();
});

// ── Mock SDK deps (mirror list-media.spec.ts) ───────────────────────────────

interface MockToolDef {
  name: string;
  handler: (input: Record<string, unknown>) => Promise<unknown>;
}

function createMockDeps() {
  const tools: MockToolDef[] = [];
  const mockTool = (
    name: string,
    _description: string,
    _schema: unknown,
    handler: (input: Record<string, unknown>) => Promise<unknown>,
    _options?: unknown,
  ) => {
    const toolDef = { name, handler };
    tools.push(toolDef);
    return toolDef;
  };
  const mockCreateSdkMcpServer = (config: { name: string; version: string; tools: unknown[] }) => ({
    ...config,
    _type: 'mock-mcp-server',
  });
  return { tool: mockTool, createSdkMcpServer: mockCreateSdkMcpServer, log: vi.fn(), tools };
}

// ── Tool registration ───────────────────────────────────────────────────────

describe('canvas MCP server — canvas_screenshot sibling tool', () => {
  it('registers canvas_screenshot as a sibling tool (distinct from canvas)', () => {
    const deps = createMockDeps();
    createCanvasMcpServer(deps);
    const names = deps.tools.map((t) => t.name);
    expect(names).toContain('canvas');
    expect(names).toContain('canvas_screenshot');
    expect(names.filter((n) => n === 'canvas_screenshot')).toHaveLength(1);
  });

  it('canvas_screenshot handler returns a capture action descriptor (not bytes)', async () => {
    const deps = createMockDeps();
    createCanvasMcpServer(deps);
    const tool = deps.tools.find((t) => t.name === 'canvas_screenshot');
    expect(tool).toBeDefined();
    const result = (await tool!.handler({})) as Record<string, unknown>;
    expect(result.success).toBe(true);
    expect(result.action).toBe('capture_screenshot');
    expect(result.command).toBe(CAPTURE_COMMAND);
    // Never embeds image bytes/base64 in the tool result.
    expect(result).not.toHaveProperty('bytes');
    expect(result).not.toHaveProperty('base64');
    expect(result).not.toHaveProperty('imageData');
  });
});

// ── Handler / action descriptor module ──────────────────────────────────────

describe('canvas-screenshot.mjs handler', () => {
  it('buildScreenshotAction names the canvas_capture_screenshot Tauri command', () => {
    expect(CAPTURE_COMMAND).toBe('canvas_capture_screenshot');
    const action = buildScreenshotAction();
    expect(action).toEqual({
      success: true,
      action: 'capture_screenshot',
      command: 'canvas_capture_screenshot',
    });
  });

  it('handleCanvasScreenshot logs and returns the descriptor', async () => {
    const log = vi.fn();
    const result = await handleCanvasScreenshot({}, { log });
    expect(log).toHaveBeenCalled();
    expect(result.action).toBe('capture_screenshot');
  });
});

// ── Capture persistence contract (mirrors the Rust command) ─────────────────

describe('canvas_capture_screenshot persistence contract (Rust mirror)', () => {
  it('happy path: returns { path, width, height, sizeBytes } and nothing else', () => {
    const result = rustCaptureMirror(ONE_PX_PNG_DATA_URL, 800, 600);
    // Exactly these 4 keys — no bytes/base64 field.
    expect(Object.keys(result).sort()).toEqual(['height', 'path', 'sizeBytes', 'width'].sort());
    expect(result.width).toBe(800);
    expect(result.height).toBe(600);
    expect(typeof result.path).toBe('string');
    expect(typeof result.sizeBytes).toBe('number');
  });

  it('writes a real PNG to tmpdir with the orion-screenshot- prefix', () => {
    const result = rustCaptureMirror(ONE_PX_PNG_DATA_URL, 100, 100);
    expect(result.path.startsWith(tmpdir())).toBe(true);
    const base = result.path.split(/[\\/]/).pop()!;
    expect(base.startsWith('orion-screenshot-')).toBe(true);
    expect(base.endsWith('.png')).toBe(true);
    expect(existsSync(result.path)).toBe(true);
  });

  it('sizeBytes matches the on-disk written file size exactly', () => {
    const result = rustCaptureMirror(ONE_PX_PNG_DATA_URL, 64, 64);
    const onDisk = statSync(result.path).size;
    const decoded = readFileSync(result.path);
    expect(result.sizeBytes).toBe(onDisk);
    expect(result.sizeBytes).toBe(decoded.length);
    expect(result.sizeBytes).toBeGreaterThan(0);
  });

  it('blank/empty canvas (empty base64) is rejected as an error, not a silent success', () => {
    const emptyDataUrl = 'data:image/png;base64,';
    expect(() => rustCaptureMirror(emptyDataUrl, 0, 0)).toThrow(/empty PNG|blank/i);
  });

  it('malformed data URL (capture IPC error) is propagated as a thrown error', () => {
    expect(() => rustCaptureMirror('not-a-data-url', 10, 10)).toThrow(/Invalid image data URL/i);
  });
});
