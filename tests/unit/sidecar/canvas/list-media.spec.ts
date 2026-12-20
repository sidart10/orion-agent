/**
 * list-media unit tests (IMPL-002)
 *
 * Covers the new `listMedia()` module and the `mcp__canvas__list_media` sibling
 * tool, plus transition-safety tests asserting the removed canvas actions
 * (set_content, get_state) no longer succeed.
 *
 * Strategy: real temp directories (mkdtempSync) so readdir/stat/path-resolution
 * run for real — this exercises the path-traversal guard against actual paths,
 * which a mocked fs cannot validate. Each test creates a fresh vault layout and
 * tears it down in afterEach (Tier-4 temp-file convention).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  listMedia,
  buildAssetUrl,
  assertSandboxPath,
} from '../../../../src-tauri/sidecar/canvas/list-media.mjs';
import { createCanvasMcpServer } from '../../../../src-tauri/sidecar/canvas/canvas-tools.mjs';

// ── Temp-vault fixture ──────────────────────────────────────────────────────

let vaultRoot: string;

function mediaDir(category: string): string {
  return join(vaultRoot, 'Resources', 'media', category);
}

/** Write a file with `bytes` length into Resources/media/<category>/<name>. */
function writeMedia(category: string, name: string, bytes = 4): void {
  const dir = mediaDir(category);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), Buffer.alloc(bytes, 0x41));
}

beforeEach(() => {
  vaultRoot = mkdtempSync(join(tmpdir(), 'orion-test-list-media-'));
});

afterEach(() => {
  if (vaultRoot) {
    rmSync(vaultRoot, { recursive: true, force: true });
  }
});

// ── buildAssetUrl — PINNED FORMAT (FIND-012) ────────────────────────────────

describe('buildAssetUrl (FIND-012 pinned format)', () => {
  it('produces exactly http://asset.localhost/ + encodeURIComponent(absolutePath)', () => {
    const abs = '/Users/example/Orion/vaults/uid123/Resources/media/images/my logo.png';
    const expected = 'http://asset.localhost/' + encodeURIComponent(abs);
    expect(buildAssetUrl(abs)).toBe(expected);
    // Sanity: path separators and spaces are percent-encoded by encodeURIComponent.
    expect(buildAssetUrl(abs)).toContain('%20'); // space
    expect(buildAssetUrl(abs)).toContain('%2F'); // forward slash
    // encodeURIComponent leaves parens literal (they are unreserved marks).
    expect(buildAssetUrl('/a/b (1).png')).toBe('http://asset.localhost/%2Fa%2Fb%20(1).png');
  });

  it('is byte-identical for the same input on repeated calls (IMPL-019a reuse contract)', () => {
    const abs = '/vault/Resources/media/videos/clip.mp4';
    expect(buildAssetUrl(abs)).toBe(buildAssetUrl(abs));
    expect(buildAssetUrl(abs)).toBe('http://asset.localhost/' + encodeURIComponent(abs));
  });
});

// ── listMedia — per-category enumeration ────────────────────────────────────

describe('listMedia — categories', () => {
  it('lists images category and returns 6 fields per item', async () => {
    writeMedia('images', 'photo.png', 10);
    const { items } = await listMedia({ category: 'images', vaultRoot });

    expect(items).toHaveLength(1);
    const item = items[0];
    // All 6 required fields present.
    expect(Object.keys(item).sort()).toEqual(
      ['assetUrl', 'mimeType', 'mtime', 'name', 'path', 'sizeBytes'].sort()
    );
    expect(item.name).toBe('photo.png');
    expect(item.path).toBe(join(mediaDir('images'), 'photo.png'));
    expect(item.assetUrl).toBe(buildAssetUrl(item.path));
    expect(item.sizeBytes).toBe(10);
    expect(typeof item.mtime).toBe('string');
    expect(item.mimeType).toBe('image/png');
  });

  it('lists videos category', async () => {
    writeMedia('videos', 'render.mp4');
    const { items } = await listMedia({ category: 'videos', vaultRoot });
    expect(items.map((i) => i.name)).toEqual(['render.mp4']);
    expect(items[0].mimeType).toBe('video/mp4');
  });

  it('lists audio category', async () => {
    writeMedia('audio', 'voice.mp3');
    const { items } = await listMedia({ category: 'audio', vaultRoot });
    expect(items.map((i) => i.name)).toEqual(['voice.mp3']);
    expect(items[0].mimeType).toBe('audio/mpeg');
  });

  it("category 'all' walks images, videos, and audio", async () => {
    writeMedia('images', 'a.png');
    writeMedia('videos', 'b.mp4');
    writeMedia('audio', 'c.mp3');
    const { items } = await listMedia({ category: 'all', vaultRoot });
    expect(items.map((i) => i.name).sort()).toEqual(['a.png', 'b.mp4', 'c.mp3']);
  });
});

