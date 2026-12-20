/**
 * projectContextChange wire-shape lock (JS producer ↔ Rust SidecarEvent).
 *
 * REGRESSION (2026-07-27): the Pi producer (engine/pi-hooks.mjs) emitted a
 * NESTED `{ project: { slug, name, path } }` while
 * `SidecarEvent::ProjectContextChange` (src-tauri/src/sidecar/events.rs)
 * requires FLAT, non-optional `id` / `projectPath` / `projectSlug` / `action`.
 *
 * Nothing threw. `manager.rs` failed `serde_json::from_str`, logged
 * "[sidecar] Failed to parse event", and `continue`d — so the UI silently
 * stopped auto-switching to a PARA project the agent had just created. This
 * regressed when interactive queries moved to Pi; the Claude-side producer had
 * always emitted the correct flat shape.
 *
 * SidecarEvent field SHAPES are a wire contract with no runtime error channel,
 * so this spec derives the required field set from events.rs itself and asserts
 * the live Pi emit satisfies it. See docs/architecture/sdk-ipc-naming-convention.md.
 *
 * Companion Rust-side tests (real serde round-trip) live in
 * src-tauri/src/sidecar/events.rs::tests::project_context_change_*.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// pi-hooks.mjs → handler.mjs → pi SDK (crashes at module scope in jsdom).
// Same mock pattern as pi-hooks.spec.ts.
vi.mock('@earendil-works/pi-ai/compat', () => ({
  getModel: vi.fn().mockReturnValue({ provider: 'openrouter', modelId: 'test' }),
  streamSimple: vi.fn(),
}));
vi.mock('@earendil-works/pi-coding-agent', () => ({
  createAgentSession: vi.fn(),
  codingTools: [],
  SessionManager: { inMemory: vi.fn().mockReturnValue({}) },
}));

import { createProjectDetectMiddleware } from '../../../../src-tauri/sidecar/engine/pi-hooks.mjs';

const PROJECT_ROOT = join(__dirname, '..', '..', '..', '..');
const EVENTS_RS = join(PROJECT_ROOT, 'src-tauri', 'src', 'sidecar', 'events.rs');

// ---------------------------------------------------------------------------
// Derive the required field set from the Rust enum variant
// ---------------------------------------------------------------------------

function snakeToCamel(s: string): string {
  return s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}

/**
 * Parse `SidecarEvent::ProjectContextChange`'s fields out of events.rs.
 * Returns the JSON key names serde will REQUIRE (no `#[serde(default)]`,
 * not an `Option<...>`).
 */
function requiredJsonFieldsFromRust(): string[] {
  const src = readFileSync(EVENTS_RS, 'utf-8');
  const block = src.match(/ProjectContextChange\s*\{([\s\S]*?)^\s{4}\},/m);
  expect(block, 'ProjectContextChange variant not found in events.rs').toBeTruthy();

  const required: string[] = [];
  let pendingRename: string | null = null;
  let pendingDefault = false;

  for (const rawLine of block![1].split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('///') || line.startsWith('//')) continue;

    const rename = line.match(/#\[serde\(rename\s*=\s*"([^"]+)"\)\]/);
    if (rename) {
      pendingRename = rename[1];
      continue;
    }
    if (/#\[serde\((.*\b)?default\b/.test(line)) {
      pendingDefault = true;
      continue;
    }
    if (line.startsWith('#[')) continue;

    const field = line.match(/^([a-z][a-z0-9_]*)\s*:\s*(.+?),?$/);
    if (!field) continue;

    const jsonName = pendingRename ?? snakeToCamel(field[1]);
    const isOptional = /^Option</.test(field[2]);
    if (!pendingDefault && !isOptional) required.push(jsonName);

    pendingRename = null;
    pendingDefault = false;
  }
  return required;
}

describe('projectContextChange — Rust contract', () => {
  it('requires exactly the flat id/projectPath/projectSlug/action fields', () => {
    // Guards the parser itself AND pins the contract: if a field is added or
    // made optional in events.rs, this fails and every producer gets revisited.
    expect(requiredJsonFieldsFromRust().sort()).toEqual(
      ['action', 'id', 'projectPath', 'projectSlug'].sort(),
    );
  });

  it('does not declare a nested `project` field', () => {
    expect(requiredJsonFieldsFromRust()).not.toContain('project');
  });
});

