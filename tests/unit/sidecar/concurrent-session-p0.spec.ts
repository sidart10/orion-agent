/**
 * Concurrent Session Reliability — Phase 0 Quick Wins
 *
 * Tests for QW-1 through QW-4.
 *
 * QW-1: Session briefing hook dedup guard
 * QW-2: Jitter before triggerMemoryEnrichment()
 * QW-3: Reduced memory invoke timeouts
 * QW-4: UUID-based invoke IDs (no collision risk)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, writeFileSync, unlinkSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// ---------------------------------------------------------------------------
// QW-1: Session Briefing Hook Dedup Guard
// ---------------------------------------------------------------------------

describe('QW-1: Session Briefing Hook Dedup Guard', () => {
  const cacheDir = join(tmpdir(), 'orion-test-briefing-dedup-' + process.pid);

  beforeEach(() => {
    vi.restoreAllMocks();
    mkdirSync(cacheDir, { recursive: true });
  });

  afterEach(() => {
    // Clean up marker files
    try {
      const files = require('node:fs').readdirSync(cacheDir);
      for (const f of files) unlinkSync(join(cacheDir, f));
      require('node:fs').rmdirSync(cacheDir);
    } catch { /* best effort */ }
  });

  it('QW-1a: should skip briefing when marker file exists within 1 hour', async () => {
    // Write a fresh marker file (timestamp within last hour)
    const sessionId = 'test-session-123';
    const markerPath = join(cacheDir, `session-briefing-${sessionId}.json`);
    writeFileSync(markerPath, JSON.stringify({ ts: Date.now(), sessionId }));

    // The hook should have a dedup check function we can test
    const mod = await import(
      '../../../src-tauri/sidecar/hooks/session-briefing-hook.mjs'
    );

    // shouldSkipBriefing should return true when marker is fresh
    expect(mod.shouldSkipBriefing(cacheDir, sessionId)).toBe(true);
  });

  it('QW-1b: should NOT skip briefing when marker file is older than 1 hour', async () => {
    const sessionId = 'test-session-old';
    const markerPath = join(cacheDir, `session-briefing-${sessionId}.json`);
    // Write marker with timestamp > 1 hour ago
    const oneHourAgoMs = Date.now() - (61 * 60 * 1000);
    writeFileSync(markerPath, JSON.stringify({ ts: oneHourAgoMs, sessionId }));

    const mod = await import(
      '../../../src-tauri/sidecar/hooks/session-briefing-hook.mjs'
    );

    expect(mod.shouldSkipBriefing(cacheDir, sessionId)).toBe(false);
  });

  it('QW-1c: should NOT skip briefing when no marker file exists', async () => {
    const mod = await import(
      '../../../src-tauri/sidecar/hooks/session-briefing-hook.mjs'
    );

    expect(mod.shouldSkipBriefing(cacheDir, 'nonexistent-session')).toBe(false);
  });

  it('QW-1d: writeBriefingMarker creates marker file with correct shape', async () => {
    const sessionId = 'test-session-write';
    const mod = await import(
      '../../../src-tauri/sidecar/hooks/session-briefing-hook.mjs'
    );

    mod.writeBriefingMarker(cacheDir, sessionId);

    const markerPath = join(cacheDir, `session-briefing-${sessionId}.json`);
    expect(existsSync(markerPath)).toBe(true);

    const data = JSON.parse(readFileSync(markerPath, 'utf-8'));
    expect(data.sessionId).toBe(sessionId);
    expect(typeof data.ts).toBe('number');
    expect(data.ts).toBeGreaterThan(Date.now() - 5000); // written within last 5s
  });
});

// ---------------------------------------------------------------------------
// QW-2: Jitter Before shared memory-enrichment scheduling
// ---------------------------------------------------------------------------

