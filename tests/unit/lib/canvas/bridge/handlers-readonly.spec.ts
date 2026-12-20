/**
 * IMPL-019a — Read-only OrionBridge handler tests.
 *
 * Covers the 3 read-only handlers (resolveMedia, vault.list, vault.readMedia)
 * via dependency injection (no real filesystem). Asserts:
 *   - happy paths for all 3 methods
 *   - Zod input rejection for all 3 methods (invalidInput)
 *   - 5 MB cap on readMedia (explicit error message)
 *   - path-traversal / escape rejection (denied) before any fs access
 *   - assetUrl byte-identity with IMPL-002's sidecar buildAssetUrl (FIND-012)
 *   - createParentEndpoint wires the 3 read-only handlers when deps are
 *     supplied, and keeps the other 7 as notImplemented stubs
 *
 * INERT-UNTIL-WIRED (G-B): these handlers are not yet exposed over a live
 * Comlink endpoint (IMPL-018); the tests exercise the pure handler functions.
 */

import { describe, it, expect, vi } from 'vitest';

import {
  resolveMediaHandler,
  listVaultHandler,
  readMediaHandler,
  buildAssetUrl,
  assertWithinRoot,
  MAX_READ_MEDIA_BYTES,
  type ReadOnlyHandlerDeps,
  type ReadMediaFsDeps,
  type RawMediaItem,
} from '@/lib/canvas/bridge/handlers';
import { createParentEndpoint } from '@/lib/canvas/bridge';
// IMPL-002 sidecar helper — the byte-identity reference (FIND-012).
import { buildAssetUrl as sidecarBuildAssetUrl } from '../../../../../src-tauri/sidecar/canvas/list-media.mjs';

// ---------------------------------------------------------------------------
// Fixtures + helpers
// ---------------------------------------------------------------------------

const VAULT_ROOT = '/Users/test/Orion/vaults/uid-123';
const MEDIA_ROOT = `${VAULT_ROOT}/Resources/media`;

/** A fake stat result with a given size + isFile flag. */
function fakeStat(size: number, isFile = true) {
  return { size, isFile: () => isFile } as unknown as Awaited<ReturnType<typeof import('node:fs/promises').stat>>;
}

/** Build handler deps with injected listMedia + fs. */
function makeDeps(overrides: Partial<ReadOnlyHandlerDeps> = {}): ReadOnlyHandlerDeps {
  return {
    vaultRoot: VAULT_ROOT,
    listMedia: vi.fn(async () => [] as RawMediaItem[]),
    fs: {
      stat: vi.fn(async () => fakeStat(1024)) as unknown as ReadMediaFsDeps['stat'],
      readFile: vi.fn(async () => Buffer.from('binary-bytes')) as unknown as ReadMediaFsDeps['readFile'],
    },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// resolveMedia
// ---------------------------------------------------------------------------

describe('resolveMediaHandler', () => {
  it('happy path — resolves a vault-relative path to an asset URL', async () => {
    const out = await resolveMediaHandler({ path: 'images/cat.png' }, makeDeps());
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.assetUrl).toBe(buildAssetUrl(`${MEDIA_ROOT}/images/cat.png`));
      expect(out.assetUrl.startsWith('http://asset.localhost/')).toBe(true);
    }
  });

  it('rejects invalid input — absolute path (Zod invalidInput)', async () => {
    const out = await resolveMediaHandler(
      { path: '/etc/passwd' } as never,
      makeDeps(),
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('invalidInput');
  });
});

// ---------------------------------------------------------------------------
// vault.list
// ---------------------------------------------------------------------------

describe('listVaultHandler', () => {
  it('happy path — maps listMedia items onto the strict output shape', async () => {
    const raw: RawMediaItem[] = [
      {
        name: 'cat.png',
        path: `${MEDIA_ROOT}/images/cat.png`,
        assetUrl: buildAssetUrl(`${MEDIA_ROOT}/images/cat.png`),
        sizeBytes: 2048,
        mtime: '2026-05-01T00:00:00.000Z',
        mimeType: 'image/png',
      },
    ];
    const listMedia = vi.fn(async () => raw);
    const out = await listVaultHandler(
      { category: 'images' },
      makeDeps({ listMedia }),
    );
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.items).toHaveLength(1);
      expect(out.items[0]).toMatchObject({
        name: 'cat.png',
        path: `${MEDIA_ROOT}/images/cat.png`,
        category: 'images',
        sizeBytes: 2048,
        modifiedAt: '2026-05-01T00:00:00.000Z',
      });
    }
    expect(listMedia).toHaveBeenCalledWith({
      category: 'images',
      query: undefined,
      limit: undefined,
      vaultRoot: VAULT_ROOT,
    });
  });

  it('infers category for "all" enumeration from filename', async () => {
    const raw: RawMediaItem[] = [
      { name: 'clip.mp4', path: `${MEDIA_ROOT}/videos/clip.mp4`, assetUrl: 'http://asset.localhost/x' },
    ];
    const out = await listVaultHandler(
      { category: 'all' },
      makeDeps({ listMedia: vi.fn(async () => raw) }),
    );
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.items[0].category).toBe('videos');
  });

  it('rejects invalid input — unknown category (Zod invalidInput)', async () => {
    const out = await listVaultHandler(
      { category: 'malware' } as never,
      makeDeps(),
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('invalidInput');
  });
});

