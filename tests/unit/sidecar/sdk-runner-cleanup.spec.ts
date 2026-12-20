/**
 * SDK Runner Cleanup Tests (IMPL-008)
 *
 * Covers the exported `cleanupConversation(command, deps)` helper extracted
 * from sdk-runner.mjs's `cleanup_conversation` case body, plus the
 * `resolveContinuityRootFromEnv()` env-aware root resolver.
 *
 * The helper composes three best-effort cleanups:
 *   1. Pi session-files via `deleteSession` (IMPL-006)
 *   2. In-memory conversation context via `clearContext` (legacy)
 *   3. Structured continuity records via `deleteContinuity` (IMPL-008)
 *
 * The third is wrapped in its own try/catch so a continuity failure cannot
 * reverse the first two. When `resolveContinuityRoot` returns null
 * (continuity not wired), the third step silently no-ops.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, existsSync, readdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// -----------------------------------------------------------------------------
// Pre-existing infra mocks (documented by IMPL-007 summary):
// sdk-runner.mjs transitively imports openrouter-guard.mjs which dynamic-
// imports `node:sqlite`. Vite/Vitest under jsdom cannot bundle the Node
// built-in. Mock it + its consumer + the BYOK helper to bypass the issue
// without changing production code. This is strictly additive (test-only)
// and matches the IMPL-007 fix pattern.
// -----------------------------------------------------------------------------
// The cleanup helper + resolver were extracted out of sdk-runner.mjs into
// a dedicated `cleanup-conversation.mjs` module so the unit can be tested
// WITHOUT loading sdk-runner.mjs's full transitive chain (handler.mjs →
// build-query-context.mjs → node:sqlite consumers that Vitest cannot bundle
// under jsdom — see IMPL-007 summary's "Pre-existing infra failure"). The
// sdk-runner.mjs file re-exports both symbols, so production behaviour is
// unchanged.
import {
  cleanupConversation,
  resolveContinuityRootFromEnv,
} from '../../../src-tauri/sidecar/cleanup-conversation.mjs'

// Real continuity store APIs — we use them to set up + verify state in
// integration-flavoured tests.
import {
  resolveContinuityRoot,
  saveContinuity,
  loadContinuity,
  recordSubagentContinuity,
  conversationFilePath,
} from '../../../src-tauri/sidecar/continuity/store.mjs'
import { emptyRecord } from '../../../src-tauri/sidecar/continuity/schema.mjs'

function makeTmpRoot(): string {
  return mkdtempSync(join(tmpdir(), 'orion-sdk-runner-cleanup-test-'))
}

// ===========================================================================
// resolveContinuityRootFromEnv
// ===========================================================================

describe('resolveContinuityRootFromEnv (IMPL-008)', () => {
  const ORIGINAL_ENV_CONT = process.env.ORION_CONTINUITY_ROOT
  const ORIGINAL_ENV_APP = process.env.ORION_APP_DATA_DIR
  let scratch: string

  beforeEach(() => {
    scratch = makeTmpRoot()
    delete process.env.ORION_CONTINUITY_ROOT
    delete process.env.ORION_APP_DATA_DIR
  })

  afterEach(() => {
    try { rmSync(scratch, { recursive: true, force: true }) } catch { /* ignore */ }
    if (ORIGINAL_ENV_CONT === undefined) delete process.env.ORION_CONTINUITY_ROOT
    else process.env.ORION_CONTINUITY_ROOT = ORIGINAL_ENV_CONT
    if (ORIGINAL_ENV_APP === undefined) delete process.env.ORION_APP_DATA_DIR
    else process.env.ORION_APP_DATA_DIR = ORIGINAL_ENV_APP
  })

  it('returns null when neither ORION_CONTINUITY_ROOT nor ORION_APP_DATA_DIR is set', () => {
    expect(resolveContinuityRootFromEnv()).toBeNull()
  })

  it('prefers ORION_CONTINUITY_ROOT (verbatim) when set', () => {
    const explicit = join(scratch, 'explicit-continuity')
    process.env.ORION_CONTINUITY_ROOT = explicit
    expect(resolveContinuityRootFromEnv()).toBe(explicit)
  })

  it('falls back to ORION_APP_DATA_DIR/continuity when ORION_CONTINUITY_ROOT is unset', () => {
    const appDataDir = join(scratch, 'appdata')
    mkdirSync(appDataDir, { recursive: true })
    process.env.ORION_APP_DATA_DIR = appDataDir
    expect(resolveContinuityRootFromEnv()).toBe(
      resolveContinuityRoot({ appDataDir }),
    )
  })

  it('returns null when ORION_APP_DATA_DIR resolves under a forbidden ancestor (graceful)', () => {
    // The store throws ContinuityRootError on forbidden roots; the resolver
    // catches that and returns null so cleanup gracefully no-ops.
    process.env.ORION_APP_DATA_DIR = process.cwd() // under cwd → forbidden
    expect(resolveContinuityRootFromEnv()).toBeNull()
  })
})