// ── listMedia — query filter ────────────────────────────────────────────────

describe('listMedia — query filter', () => {
  it('filters by case-insensitive filename substring', async () => {
    writeMedia('images', 'company-logo.png');
    writeMedia('images', 'banner.jpg');
    writeMedia('images', 'LOGO-dark.webp');

    const { items } = await listMedia({ category: 'images', query: 'logo', vaultRoot });
    expect(items.map((i) => i.name).sort()).toEqual(['LOGO-dark.webp', 'company-logo.png'].sort());
  });

  it('returns empty array when query matches nothing', async () => {
    writeMedia('images', 'banner.jpg');
    const { items } = await listMedia({ category: 'images', query: 'nonexistent', vaultRoot });
    expect(items).toEqual([]);
  });
});

// ── listMedia — limit cap ───────────────────────────────────────────────────

describe('listMedia — limit', () => {
  it('caps at the explicit limit', async () => {
    for (let i = 0; i < 10; i++) writeMedia('images', `img-${i}.png`);
    const { items } = await listMedia({ category: 'images', limit: 3, vaultRoot });
    expect(items).toHaveLength(3);
  });

  it('hard-caps at 200 even when a larger limit is requested', async () => {
    // Write 205 files; ask for 5000; expect at most 200.
    for (let i = 0; i < 205; i++) writeMedia('images', `bulk-${i}.png`, 1);
    const { items } = await listMedia({ category: 'images', limit: 5000, vaultRoot });
    expect(items.length).toBe(200);
  });

  it('defaults to 50 when no limit is provided', async () => {
    for (let i = 0; i < 60; i++) writeMedia('images', `d-${i}.png`, 1);
    const { items } = await listMedia({ category: 'images', vaultRoot });
    expect(items.length).toBe(50);
  });
});

// ── listMedia — missing vault / empty dir ───────────────────────────────────

describe('listMedia — missing vault and empty dirs', () => {
  it('returns empty items when vaultRoot is missing/empty', async () => {
    expect(await listMedia({ category: 'all', vaultRoot: '' })).toEqual({ items: [] });
    expect(await listMedia({ category: 'images', vaultRoot: undefined as unknown as string })).toEqual({ items: [] });
  });

  it('returns empty items when the media directory does not exist', async () => {
    // vaultRoot exists but no Resources/media/ subtree.
    const { items } = await listMedia({ category: 'images', vaultRoot });
    expect(items).toEqual([]);
  });

  it('returns empty items for an empty media directory', async () => {
    mkdirSync(mediaDir('images'), { recursive: true });
    const { items } = await listMedia({ category: 'images', vaultRoot });
    expect(items).toEqual([]);
  });
});

// ── listMedia — non-media extensions filtered out ───────────────────────────

describe('listMedia — extension whitelist', () => {
  it('drops non-media files (.txt, .DS_Store, .json)', async () => {
    writeMedia('images', 'keep.png');
    writeMedia('images', 'notes.txt');
    writeMedia('images', '.DS_Store');
    writeMedia('images', 'data.json');

    const { items } = await listMedia({ category: 'images', vaultRoot });
    expect(items.map((i) => i.name)).toEqual(['keep.png']);
  });

  it('does not list a video in the images category (wrong-folder media ignored)', async () => {
    // A .mp4 dropped into the images folder is not in the images whitelist.
    writeMedia('images', 'stray.mp4');
    const { items } = await listMedia({ category: 'images', vaultRoot });
    expect(items).toEqual([]);
  });
});

// ── listMedia — mimeType detection ──────────────────────────────────────────

describe('listMedia — mimeType detection', () => {
  it('detects mime types across extensions', async () => {
    writeMedia('images', 'a.jpg');
    writeMedia('images', 'b.svg');
    writeMedia('images', 'c.webp');
    const { items } = await listMedia({ category: 'images', vaultRoot });
    const byName = Object.fromEntries(items.map((i) => [i.name, i.mimeType]));
    expect(byName['a.jpg']).toBe('image/jpeg');
    expect(byName['b.svg']).toBe('image/svg+xml');
    expect(byName['c.webp']).toBe('image/webp');
  });
});

// ── listMedia — path traversal blocked ──────────────────────────────────────