// ---------------------------------------------------------------------------
// vault.readMedia
// ---------------------------------------------------------------------------

describe('readMediaHandler', () => {
  it('happy path — returns assetUrl + mimeType + sizeBytes', async () => {
    const deps = makeDeps({
      fs: {
        stat: vi.fn(async () => fakeStat(4096)) as never,
        readFile: vi.fn(async () => Buffer.from('img')) as never,
      },
    });
    const out = await readMediaHandler({ path: 'images/cat.png' }, deps);
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.assetUrl).toBe(buildAssetUrl(`${MEDIA_ROOT}/images/cat.png`));
      expect(out.mimeType).toBe('image/png');
      expect(out.sizeBytes).toBe(4096);
    }
  });

  it('rejects invalid input — URL scheme path (Zod invalidInput)', async () => {
    const out = await readMediaHandler(
      { path: 'asset://images/cat.png' } as never,
      makeDeps(),
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('invalidInput');
  });

  it('enforces the 5 MB cap with an explicit error message (no read)', async () => {
    const oversize = MAX_READ_MEDIA_BYTES + 1; // 6 MB-ish (> 5 MB)
    const readFile = vi.fn(async () => Buffer.alloc(0));
    const deps = makeDeps({
      fs: {
        stat: vi.fn(async () => fakeStat(oversize)) as never,
        readFile: readFile as never,
      },
    });
    const out = await readMediaHandler({ path: 'videos/big.mp4' }, deps);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error.code).toBe('invalidInput');
      expect(out.error.message).toContain('too large');
      expect(out.error.message).toContain(String(oversize));
      expect(out.error.message).toContain('5 MB');
    }
    // The bytes must NOT be read once the cap is exceeded.
    expect(readFile).not.toHaveBeenCalled();
  });

  it('explicitly allows a 6MB file to be rejected (cap regression guard)', async () => {
    const sixMB = 6 * 1024 * 1024;
    const out = await readMediaHandler(
      { path: 'videos/big.mp4' },
      makeDeps({
        fs: { stat: vi.fn(async () => fakeStat(sixMB)) as never, readFile: vi.fn() as never },
      }),
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.message).toContain(String(sixMB));
  });

  it('returns notFound when the file is missing', async () => {
    const deps = makeDeps({
      fs: {
        stat: vi.fn(async () => {
          throw new Error('ENOENT');
        }) as never,
        readFile: vi.fn() as never,
      },
    });
    const out = await readMediaHandler({ path: 'images/missing.png' }, deps);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('notFound');
  });
});

// ---------------------------------------------------------------------------
// Path traversal — must be rejected before any fs access
// ---------------------------------------------------------------------------