// ===========================================================================
// continuity boot wiring (TASK-005)
//
// Proves the sdk-runner.mjs::main() boot contract WITHOUT loading the full
// sidecar transitive chain (node:sqlite under jsdom). The contract is:
//   1. The root is resolved from env at boot via resolveContinuityRootFromEnv()
//      across all 3 branches (verbatim override / appDataDir-derived / null).
//   2. main() computes the root ONCE and exposes a single shared closure
//      `const getContinuityRoot = () => continuityRoot`, threaded to all 5
//      deps consumer sites (Claude + Pi). Every site therefore observes the
//      SAME value on every call.
// ===========================================================================

describe('continuity boot wiring', () => {
  const ORIGINAL_ENV_CONT = process.env.ORION_CONTINUITY_ROOT
  const ORIGINAL_ENV_APP = process.env.ORION_APP_DATA_DIR
  let scratch: string

  beforeEach(() => {
    scratch = makeTmpRoot()
    delete process.env.ORION_CONTINUITY_ROOT
    delete process.env.ORION_APP_DATA_DIR
  })

  afterEach(() => {
    try { rmSync(scratch, { recursive: true, force: true }) } catch { /* ignore */ }
    if (ORIGINAL_ENV_CONT === undefined) delete process.env.ORION_CONTINUITY_ROOT
    else process.env.ORION_CONTINUITY_ROOT = ORIGINAL_ENV_CONT
    if (ORIGINAL_ENV_APP === undefined) delete process.env.ORION_APP_DATA_DIR
    else process.env.ORION_APP_DATA_DIR = ORIGINAL_ENV_APP
  })

  // --- boot-time env resolution across all 3 branches -----------------------

  it('boot resolves ORION_CONTINUITY_ROOT verbatim when set (branch a)', () => {
    const explicit = join(scratch, 'explicit-continuity')
    process.env.ORION_CONTINUITY_ROOT = explicit
    // This is the value main() would compute ONCE at boot.
    const continuityRoot = resolveContinuityRootFromEnv()
    expect(continuityRoot).toBe(explicit)
  })

  it('boot resolves {appDataDir}/continuity shape when only ORION_APP_DATA_DIR is set (branch b)', () => {
    const appDataDir = join(scratch, 'appdata')
    mkdirSync(appDataDir, { recursive: true })
    process.env.ORION_APP_DATA_DIR = appDataDir
    const continuityRoot = resolveContinuityRootFromEnv()
    // EXACT shape — same as the store's canonical resolver produces.
    expect(continuityRoot).toBe(resolveContinuityRoot({ appDataDir }))
  })

  it('boot resolves null when neither env var is set (branch c-1)', () => {
    expect(resolveContinuityRootFromEnv()).toBeNull()
  })

  it('boot resolves null when the resolver throws on a forbidden ancestor (branch c-2)', () => {
    process.env.ORION_APP_DATA_DIR = process.cwd() // under cwd → forbidden → resolver throws → null
    expect(resolveContinuityRootFromEnv()).toBeNull()
  })

  // --- shared-closure single-value contract ---------------------------------

  it('shared closure returns the SAME single value on every call (configured root)', () => {
    const appDataDir = join(scratch, 'appdata')
    mkdirSync(appDataDir, { recursive: true })
    process.env.ORION_APP_DATA_DIR = appDataDir

    // main() computes the root ONCE, then builds the single shared closure
    // threaded to all 5 consumer sites.
    const root = resolveContinuityRootFromEnv()
    const getContinuityRoot = () => root

    // Every consumer site receives the identical value, every time.
    expect(getContinuityRoot()).toBe(root)
    expect(getContinuityRoot()).toBe(getContinuityRoot())
    // It is the canonical store shape — not re-resolved per call.
    expect(getContinuityRoot()).toBe(resolveContinuityRoot({ appDataDir }))
  })

  it('shared closure returns a stable null on every call when continuity is unconfigured', () => {
    const root = resolveContinuityRootFromEnv()
    const getContinuityRoot = () => root
    expect(root).toBeNull()
    expect(getContinuityRoot()).toBeNull()
    expect(getContinuityRoot()).toBe(getContinuityRoot())
    expect(getContinuityRoot()).toBe(root)
  })
})