describe('QW-2: Shared memory-enrichment jitter', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('QW-2a: the Pi finalize path delegates to the shared scheduler and the scheduler owns the timeout', async () => {
    // Spec 9 Task 12: this used to read query/finalize-query-success.mjs (the
    // Claude success path). Pi's equivalent lives in
    // engine/pi-query-lifecycle.mjs — same invariant: call the shared
    // scheduler, never inline a timeout.
    const { readFileSync } = await import('node:fs');
    const lifecycleSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/engine/pi-query-lifecycle.mjs'),
      'utf-8'
    );
    const enrichmentSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/query/memory-enrichment.mjs'),
      'utf-8'
    );

    expect(lifecycleSource).toContain(
      'import { scheduleMemoryEnrichment } from "../query/memory-enrichment.mjs"'
    );
    // Indentation-agnostic: match from the call through its closing `});`
    // without hard-coding the current prettier indent level.
    const enrichmentCallSite = lifecycleSource.match(
      /scheduleMemoryEnrichment\(\{[\s\S]*?\n\s*\}\);/
    );
    expect(enrichmentCallSite).not.toBeNull();
    expect(enrichmentCallSite![0]).not.toContain('setTimeout');
    expect(enrichmentSource).toContain('setTimeout(() =>');
  });

  it('QW-2b: jitter value is between 0 and 2000ms', () => {
    // Verify the jitter range pattern exists in the code
    const { readFileSync } = require('node:fs');
    const enrichmentSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/query/memory-enrichment.mjs'),
      'utf-8'
    );

    // Should contain Math.random() * 2000 pattern for jitter
    const jitterPattern = enrichmentSource.match(
      /Math\.floor\(Math\.random\(\)\s*\*\s*2000\)/
    );
    expect(jitterPattern).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// QW-3: Reduced Memory Invoke Timeouts
// ---------------------------------------------------------------------------

describe('QW-3: Reduced Memory Invoke Timeouts', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('QW-3a: JS default timeout is 15 seconds (not 30)', async () => {
    const mockEmit = vi.fn();
    const { createInvokeBridge } = await import(
      '../../../src-tauri/sidecar/memory/invoke.mjs'
    );

    // Create bridge with NO custom timeout — should use default
    const bridge = createInvokeBridge(mockEmit);
    const startTime = Date.now();

    // This should timeout after ~10s, not 30s
    // We use a shorter timeout for the test by checking the source code
    const { readFileSync } = await import('node:fs');
    const invokeSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/memory/invoke.mjs'),
      'utf-8'
    );

    // Verify the default timeout is 15_000 (bumped from 10_000 in 7c03a5ab
    // — invoke diagnostics hardening; still well under the old 30_000)
    expect(invokeSource).toContain('15_000');
    expect(invokeSource).not.toMatch(/timeoutMs\s*\|\|\s*30_000/);
  });

  it('QW-3b: Rust timeout is 8 seconds (verified via source)', async () => {
    const { readFileSync } = await import('node:fs');
    const routingSource = readFileSync(
      join(__dirname, '../../../src-tauri/src/sidecar/registry/routing.rs'),
      'utf-8'
    );

    // Should contain Duration::from_secs(8)
    expect(routingSource).toContain('Duration::from_secs(8)');
    // Should NOT contain the old 25s timeout for memory invoke
    // (Note: other timeouts may use 25s, so we check specifically near memory_invoke)
    const memoryInvokeSection = routingSource.match(
      /InvokeMemoryRequest[\s\S]*?Duration::from_secs\((\d+)\)/
    );
    expect(memoryInvokeSection).not.toBeNull();
    expect(memoryInvokeSection![1]).toBe('8');
  });
});

// ---------------------------------------------------------------------------
// QW-4: UUID-Based Invoke IDs
// ---------------------------------------------------------------------------

describe('QW-4: UUID-Based Invoke IDs', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('QW-4a: invoke IDs use crypto.randomUUID format', async () => {
    const mockEmit = vi.fn();
    const { createInvokeBridge } = await import(
      '../../../src-tauri/sidecar/memory/invoke.mjs'
    );

    const bridge = createInvokeBridge(mockEmit);

    // Fire an invoke to capture the generated ID
    const resultPromise = bridge.invoke('memory_search', { query: 'test' });

    const emittedPayload = mockEmit.mock.calls[0][0];
    const id = emittedPayload.id;

    // UUID format: inv_xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
    expect(id).toMatch(/^inv_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

    // Resolve promise to avoid hanging
    bridge.handleResult({ id, result: [], error: null });
    await resultPromise;
  });

  it('QW-4b: two concurrent invokes produce different IDs', async () => {
    const mockEmit = vi.fn();
    const { createInvokeBridge } = await import(
      '../../../src-tauri/sidecar/memory/invoke.mjs'
    );

    const bridge = createInvokeBridge(mockEmit);

    // Fire two invokes simultaneously
    const p1 = bridge.invoke('memory_search', { query: 'test1' });
    const p2 = bridge.invoke('memory_search', { query: 'test2' });

    expect(mockEmit).toHaveBeenCalledTimes(2);
    const id1 = mockEmit.mock.calls[0][0].id;
    const id2 = mockEmit.mock.calls[1][0].id;

    expect(id1).not.toBe(id2);

    // Resolve both
    bridge.handleResult({ id: id1, result: [], error: null });
    bridge.handleResult({ id: id2, result: [], error: null });
    await Promise.all([p1, p2]);
  });

  it('QW-4c: invoke source code does NOT use Date.now() for ID generation', async () => {
    const { readFileSync } = await import('node:fs');
    const invokeSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/memory/invoke.mjs'),
      'utf-8'
    );

    // The old pattern used Date.now() — should be replaced
    expect(invokeSource).not.toMatch(/inv_\$\{Date\.now\(\)/);
    // Should use crypto.randomUUID
    expect(invokeSource).toMatch(/crypto\.randomUUID\(\)/);
  });
});