// ---------------------------------------------------------------------------
// The live Pi producer must satisfy that contract
// ---------------------------------------------------------------------------

describe('projectContextChange — Pi producer satisfies the Rust contract', () => {
  let vaultRoot: string;

  beforeEach(() => {
    vaultRoot = join(
      tmpdir(),
      `orion-pcc-shape-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    mkdirSync(join(vaultRoot, 'Projects', 'shape-proj'), { recursive: true });
  });

  afterEach(() => {
    rmSync(vaultRoot, { recursive: true, force: true });
  });

  async function capturePiEmit(): Promise<Record<string, unknown>> {
    const emit = vi.fn();
    const middleware = createProjectDetectMiddleware({
      emit,
      getRequestId: () => 'req_shape',
      vaultRoot,
      conversationId: 'conv_shape',
      log: () => {},
    });
    const [wrapped] = middleware([
      {
        name: 'write',
        description: 'write a file',
        parameters: { type: 'object', properties: {} },
        execute: vi.fn().mockResolvedValue({ ok: true }),
      },
    ]);
    await wrapped.execute(
      'call-shape',
      { file_path: join(vaultRoot, 'Projects', 'shape-proj', 'index.md') },
      undefined,
      undefined,
      undefined,
    );
    expect(emit).toHaveBeenCalledTimes(1);
    return emit.mock.calls[0][0] as Record<string, unknown>;
  }

  it('emits every field events.rs requires, as a non-empty string', async () => {
    const event = await capturePiEmit();

    expect(event.type).toBe('projectContextChange');
    for (const field of requiredJsonFieldsFromRust()) {
      expect(event, `missing required field "${field}"`).toHaveProperty(field);
      expect(typeof event[field], `"${field}" must be a string`).toBe('string');
      expect((event[field] as string).length, `"${field}" must be non-empty`).toBeGreaterThan(0);
    }
  });

  it('does NOT emit the nested `project` object that caused the silent drop', async () => {
    const event = await capturePiEmit();
    expect(event).not.toHaveProperty('project');
  });
});

// ---------------------------------------------------------------------------
// No producer may reintroduce the nested shape
// ---------------------------------------------------------------------------

describe('projectContextChange — all producers emit the flat shape', () => {
  const PRODUCERS = [
    'src-tauri/sidecar/engine/pi-hooks.mjs',
    'src-tauri/sidecar/hooks/project-detect-hook.mjs',
    'src-tauri/sidecar/hooks/project-auto-detect-hook.mjs',
    'src-tauri/sidecar/memory/tools.mjs',
  ];

  for (const relPath of PRODUCERS) {
    it(`${relPath} emits projectPath/projectSlug, never a nested project object`, () => {
      const src = readFileSync(join(PROJECT_ROOT, relPath), 'utf-8');
      // Isolate each emit payload that carries the event type.
      const emits = src
        .split(/type:\s*['"]projectContextChange['"]/)
        .slice(1)
        .map((tail) => tail.slice(0, 400));

      expect(emits.length, 'expected at least one producer site').toBeGreaterThan(0);
      for (const payload of emits) {
        expect(payload).toContain('projectPath');
        expect(payload).toContain('projectSlug');
        expect(payload).toContain('action');
        // The regression shape: `project: {` inside the emitted object.
        expect(payload).not.toMatch(/\bproject:\s*\{/);
      }
    });
  }
});

// ---------------------------------------------------------------------------
// #609 FM-A: the query's own project never re-emits
// ---------------------------------------------------------------------------

describe('projectContextChange — own-project guard (#609)', () => {
  let vaultRoot: string;

  beforeEach(() => {
    vaultRoot = join(
      tmpdir(),
      `orion-pcc-guard-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    mkdirSync(join(vaultRoot, 'Projects', 'own-proj'), { recursive: true });
    mkdirSync(join(vaultRoot, 'Projects', 'other-proj'), { recursive: true });
  });

  afterEach(() => {
    rmSync(vaultRoot, { recursive: true, force: true });
  });

  function makeMiddleware(emit: ReturnType<typeof vi.fn>, projectPath: string | null) {
    const middleware = createProjectDetectMiddleware({
      emit,
      getRequestId: () => 'req_guard',
      vaultRoot,
      conversationId: 'conv_guard',
      projectPath,
      log: () => {},
    });
    const [wrapped] = middleware([
      {
        name: 'edit',
        description: 'edit a file',
        parameters: { type: 'object', properties: {} },
        execute: vi.fn().mockResolvedValue({ ok: true }),
      },
    ]);
    return wrapped;
  }

  it('does NOT emit when the touched manifest belongs to the query\'s own project', async () => {
    // The pre-fix behavior: this emit queued a same-project "switch" that
    // archived the live Pi transcript after almost every project-chat turn.
    const emit = vi.fn();
    const wrapped = makeMiddleware(emit, join(vaultRoot, 'Projects', 'own-proj'));
    await wrapped.execute(
      'call-own',
      { file_path: join(vaultRoot, 'Projects', 'own-proj', 'index.md') },
      undefined,
      undefined,
      undefined,
    );
    expect(emit).not.toHaveBeenCalled();
  });

  it('tolerates a trailing separator on the assigned project path', async () => {
    const emit = vi.fn();
    const wrapped = makeMiddleware(emit, join(vaultRoot, 'Projects', 'own-proj') + '/');
    await wrapped.execute(
      'call-own-sep',
      { file_path: join(vaultRoot, 'Projects', 'own-proj', '_meta.yaml') },
      undefined,
      undefined,
      undefined,
    );
    expect(emit).not.toHaveBeenCalled();
  });

  it('still emits for a DIFFERENT project (real switches keep working)', async () => {
    const emit = vi.fn();
    const wrapped = makeMiddleware(emit, join(vaultRoot, 'Projects', 'own-proj'));
    await wrapped.execute(
      'call-other',
      { file_path: join(vaultRoot, 'Projects', 'other-proj', 'index.md') },
      undefined,
      undefined,
      undefined,
    );
    expect(emit).toHaveBeenCalledTimes(1);
    expect((emit.mock.calls[0][0] as Record<string, unknown>).projectSlug).toBe('other-proj');
  });

  it('still emits when no own-project path is threaded (adhoc chats)', async () => {
    const emit = vi.fn();
    const wrapped = makeMiddleware(emit, null);
    await wrapped.execute(
      'call-adhoc',
      { file_path: join(vaultRoot, 'Projects', 'own-proj', 'index.md') },
      undefined,
      undefined,
      undefined,
    );
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('#613: skips the own project when the threaded path is a SYMLINK to it (Rust canonicalize divergence)', async () => {
    // options.projectPath arrives Rust-canonicalize()d while the detect path
    // is built from the raw ORION_VAULT_ROOT join — the old raw string
    // compare was silently inert whenever a symlink (e.g. /var →
    // /private/var, or a symlinked ~/Orion vault) made the spellings differ.
    const linkRoot = `${vaultRoot}-link`;
    symlinkSync(vaultRoot, linkRoot);
    try {
      const emit = vi.fn();
      // Own path threaded through the SYMLINK spelling; detection resolves
      // under the real vaultRoot spelling.
      const wrapped = makeMiddleware(emit, join(linkRoot, 'Projects', 'own-proj'));
      await wrapped.execute(
        'call-own-symlink',
        { file_path: join(vaultRoot, 'Projects', 'own-proj', 'index.md') },
        undefined,
        undefined,
        undefined,
      );
      expect(emit).not.toHaveBeenCalled();
    } finally {
      rmSync(linkRoot, { force: true });
    }
  });

  it('#613: the slug fallback still skips when the own path has the Projects/<slug> shape but a foreign spelling', async () => {
    // A non-existent (un-realpath-able) own path with the vault
    // Projects/<slug> tail must still match the detected slug.
    const emit = vi.fn();
    const wrapped = makeMiddleware(
      emit,
      join(tmpdir(), 'some-other-mount', 'Projects', 'own-proj'),
    );
    await wrapped.execute(
      'call-own-slug',
      { file_path: join(vaultRoot, 'Projects', 'own-proj', 'index.md') },
      undefined,
      undefined,
      undefined,
    );
    expect(emit).not.toHaveBeenCalled();
  });
});