describe('listMedia — path-traversal guard', () => {
  it('assertSandboxPath rejects ../../../etc/passwd', () => {
    const root = '/vault/Resources/media';
    expect(assertSandboxPath(root, '../../../etc/passwd')).toBeNull();
    expect(assertSandboxPath(root, 'images/../../../../etc/passwd')).toBeNull();
  });

  it('assertSandboxPath allows paths inside the root', () => {
    const root = '/vault/Resources/media';
    expect(assertSandboxPath(root, 'images/logo.png')).toBe('/vault/Resources/media/images/logo.png');
    expect(assertSandboxPath(root, 'images')).toBe('/vault/Resources/media/images');
  });

  it('a malicious category that escapes the media root yields an empty array (never reads outside)', async () => {
    // listMedia only walks the three known subdirs; a traversal attempt via a
    // crafted category is not in MEDIA_SUBDIRS and returns nothing.
    const { items } = await listMedia({
      category: '../../../etc' as unknown as 'images',
      vaultRoot,
    });
    expect(items).toEqual([]);
  });
});

// ── canvas tool wiring — list_media sibling tool ────────────────────────────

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

describe('canvas MCP server — list_media sibling tool', () => {
  it('registers list_media as a sibling tool (not a canvas action)', () => {
    const deps = createMockDeps();
    createCanvasMcpServer(deps);
    const names = deps.tools.map((t) => t.name);
    expect(names).toContain('canvas');
    expect(names).toContain('list_media');
    // list_media is its OWN tool, distinct from canvas.
    expect(names.filter((n) => n === 'list_media')).toHaveLength(1);
  });

  it('list_media handler returns a JSON items payload via the vault', async () => {
    writeMedia('images', 'tool-logo.png', 7);
    const prev = process.env.ORION_VAULT_ROOT;
    process.env.ORION_VAULT_ROOT = vaultRoot;
    try {
      const deps = createMockDeps();
      createCanvasMcpServer(deps);
      const tool = deps.tools.find((t) => t.name === 'list_media');
      expect(tool).toBeDefined();
      const result = (await tool!.handler({ category: 'images' })) as {
        content?: Array<{ type: string; text: string }>;
        isError?: boolean;
      };
      expect(result.isError).toBeUndefined();
      const parsed = JSON.parse(result.content![0].text) as {
        items: Array<{ name: string; assetUrl: string }>;
      };
      expect(parsed.items.map((i) => i.name)).toEqual(['tool-logo.png']);
      expect(parsed.items[0].assetUrl).toContain('http://asset.localhost/');
    } finally {
      if (prev === undefined) delete process.env.ORION_VAULT_ROOT;
      else process.env.ORION_VAULT_ROOT = prev;
    }
  });

  it('list_media handler returns a friendly message when no media found', async () => {
    const prev = process.env.ORION_VAULT_ROOT;
    process.env.ORION_VAULT_ROOT = vaultRoot; // exists but empty
    try {
      const deps = createMockDeps();
      createCanvasMcpServer(deps);
      const tool = deps.tools.find((t) => t.name === 'list_media');
      const result = (await tool!.handler({ category: 'images' })) as {
        content?: Array<{ type: string; text: string }>;
        isError?: boolean;
      };
      expect(result.isError).toBeUndefined();
      expect(result.content![0].text).toContain('No images media found');
    } finally {
      if (prev === undefined) delete process.env.ORION_VAULT_ROOT;
      else process.env.ORION_VAULT_ROOT = prev;
    }
  });
});

// ── transition safety — removed canvas actions fail loudly ──────────────────

describe('canvas tool — removed actions (set_content, get_state) fail loudly', () => {
  function getCanvasHandler(deps: ReturnType<typeof createMockDeps>) {
    const canvasTool = deps.tools.find((t) => t.name === 'canvas');
    if (!canvasTool) throw new Error('canvas tool not found');
    return canvasTool.handler;
  }

  it('action=set_content returns a clear unknown-action error (not a silent success)', async () => {
    const deps = createMockDeps();
    createCanvasMcpServer(deps);
    const handler = getCanvasHandler(deps);
    const result = (await handler({ action: 'set_content', content: 'hi' })) as {
      content?: Array<{ type: string; text: string }>;
      isError?: boolean;
      success?: boolean;
    };
    expect(result.isError).toBe(true);
    expect(result.success).not.toBe(true);
    expect(result.content![0].text).toContain('Unknown canvas action');
    expect(result.content![0].text).toContain('set_content');
  });

  it('action=get_state returns a clear unknown-action error (not a silent success)', async () => {
    const deps = createMockDeps();
    createCanvasMcpServer(deps);
    const handler = getCanvasHandler(deps);
    const result = (await handler({ action: 'get_state' })) as {
      content?: Array<{ type: string; text: string }>;
      isError?: boolean;
      success?: boolean;
    };
    expect(result.isError).toBe(true);
    expect(result.success).not.toBe(true);
    expect(result.content![0].text).toContain('Unknown canvas action');
    expect(result.content![0].text).toContain('get_state');
  });
});