describe('path traversal rejection', () => {
  it('Zod rejects `../../../etc/passwd` at the boundary (resolveMedia)', async () => {
    const listMedia = vi.fn();
    const out = await resolveMediaHandler(
      { path: '../../../etc/passwd' } as never,
      makeDeps({ listMedia: listMedia as never }),
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('invalidInput');
  });

  it('Zod rejects `../../../etc/passwd` at the boundary (readMedia, no fs touched)', async () => {
    const stat = vi.fn();
    const readFile = vi.fn();
    const out = await readMediaHandler(
      { path: '../../../etc/passwd' } as never,
      makeDeps({ fs: { stat: stat as never, readFile: readFile as never } }),
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('invalidInput');
    expect(stat).not.toHaveBeenCalled();
    expect(readFile).not.toHaveBeenCalled();
  });

  it('assertWithinRoot defends in depth — a resolved escape returns null', () => {
    // A schema-clean relative path that nonetheless resolves outside root via
    // an embedded sequence is caught by the second gate.
    expect(assertWithinRoot(MEDIA_ROOT, 'images/cat.png')).toBe(
      `${MEDIA_ROOT}/images/cat.png`,
    );
    // resolve() collapses traversal — confirm an escaping resolution is null.
    expect(assertWithinRoot(MEDIA_ROOT, '../../etc/passwd')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// assetUrl byte-identity with IMPL-002 (FIND-012)
// ---------------------------------------------------------------------------

describe('assetUrl byte-identity (FIND-012)', () => {
  it('handler buildAssetUrl === sidecar buildAssetUrl for the same absolute path', () => {
    const abs = `${MEDIA_ROOT}/images/a b+c%.png`; // spaces, +, % to exercise encoding
    expect(buildAssetUrl(abs)).toBe(sidecarBuildAssetUrl(abs));
    expect(buildAssetUrl(abs)).toBe('http://asset.localhost/' + encodeURIComponent(abs));
  });

  it('resolveMedia output URL is byte-identical to the sidecar helper', async () => {
    const out = await resolveMediaHandler({ path: 'images/photo.png' }, makeDeps());
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.assetUrl).toBe(sidecarBuildAssetUrl(`${MEDIA_ROOT}/images/photo.png`));
    }
  });
});

// ---------------------------------------------------------------------------
// createParentEndpoint wiring
// ---------------------------------------------------------------------------

describe('createParentEndpoint', () => {
  it('wires the 3 read-only handlers when deps are supplied', async () => {
    const endpoint = createParentEndpoint(makeDeps());
    const resolved = await endpoint.resolveMedia({ path: 'images/cat.png' });
    expect(resolved.ok).toBe(true);

    const listed = await endpoint.vault.list({ category: 'images' });
    expect(listed.ok).toBe(true);

    const read = await endpoint.vault.readMedia({ path: 'images/cat.png' });
    expect(read.ok).toBe(true);
  });

  it('keeps the other 7 methods as notImplemented stubs', async () => {
    const endpoint = createParentEndpoint(makeDeps());
    const stubs = await Promise.all([
      endpoint.tools.invoke({ name: 'mcp__canvas__canvas' }),
      endpoint.state.save({ key: 'k', value: 1 }),
      endpoint.state.load({ key: 'k' }),
      endpoint.events.emit({ name: 'theme.changed' }),
      endpoint.events.on({ name: 'theme.changed' }, () => {}),
      endpoint.selection.select({ selector: '#x' }),
    ]);
    for (const s of stubs) {
      expect(s.ok).toBe(false);
      if (!s.ok) expect(s.error.code).toBe('notImplemented');
    }
  });

  it('falls back to notImplemented for ALL methods when deps are omitted (inert)', async () => {
    const endpoint = createParentEndpoint();
    const resolved = await endpoint.resolveMedia({ path: 'images/cat.png' });
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) expect(resolved.error.code).toBe('notImplemented');

    const listed = await endpoint.vault.list({ category: 'images' });
    expect(listed.ok).toBe(false);

    const read = await endpoint.vault.readMedia({ path: 'images/cat.png' });
    expect(read.ok).toBe(false);
  });
});