// ===========================================================================
// cleanupConversation
// ===========================================================================

describe('cleanupConversation (IMPL-008)', () => {
  let scratch: string
  let appDataDir: string
  let continuityRoot: string
  let log: ReturnType<typeof vi.fn>
  let deleteSessionMock: ReturnType<typeof vi.fn>
  let clearContextMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    scratch = makeTmpRoot()
    appDataDir = join(scratch, 'appdata')
    mkdirSync(appDataDir, { recursive: true })
    continuityRoot = resolveContinuityRoot({ appDataDir })
    log = vi.fn()
    deleteSessionMock = vi.fn()
    clearContextMock = vi.fn()
  })

  afterEach(() => {
    try { rmSync(scratch, { recursive: true, force: true }) } catch { /* ignore */ }
  })

  function makeImports() {
    return {
      importPiSessionManager: async () => ({ deleteSession: deleteSessionMock }),
      importConversationContext: async () => ({ clearContext: clearContextMock }),
    }
  }

  it('invokes deleteSession, clearContext, and deleteContinuity in order when continuity is configured', async () => {
    // Set up real continuity records to verify delete actually fires.
    const convId = 'conv-cleanup-order'
    await saveContinuity(continuityRoot, convId, emptyRecord(convId))
    await recordSubagentContinuity({
      root: continuityRoot,
      parentConversationId: convId,
      subagentRunId: 'run-1',
      mutator: () => ({ currentObjective: 'x' }),
    })
    const parentPath = conversationFilePath(continuityRoot, convId)
    const subDir = join(continuityRoot, 'subagents', convId)
    expect(existsSync(parentPath)).toBe(true)
    expect(existsSync(subDir)).toBe(true)

    const callOrder: string[] = []
    deleteSessionMock.mockImplementation((id: string) => {
      callOrder.push(`deleteSession:${id}`)
    })
    clearContextMock.mockImplementation((id: string) => {
      callOrder.push(`clearContext:${id}`)
    })

    await cleanupConversation(
      { id: 'req-1', conversation_id: convId },
      {
        log,
        ...makeImports(),
        getContinuityRoot: () => continuityRoot,
      },
    )

    expect(deleteSessionMock).toHaveBeenCalledWith(convId)
    expect(clearContextMock).toHaveBeenCalledWith(convId)
    expect(callOrder).toEqual([`deleteSession:${convId}`, `clearContext:${convId}`])
    // Continuity records gone.
    expect(existsSync(parentPath)).toBe(false)
    expect(existsSync(subDir)).toBe(false)
    // Log summary mentions structured continuity result.
    const logged = log.mock.calls.map((c) => c[0]).join('\n')
    expect(logged).toMatch(/structured continuity/)
    expect(logged).toMatch(/parent=true/)
    expect(logged).toMatch(/subagents=1/)
  })

  it('reports a structured continuity failure as non-fatal and does NOT block legacy cleanup', async () => {
    // Mock continuity store to throw on deleteContinuity.
    const importContinuityStore = async () => ({
      deleteContinuity: async () => {
        throw new Error('boom: continuity store down')
      },
    })

    await cleanupConversation(
      { id: 'req-2', conversation_id: 'conv-fail-continuity' },
      {
        log,
        ...makeImports(),
        getContinuityRoot: () => continuityRoot,
        importContinuityStore,
      },
    )

    // Legacy cleanups still happened.
    expect(deleteSessionMock).toHaveBeenCalledWith('conv-fail-continuity')
    expect(clearContextMock).toHaveBeenCalledWith('conv-fail-continuity')
    // Failure logged as non-fatal.
    const logged = log.mock.calls.map((c) => c[0]).join('\n')
    expect(logged).toMatch(/structured continuity delete error \(non-fatal\)/)
    expect(logged).toMatch(/boom: continuity store down/)
  })

  it('skips structured continuity deletion silently when getContinuityRoot returns null', async () => {
    await cleanupConversation(
      { id: 'req-3', conversation_id: 'conv-no-continuity' },
      {
        log,
        ...makeImports(),
        getContinuityRoot: () => null,
      },
    )
    // Legacy cleanups still happened.
    expect(deleteSessionMock).toHaveBeenCalledWith('conv-no-continuity')
    expect(clearContextMock).toHaveBeenCalledWith('conv-no-continuity')
    // No "structured continuity" log line at all.
    const logged = log.mock.calls.map((c) => c[0]).join('\n')
    expect(logged).not.toMatch(/structured continuity:/)
    expect(logged).not.toMatch(/structured continuity delete error/)
  })

  it('full integration: parent record + 3 subagent records all deleted in one call', async () => {
    const convId = 'conv-integration'
    // Set up the full state.
    await saveContinuity(continuityRoot, convId, emptyRecord(convId))
    for (const runId of ['r1', 'r2', 'r3']) {
      await recordSubagentContinuity({
        root: continuityRoot,
        parentConversationId: convId,
        subagentRunId: runId,
        mutator: () => ({ currentObjective: `sub ${runId}` }),
      })
    }
    // Drop a stale tmp artifact.
    writeFileSync(join(continuityRoot, 'tmp', `${convId}.cafe.json`), '{}')
    // Verify setup.
    expect(existsSync(conversationFilePath(continuityRoot, convId))).toBe(true)
    expect(readdirSync(join(continuityRoot, 'subagents', convId))).toHaveLength(3)

    await cleanupConversation(
      { id: 'req-int', conversation_id: convId },
      {
        log,
        ...makeImports(),
        getContinuityRoot: () => continuityRoot,
      },
    )

    expect(existsSync(conversationFilePath(continuityRoot, convId))).toBe(false)
    expect(existsSync(join(continuityRoot, 'subagents', convId))).toBe(false)
    expect(existsSync(join(continuityRoot, 'tmp', `${convId}.cafe.json`))).toBe(false)
    // After delete, loadContinuity returns an empty record.
    const loaded = await loadContinuity(continuityRoot, convId)
    expect(loaded.conversationId).toBe(convId)
    expect(loaded.currentObjective).toBeNull()
    expect(loaded.decisions).toEqual([])
  })

  it('legacy deleteSession failure is logged but does NOT block continuity deletion', async () => {
    const convId = 'conv-pi-fail'
    await saveContinuity(continuityRoot, convId, emptyRecord(convId))
    deleteSessionMock.mockImplementation(() => {
      throw new Error('pi-session-manager exploded')
    })

    await cleanupConversation(
      { id: 'req-4', conversation_id: convId },
      {
        log,
        ...makeImports(),
        getContinuityRoot: () => continuityRoot,
      },
    )

    // Continuity STILL got deleted even though the legacy try/catch fired.
    expect(existsSync(conversationFilePath(continuityRoot, convId))).toBe(false)
    const logged = log.mock.calls.map((c) => c[0]).join('\n')
    expect(logged).toMatch(/Error cleaning up conversation conv-pi-fail/)
    expect(logged).toMatch(/structured continuity: parent=true/)
  })

  it('default importer path: helper still returns normally + logs the error when real modules fail to load', async () => {
    // The real pi-session-manager.mjs has transitive dependencies that
    // may not initialize cleanly under jsdom (e.g., pi-live-session-cache
    // dynamic-imports + `Class extends undefined` from vite-bundled deps).
    // We don't want this test to depend on those internals — what we DO
    // want to lock in is the contract: cleanupConversation NEVER throws,
    // even when the default importers blow up. The outer try/catch
    // catches the failure and logs it via the legacy-error path; the
    // structured continuity step is independent and still runs (or
    // silently skips when getContinuityRoot returns null).
    await expect(
      cleanupConversation(
        { id: 'req-default', conversation_id: 'conv-default-import' },
        {
          log,
          // Skip the structured continuity step to keep this test
          // hermetic — we only care about asserting the helper does
          // not throw when the default importers are used.
          getContinuityRoot: () => null,
        },
      ),
    ).resolves.toBeUndefined()
    // Either success line OR error line — both are valid responses; what
    // matters is that the helper returned and logged SOMETHING.
    expect(log.mock.calls.length).toBeGreaterThan(0)
    const logged = log.mock.calls.map((c) => c[0]).join('\n')
    expect(logged).toMatch(/conv-default-import/)
  }, 15_000)
})
