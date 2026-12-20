/**
 * Concurrent Session Reliability -- Phase 1: Memory Subsystem Hardening
 *
 * Tests for 1A, 1B, 1C.
 *
 * 1A: Connection pooling in memory_invoke.rs (pooled DB + cache connections)
 * 1B: Serialize concurrent ONNX inference via Semaphore in routing.rs
 * 1C: Graceful timeout error handling with context (handler.mjs + routing.rs)
 *
 * Since Rust code is not directly testable from Vitest, we verify structural
 * patterns via source inspection (same approach as P0 QW-3a/3b tests).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const MEMORY_INVOKE_RS = join(
  __dirname,
  '../../../src-tauri/src/sidecar/registry/memory_invoke.rs'
);
const ROUTING_RS = join(
  __dirname,
  '../../../src-tauri/src/sidecar/registry/routing.rs'
);
const HANDLER_MJS = join(
  __dirname,
  '../../../src-tauri/sidecar/query/handler.mjs'
);

// ---------------------------------------------------------------------------
// 1A: Connection Pooling in memory_invoke.rs
// ---------------------------------------------------------------------------

describe('1A: Connection Pooling in memory_invoke.rs', () => {
  let source: string;

  beforeEach(() => {
    source = readFileSync(MEMORY_INVOKE_RS, 'utf-8');
  });

  it('1A-1: has a static DB_CONN using Mutex<Option<...>> pattern', () => {
    // The pooled connection should use Mutex<Option<...>> pattern
    // so it can be reset on vault switch (not OnceLock which is permanent).
    // Actual type is Mutex<Option<Arc<Mutex<Connection>>>> to match downstream API signatures.
    expect(source).toMatch(/static\s+DB_CONN\s*:/);
    expect(source).toMatch(/Mutex<Option<Arc<Mutex<Connection>>>>/);
  });

  it('1A-2: has a static CACHE_CONN using Mutex<Option<Connection>>', () => {
    // Embedding cache also needs a pooled connection
    expect(source).toMatch(/static\s+CACHE_CONN\s*:/);
  });

  it('1A-3: has a get_or_open_db helper function', () => {
    // Should have a helper that lazily opens and reuses the DB connection
    expect(source).toMatch(/fn\s+get_or_open_db/);
  });

  it('1A-4: has a get_or_open_cache helper function', () => {
    // Should have a helper that lazily opens and reuses the cache connection
    expect(source).toMatch(/fn\s+get_or_open_cache/);
  });

  it('1A-5: has a public reset_connections function for vault switches', () => {
    // Must be callable from outside for vault switch cleanup
    // pub(crate) fn reset_connections
    expect(source).toMatch(/pub\(crate\)\s+fn\s+reset_connections/);
  });

  it('1A-6: reset_connections sets both connections to None', () => {
    // Reset should clear both pooled connections
    const resetFn = source.match(
      /fn\s+reset_connections[\s\S]*?\n\}/
    );
    expect(resetFn).not.toBeNull();
    expect(resetFn![0]).toContain('DB_CONN');
    expect(resetFn![0]).toContain('CACHE_CONN');
    expect(resetFn![0]).toContain('None');
  });

  it('1A-7: handle_memory_invoke does NOT call open_with_pragmas directly for main DB', () => {
    // The main function body should use get_or_open_db, not open_with_pragmas
    // Extract the handle_memory_invoke function body (non-test version)
    const fnBody = source.match(
      /pub\(crate\)\s+fn\s+handle_memory_invoke\([\s\S]*?^}/m
    );
    expect(fnBody).not.toBeNull();

    // Should NOT have a direct open_with_pragmas for the main DB connection
    // (The old pattern was: let conn = Arc::new(Mutex::new(open_with_pragmas(&db_path)?)))
    // Count direct open_with_pragmas calls -- should only appear in get_or_open helpers, not inline
    const directOpenCalls = (fnBody![0].match(/crate::db::open_with_pragmas/g) || []).length;
    expect(directOpenCalls).toBe(0);
  });

  it('1A-8: uses LazyLock for static initialization (not once_cell crate)', () => {
    // Codebase uses std::sync::LazyLock (Rust 1.88+), not once_cell crate
    expect(source).toContain('LazyLock');
    // Should NOT import from once_cell (not in Cargo.toml)
    expect(source).not.toContain('once_cell');
  });
});

// ---------------------------------------------------------------------------
// 1B: Serialize Concurrent ONNX Inference via Semaphore
// ---------------------------------------------------------------------------

describe('1B: Serialize Concurrent ONNX Inference in routing.rs', () => {
  let source: string;

  beforeEach(() => {
    source = readFileSync(ROUTING_RS, 'utf-8');
  });

  it('1B-1: has a MEMORY_SEMAPHORE static with 1 permit', () => {
    // A semaphore ensures only 1 memory invoke runs at a time
    expect(source).toMatch(/static\s+MEMORY_SEMAPHORE/);
    expect(source).toContain('Semaphore::new(1)');
  });

  it('1B-2: acquires semaphore permit before spawn_blocking', () => {
    // The memory invoke code path should acquire the permit.
    // Match from the enum variant pattern (not comments) to the handler's return.
    const memorySection = source.match(
      /SidecarEvent::InvokeMemoryRequest\s*\{[\s\S]*?return;/
    );
    expect(memorySection).not.toBeNull();
    expect(memorySection![0]).toContain('MEMORY_SEMAPHORE');
    expect(memorySection![0]).toContain('acquire');
  });

  it('1B-3: preserves Phase 0 timeout of 8 seconds (not reverted)', () => {
    const memorySection = source.match(
      /InvokeMemoryRequest[\s\S]*?Duration::from_secs\((\d+)\)/
    );
    expect(memorySection).not.toBeNull();
    expect(memorySection![1]).toBe('8');
  });

  it('1B-4: uses LazyLock for semaphore (not once_cell)', () => {
    // Should use std::sync::LazyLock, consistent with rest of codebase
    expect(source).toContain('LazyLock');
    expect(source).not.toContain('once_cell');
  });

  it('1B-5: timeout wraps semaphore wait and spawn_blocking', () => {
    // The 8s Rust deadline must include semaphore acquisition. Otherwise an
    // ONNX-backed command can wait behind another embedding call until the JS
    // bridge hits its opaque 15s timeout.
    // Match from the enum variant pattern (not comments) to the handler's return.
    const memorySection = source.match(
      /SidecarEvent::InvokeMemoryRequest\s*\{[\s\S]*?return;/
    );
    expect(memorySection).not.toBeNull();
    const text = memorySection![0];

    const timeoutIdx = text.indexOf('timeout(');
    const permitIdx = text.indexOf('_permit');
    const spawnBlockingIdx = text.indexOf('tokio::task::spawn_blocking');
    expect(timeoutIdx).toBeGreaterThan(-1);
    expect(permitIdx).toBeGreaterThan(-1);
    expect(spawnBlockingIdx).toBeGreaterThan(-1);
    expect(timeoutIdx).toBeLessThan(permitIdx);
    expect(permitIdx).toBeLessThan(spawnBlockingIdx);
  });

  it('1B-6: uses explicit ONNX command classification, not memory_* prefix', () => {
    expect(source).toMatch(/fn\s+memory_invoke_needs_onnx/);
    expect(source).toContain('memory_invoke_needs_onnx(&command_name)');
    expect(source).not.toContain('command_name.starts_with("memory_")');
    const classifier = source.match(/fn\s+memory_invoke_needs_onnx[\s\S]*?\n}\n/);
    expect(classifier).not.toBeNull();
    expect(classifier![0]).toContain('"memory_search"');
    expect(classifier![0]).toContain('"memory_store"');
    expect(classifier![0]).not.toContain('"memory_get_by_type"');
    expect(classifier![0]).not.toContain('"memory_search_consolidations"');
  });
});

// ---------------------------------------------------------------------------
// 1C: Graceful Timeout Error Handling
// ---------------------------------------------------------------------------

describe('1C: Graceful Timeout Error Handling', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('1C-1: Rust timeout error includes command name', () => {
    const source = readFileSync(ROUTING_RS, 'utf-8');
    // The timeout error message should include the command_name for debugging
    // [\s\S]*? (not .*?) so the assertion is robust to rustfmt wrapping the
    // timeout arm across multiple lines (the error still includes command_name).
    const timeoutError = source.match(
      /Err\(_\)\s*=>\s*\(\s*None,\s*Some\(([\s\S]*?)\)\)/
    );
    expect(timeoutError).not.toBeNull();
    expect(timeoutError![1]).toContain('command_name');
  });

  it('1C-2: shared memory-enrichment catch includes conversationId', () => {
    const source = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/query/memory-enrichment.mjs'),
      'utf-8'
    );
    const enrichFn = source.match(
      /function\s+triggerMemoryEnrichment[\s\S]*?\.catch\(([\s\S]*?)\);/
    );
    expect(enrichFn).not.toBeNull();
    // The catch block should reference conversationId for debugging
    expect(enrichFn![1]).toContain('conversationId');
  });

  it('1C-3: Rust timeout error message specifies 8s duration', () => {
    const source = readFileSync(ROUTING_RS, 'utf-8');
    // Should say "timed out after 8s" to match the actual timeout value
    expect(source).toContain('timed out after 8s');
  });
});

// ---------------------------------------------------------------------------
// Regression: Phase 0 changes preserved
// ---------------------------------------------------------------------------

describe('Regression: Phase 0 changes are preserved', () => {
  it('P0-reg-1: invoke.mjs uses 15_000 timeout (not the old 30_000)', () => {
    const source = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/memory/invoke.mjs'),
      'utf-8'
    );
    // Bumped 10_000 → 15_000 in 7c03a5ab (invoke diagnostics hardening)
    expect(source).toContain('15_000');
    expect(source).not.toMatch(/timeoutMs\s*\|\|\s*30_000/);
  });

  it('P0-reg-2: invoke.mjs still uses crypto.randomUUID (not Date.now)', () => {
    const source = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/memory/invoke.mjs'),
      'utf-8'
    );
    expect(source).toContain('crypto.randomUUID()');
    expect(source).not.toMatch(/inv_\$\{Date\.now\(\)/);
  });

  it('P0-reg-3: routing.rs timeout is 8s (not 25s)', () => {
    const source = readFileSync(ROUTING_RS, 'utf-8');
    const memorySection = source.match(
      /InvokeMemoryRequest[\s\S]*?Duration::from_secs\((\d+)\)/
    );
    expect(memorySection).not.toBeNull();
    expect(memorySection![1]).toBe('8');
  });
});
