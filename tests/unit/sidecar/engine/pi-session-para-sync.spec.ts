/**
 * Pi PARA-sync parity (TASK-001).
 *
 * The Pi engine's `tool_execution_end` handler must run the SAME three
 * Claude-only PARA tool-complete side-effects the Claude path runs in
 * query/message-processor.mjs:713-754, in the SAME order, all fail-safe:
 *   (1) handleToolCompleteWithParaSync  → emits `paraSync` for PARA _meta.yaml
 *   (2) isTaskParaCommand               → emits `taskDataChanged`
 *   (3) isKnowledgeStoreCommand         → triggerEmbedPending(memoryInvoke)
 *
 * The production site (pi-session.mjs tool_execution_end) delegates to the
 * exported pure helper `runPiToolCompleteSideEffects` — driving the live Pi
 * subscribe loop is impractical, so we unit-test the helper directly. The
 * helper contains EXACTLY the three checks the production site runs, so logic
 * parity is preserved.
 *
 * The helper lives in the leaf module engine/pi-tool-complete-side-effects.mjs
 * (pi-session imports + re-exports it). We import the LEAF directly — this
 * asserts the extraction AND avoids pulling pi-session's heavy
 * @earendil-works/pi-coding-agent import graph (same isolation rationale as
 * lib/para-command-detect.mjs).
 *
 * Pi emits native tool names lowercase (bash/write/edit); the helper normalizes
 * them to the Claude-style names the shared detectors expect — these positive
 * cases use the real Pi names to guard production. (A bug here would silently
 * no-op the entire side-effect block: the shared detectors gate on capitalized
 * names, so lowercase Pi inputs would match none of them.) One extra positive
 * case feeds a capitalized name to prove the ?? fallback still works for any
 * already-Claude-style caller.
 *
 * Mirrors:
 *   - tests/unit/sidecar/para-sync-integration.spec.ts (injected statFn + emit)
 *   - tests/unit/sidecar/task-data-changed-event.spec.ts (byte-compat payload)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { homedir } from 'os';

// Helper under test — the exported pure side-effect block factored out of the
// Pi tool_execution_end handler (production calls it as a one-liner).
import { runPiToolCompleteSideEffects } from '../../../../src-tauri/sidecar/engine/pi-tool-complete-side-effects.mjs';

type EmitFn = ReturnType<typeof vi.fn>;

const REQUEST_ID = 'req_pi_para';

// Deterministic mtime for the injected statFn (same shape as the Claude-path
// integration spec).
const FIXED_MTIME = 1706875200000;

describe('runPiToolCompleteSideEffects (Pi PARA-sync parity)', () => {
  let emit: EmitFn;
  let memoryInvoke: ReturnType<typeof vi.fn>;
  let statFn: ReturnType<typeof vi.fn>;
  let logFn: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    emit = vi.fn();
    memoryInvoke = vi.fn().mockResolvedValue({ embedded: 1 });
    statFn = vi.fn().mockResolvedValue({ mtimeMs: FIXED_MTIME });
    logFn = vi.fn();
  });

  // Drains any fire-and-forget promises (.catch chains, triggerEmbedPending).
  const flush = () => new Promise((r) => setImmediate(r));

  // ===========================================================================
  // POSITIVE (a): Write to a PARA _meta.yaml → paraSync
  // ===========================================================================
  it('(a) emits byte-compatible paraSync on Write to a PARA _meta.yaml', async () => {
    const filePath = `${homedir()}/Orion/Projects/foo/_meta.yaml`;
    runPiToolCompleteSideEffects({
      // Real Pi native tool name is lowercase; the helper normalizes 'write' → 'Write'.
      toolName: 'write',
      input: { file_path: filePath },
      isError: false,
      requestId: REQUEST_ID,
      emit,
      memoryInvoke,
      logFn,
      options: { statFn },
    });
    await flush();

    expect(emit).toHaveBeenCalledWith({
      type: 'paraSync',
      id: REQUEST_ID,
      entityType: 'project',
      filePath,
      fileMtime: FIXED_MTIME,
    });
    // No cross-fire into the Bash-only side-effects.
    expect(
      emit.mock.calls.filter((c) => c[0]?.type === 'taskDataChanged'),
    ).toHaveLength(0);
  });

  // ===========================================================================
  // POSITIVE (b): orion para update → taskDataChanged
  // ===========================================================================
  it('(b) emits byte-compatible taskDataChanged on `orion para update`', async () => {
    runPiToolCompleteSideEffects({
      // Real Pi native tool name is lowercase; the helper normalizes 'bash' → 'Bash'.
      toolName: 'bash',
      input: { command: 'orion para update ISS-x --status in_progress' },
      isError: false,
      requestId: REQUEST_ID,
      emit,
      memoryInvoke,
      logFn,
      options: { statFn },
    });
    await flush();

    expect(emit).toHaveBeenCalledWith({
      type: 'taskDataChanged',
      id: REQUEST_ID,
      action: 'updated',
      taskId: 'refresh-all',
    });
    // camelCase contract: no snake_case task_id leaked.
    const evt = emit.mock.calls.find((c) => c[0]?.type === 'taskDataChanged')![0];
    expect(evt).toHaveProperty('taskId');
    expect(evt).not.toHaveProperty('task_id');
    // Bash command is not a PARA write → no paraSync.
    expect(
      emit.mock.calls.filter((c) => c[0]?.type === 'paraSync'),
    ).toHaveLength(0);
  });

  // ===========================================================================
  // POSITIVE (c): orion knowledge store → triggerEmbedPending via memoryInvoke
  // ===========================================================================
  it('(c) invokes memoryInvoke (embed backfill) on `orion knowledge store`', async () => {
    runPiToolCompleteSideEffects({
      // Real Pi native tool name is lowercase; the helper normalizes 'bash' → 'Bash'.
      toolName: 'bash',
      input: { command: 'orion knowledge store "an important fact"' },
      isError: false,
      requestId: REQUEST_ID,
      emit,
      memoryInvoke,
      logFn,
      options: { statFn },
    });
    await flush();

    // triggerEmbedPending calls invoke('memory_embed_pending', { batchSize: 5 }).
    expect(memoryInvoke).toHaveBeenCalledWith('memory_embed_pending', {
      batchSize: 5,
    });
    // knowledge store is neither a PARA write nor a para-task command.
    expect(
      emit.mock.calls.filter(
        (c) => c[0]?.type === 'paraSync' || c[0]?.type === 'taskDataChanged',
      ),
    ).toHaveLength(0);
  });

  // ===========================================================================
  // POSITIVE (g): capitalized Claude-style name still works (?? fallback)
  // ===========================================================================
  it('(g) emits taskDataChanged on `orion para update` with a capitalized `Bash` name (fallback)', async () => {
    runPiToolCompleteSideEffects({
      // Already-capitalized name (any Claude-style caller) passes through the
      // normalization ?? fallback unchanged and must still match the detectors.
      toolName: 'Bash',
      input: { command: 'orion para update ISS-x --status done' },
      isError: false,
      requestId: REQUEST_ID,
      emit,
      memoryInvoke,
      logFn,
      options: { statFn },
    });
    await flush();

    expect(emit).toHaveBeenCalledWith({
      type: 'taskDataChanged',
      id: REQUEST_ID,
      action: 'updated',
      taskId: 'refresh-all',
    });
  });

  // ===========================================================================
  // NEGATIVE (d): Write to a non-PARA path → NO paraSync
  // ===========================================================================
  it('(d) does NOT emit paraSync on Write to a non-PARA path', async () => {
    runPiToolCompleteSideEffects({
      // Real Pi native tool name is lowercase; the helper normalizes 'write' → 'Write'.
      toolName: 'write',
      input: { file_path: `${homedir()}/Documents/notes.yaml` },
      isError: false,
      requestId: REQUEST_ID,
      emit,
      memoryInvoke,
      logFn,
      options: { statFn },
    });
    await flush();

    expect(
      emit.mock.calls.filter((c) => c[0]?.type === 'paraSync'),
    ).toHaveLength(0);
    expect(statFn).not.toHaveBeenCalled();
  });

  // ===========================================================================
  // NEGATIVE (e): read-only para command → NO taskDataChanged
  // ===========================================================================
  it('(e) does NOT emit taskDataChanged on `orion para list` / `ls -la`', async () => {
    runPiToolCompleteSideEffects({
      // Real Pi native tool name is lowercase; the helper normalizes 'bash' → 'Bash'.
      toolName: 'bash',
      input: { command: 'orion para list --project foo' },
      isError: false,
      requestId: REQUEST_ID,
      emit,
      memoryInvoke,
      logFn,
      options: { statFn },
    });
    runPiToolCompleteSideEffects({
      toolName: 'bash',
      input: { command: 'ls -la' },
      isError: false,
      requestId: REQUEST_ID,
      emit,
      memoryInvoke,
      logFn,
      options: { statFn },
    });
    await flush();

    expect(
      emit.mock.calls.filter((c) => c[0]?.type === 'taskDataChanged'),
    ).toHaveLength(0);
    expect(memoryInvoke).not.toHaveBeenCalled();
  });

  // ===========================================================================
  // NEGATIVE (f): knowledge store with memoryInvoke = null → no throw, no emit
  // ===========================================================================
  it('(f) does NOT throw and emits nothing when memoryInvoke is null', async () => {
    expect(() =>
      runPiToolCompleteSideEffects({
        // Real Pi native tool name is lowercase; the helper normalizes 'bash' → 'Bash'.
        toolName: 'bash',
        input: { command: 'orion knowledge store "fact"' },
        isError: false,
        requestId: REQUEST_ID,
        emit,
        memoryInvoke: null,
        logFn,
        options: { statFn },
      }),
    ).not.toThrow();
    await flush();

    expect(emit).not.toHaveBeenCalled();
    // logFn should not have recorded a fatal error for the null-bridge path.
    expect(
      logFn.mock.calls.filter((c) => /detection error/.test(String(c[0]))),
    ).toHaveLength(0);
  });
});
