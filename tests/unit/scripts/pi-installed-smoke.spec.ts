/**
 * Spec 8 (Phase C, C2) — installed-smoke orchestrator receipt writer +
 * billing row assertion seams.
 *
 *  - scripts/run-pi-installed-smoke.mjs: receipt writer is FAIL-CLOSED —
 *    only PASS|FAIL|BLOCKED_CREDENTIALS|BLOCKED_USER_INTERACTION statuses
 *    exist; anything else refuses to write. A PASS receipt requires a FRESH
 *    same-digest bundle-attestation.json (digests are recomputed from the
 *    .app at write time — a stale attestation refuses).
 *  - scripts/assert-pi-billing-row.mjs: exactly-one-expected-row /
 *    zero-forbidden-prefix-rows evaluation (NEVER a bare row-count delta),
 *    injectable exec seam + --dry-run so tests never touch wrangler, and a
 *    distinct exit code for missing wrangler/credentials that the receipt
 *    writer maps to BLOCKED_CREDENTIALS.
 *
 * Hermetic: temp dirs only, no network, no wrangler invocation.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { verifyPiOnlyBundle } from '../../../scripts/verify-pi-only-bundle.mjs';
import {
  EXIT_CODES,
  buildAssertQuery,
  classifyWranglerFailure,
  evaluateBillingCounts,
  resolveLockedWrangler,
  runBillingAssert,
} from '../../../scripts/assert-pi-billing-row.mjs';
import {
  MANUAL_UI_PROMPT,
  MANUAL_UI_RESPONSE,
  RECEIPT_STATUSES,
  REQUIRED_LAUNCH_MARKERS,
  REQUIRED_QUERY_MARKERS,
  buildScriptedSmokeEnv,
  collectExactStderrMarkers,
  createDefaultConversationRowReader,
  mapBillingExitCode,
  readOpenProfileDbPaths,
  requiredInstalledLaunchMarkers,
  requiredInstalledQueryMarkers,
  resolveLocalBillingIdentity,
  validateReceipt,
  waitForManualConversationRow,
  waitForStableBillingAssert,
  writeReceipt,
} from '../../../scripts/run-pi-installed-smoke.mjs';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const runtimeRequire = createRequire(import.meta.url);

const sha256Hex = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

// ---------------------------------------------------------------------------
// Fixture: minimal verifiable .app (mirrors pi-only-candidate.spec.ts)
// ---------------------------------------------------------------------------

function writeGenerated(generatedDir: string, sourceCommit: string) {
  const entries: Array<{ path: string; bytes: number; mode: string; sha256: string }> = [];
  const put = (rel: string, content: string) => {
    const abs = join(generatedDir, ...rel.split('/'));
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
    entries.push({
      path: rel,
      bytes: Buffer.byteLength(content),
      mode: (statSync(abs).mode & 0o777).toString(8),
      sha256: sha256Hex(Buffer.from(content)),
    });
  };
  put('skills/demo-skill/SKILL.md', '# Demo skill\n');
  put('build-provenance.json', `${JSON.stringify({ schemaVersion: 1, sourceCommit }, null, 2)}\n`);
  entries.sort((a, b) => Buffer.compare(Buffer.from(a.path, 'utf8'), Buffer.from(b.path, 'utf8')));
  const manifestBytes = Buffer.from(
    `${JSON.stringify({ schemaVersion: 1, entries }, null, 2)}\n`,
    'utf8',
  );
  writeFileSync(join(generatedDir, 'manifest.json'), manifestBytes);
  writeFileSync(join(generatedDir, 'manifest.sha256'), `${sha256Hex(manifestBytes)}\n`);
}

function makeAppFixture(root: string) {
  const sourceCommit = 'c'.repeat(40);
  const appPath = join(root, 'Orion.app');
  const resourcesDir = join(appPath, 'Contents', 'Resources');
  const macosDir = join(appPath, 'Contents', 'MacOS');
  const sidecarDir = join(resourcesDir, 'sidecar');
  mkdirSync(macosDir, { recursive: true });
  mkdirSync(sidecarDir, { recursive: true });
  writeFileSync(
    join(appPath, 'Contents', 'Info.plist'),
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<plist version="1.0"><dict>',
      '  <key>CFBundleExecutable</key><string>Orion</string>',
      '  <key>CFBundleShortVersionString</key><string>0.1.33</string>',
      '</dict></plist>',
      '',
    ].join('\n'),
  );
  writeFileSync(join(macosDir, 'Orion'), 'ORION-EXECUTABLE-BYTES\n');
  writeFileSync(
    join(sidecarDir, 'package.json'),
    `${JSON.stringify(
      {
        name: 'orion-sidecar-fixture',
        dependencies: {
          '@earendil-works/pi-ai': '1.2.3',
          '@earendil-works/pi-coding-agent': '4.5.6',
        },
      },
      null,
      2,
    )}\n`,
  );
  const codingAgentRoot = join(sidecarDir, 'node_modules', '@earendil-works', 'pi-coding-agent');
  mkdirSync(join(codingAgentRoot, 'dist'), { recursive: true });
  writeFileSync(join(codingAgentRoot, 'dist', 'index.js'), '// stub\n');
  writeFileSync(
    join(codingAgentRoot, 'package.json'),
    `${JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '4.5.6' }, null, 2)}\n`,
  );
  const nestedPiAi = join(codingAgentRoot, 'node_modules', '@earendil-works', 'pi-ai');
  mkdirSync(join(nestedPiAi, 'dist'), { recursive: true });
  writeFileSync(join(nestedPiAi, 'dist', 'compat.js'), '// stub\n');
  writeFileSync(
    join(nestedPiAi, 'package.json'),
    `${JSON.stringify({ name: '@earendil-works/pi-ai', version: '1.2.3' }, null, 2)}\n`,
  );
  const packageRoot = join(sidecarDir, 'orion-pi-runtime');
  mkdirSync(packageRoot, { recursive: true });
  writeFileSync(
    join(packageRoot, 'package.json'),
    `${JSON.stringify({ name: '@orion/pi-runtime', private: true, version: '0.1.0' }, null, 2)}\n`,
  );
  writeGenerated(join(packageRoot, 'generated'), sourceCommit);
  return { appPath, sourceCommit };
}

function makeReceipt(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    proofRunId: 'run-0001',
    caseId: 'installed-live-smoke',
    runtime: 'pi',
    modelRoute: 'google/gemini-3-pro-preview',
    status: 'FAIL',
    sourceCommit: 'c'.repeat(40),
    appPath: '/tmp/Orion.app',
    appVersion: '0.1.33',
    bundleSha256: '0'.repeat(64),
    packageManifestSha256: '0'.repeat(64),
    startedAt: '2026-07-19T00:00:00.000Z',
    finishedAt: '2026-07-19T00:01:00.000Z',
    artifacts: [],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Receipt writer (fail-closed)
// ---------------------------------------------------------------------------

describe('run-pi-installed-smoke receipt writer', () => {
  let workDir: string;
  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'orion-pi-receipt-spec-'));
  });
  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it('exposes exactly the four slim statuses', () => {
    expect([...RECEIPT_STATUSES].sort()).toEqual(
      ['BLOCKED_CREDENTIALS', 'BLOCKED_USER_INTERACTION', 'FAIL', 'PASS'].sort(),
    );
  });

  it('REFUSES an unknown status (fail-closed) and writes nothing', () => {
    const outDir = join(workDir, 'proof');
    expect(() =>
      writeReceipt({
        receipt: makeReceipt({ status: 'SKIPPED' }),
        outDir,
      }),
    ).toThrow(/unknown|status/i);
    expect(existsSync(outDir) ? readdirSync(outDir) : []).toEqual([]);
  });

  it('REFUSES a receipt with missing required fields', () => {
    const receipt = makeReceipt();
    delete receipt.bundleSha256;
    expect(() => validateReceipt(receipt)).toThrow(/bundleSha256/);
  });

  it('REFUSES PASS without any bundle attestation', () => {
    const { appPath } = makeAppFixture(workDir);
    expect(() =>
      writeReceipt({
        receipt: makeReceipt({ status: 'PASS' }),
        outDir: join(workDir, 'proof'),
        appPath,
        attestationPath: join(workDir, 'missing-attestation.json'),
      }),
    ).toThrow(/attestation/i);
  });

  it('REFUSES PASS when the attestation digests are stale (app changed after attest)', () => {
    const { appPath, sourceCommit } = makeAppFixture(workDir);
    const attestationPath = join(workDir, 'att.json');
    const { attestation } = verifyPiOnlyBundle({ appPath, outPath: attestationPath });
    // Tamper the executable AFTER attestation — write-time re-verification
    // must recompute digests and refuse the PASS.
    writeFileSync(join(appPath, 'Contents', 'MacOS', 'Orion'), 'TAMPERED\n');
    expect(() =>
      writeReceipt({
        receipt: makeReceipt({
          status: 'PASS',
          sourceCommit,
          appPath,
          bundleSha256: attestation.bundleSha256,
          packageManifestSha256: attestation.packageManifestSha256,
        }),
        outDir: join(workDir, 'proof'),
        appPath,
        attestationPath,
      }),
    ).toThrow(/stale|mismatch/i);
  });

  it('F7: REFUSES PASS when Info.plist changed after attestation (auxiliary digest coverage)', () => {
    const { appPath, sourceCommit } = makeAppFixture(workDir);
    const attestationPath = join(workDir, 'att.json');
    const { attestation } = verifyPiOnlyBundle({ appPath, outPath: attestationPath });
    const plistPath = join(appPath, 'Contents', 'Info.plist');
    writeFileSync(plistPath, readFileSync(plistPath, 'utf8').replace('0.1.33', '9.9.99'));
    expect(() =>
      writeReceipt({
        receipt: makeReceipt({
          status: 'PASS',
          sourceCommit,
          appPath,
          bundleSha256: attestation.bundleSha256,
          packageManifestSha256: attestation.packageManifestSha256,
        }),
        outDir: join(workDir, 'proof'),
        appPath,
        attestationPath,
      }),
    ).toThrow(/stale|mismatch/i);
  });

  it('writes a PASS receipt bound to a fresh same-digest attestation', () => {
    const { appPath, sourceCommit } = makeAppFixture(workDir);
    const attestationPath = join(workDir, 'att.json');
    const { attestation } = verifyPiOnlyBundle({ appPath, outPath: attestationPath });
    const outDir = join(workDir, 'proof');
    const receiptPath = writeReceipt({
      receipt: makeReceipt({
        status: 'PASS',
        sourceCommit,
        appPath,
        bundleSha256: attestation.bundleSha256,
        packageManifestSha256: attestation.packageManifestSha256,
      }),
      outDir,
      appPath,
      attestationPath,
    });
    const onDisk = JSON.parse(readFileSync(receiptPath, 'utf8'));
    expect(onDisk.status).toBe('PASS');
    expect(onDisk.bundleSha256).toBe(attestation.bundleSha256);
  });

  it('REFUSES PASS whose receipt digests disagree with the attestation', () => {
    const { appPath, sourceCommit } = makeAppFixture(workDir);
    const attestationPath = join(workDir, 'att.json');
    verifyPiOnlyBundle({ appPath, outPath: attestationPath });
    expect(() =>
      writeReceipt({
        receipt: makeReceipt({
          status: 'PASS',
          sourceCommit,
          appPath,
          bundleSha256: 'f'.repeat(64),
        }),
        outDir: join(workDir, 'proof'),
        appPath,
        attestationPath,
      }),
    ).toThrow(/mismatch|attestation/i);
  });

  it('allows non-PASS receipts without an attestation (evidence of failure still lands)', () => {
    const outDir = join(workDir, 'proof');
    const receiptPath = writeReceipt({
      receipt: makeReceipt({ status: 'BLOCKED_CREDENTIALS' }),
      outDir,
    });
    expect(existsSync(receiptPath)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// F1 — manual-UI evidence leg (amendment criterion 2 / M4): the MANUAL
// production-UI query is evidenced by machine artifacts collected inside the
// run window, minted through the SAME fail-closed receipt writer.
// ---------------------------------------------------------------------------

describe('manual-UI evidence leg (F1)', () => {
  let workDir: string;
  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'orion-pi-manual-ui-spec-'));
  });
  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  const CONV = 'conv-manual-1';
  const okRow = {
    id: CONV,
    runtime_kind: 'pi',
    runtime_session_id: 'ses_pi_0001',
    project_id: null,
  };
  function makeLaunchContext(appDataDir: string, overrides: Record<string, unknown> = {}) {
    const observedMarkers = [...REQUIRED_LAUNCH_MARKERS, ...REQUIRED_QUERY_MARKERS];
    const profileDbPath = join(appDataDir, 'profiles', 'uid-canonical-1', 'orion.db');
    return {
      proofRunId: 'run-manual-1',
      pid: 4242,
      executable: '/tmp/Orion.app/Contents/MacOS/Orion',
      appPath: '/tmp/Orion.app',
      appDataDir,
      profileDbPath,
      startedAtMs: Date.now() - 120_000,
      orionPiOnly: true,
      // Launch proof is allowed to complete before the first query creates the
      // registry marker. The dynamic getters represent that later same-child
      // observation.
      startupMarkers: [...REQUIRED_LAUNCH_MARKERS],
      getObservedMarkers: () => observedMarkers,
      waitForMarkers: async (markers: string[]) =>
        markers.filter((marker) => observedMarkers.includes(marker)),
      waitForActiveProfileDb: async (expectedDbPath: string) =>
        `[vault] Active vault set: vault_root=/tmp/vault, db=${expectedDbPath}`,
      child: { pid: 4242, exitCode: null },
      getOpenProfileDbPaths: () => [profileDbPath],
      ...overrides,
    };
  }
  const okBilling = async () => ({
    exitCode: EXIT_CODES.PASS,
    ok: true,
    reason: 'exactly one expected row, zero forbidden rows',
    counts: { expectedRows: 1, otherServerRows: 0, clientDuplicateRows: 0 },
  });

  function makeTranscriptDir(
    appDataDir: string,
    {
      conversationId = CONV,
      provider = 'orion-anthropic',
      modelId = 'claude-sonnet-4-6',
      modelChangeProvider = provider,
      modelChangeModelId = modelId,
      userPrompt = MANUAL_UI_PROMPT,
      assistantText = MANUAL_UI_RESPONSE,
      completeAssistant = true,
    }: {
      conversationId?: string;
      provider?: string;
      modelId?: string;
      modelChangeProvider?: string;
      modelChangeModelId?: string;
      userPrompt?: string;
      assistantText?: string;
      completeAssistant?: boolean;
    } = {},
  ) {
    const dir = join(appDataDir, 'pi-sessions', conversationId);
    mkdirSync(dir, { recursive: true });
    const messageTimestamp = Date.now();
    const assistantMessage = {
      role: 'assistant',
      provider,
      model: modelId,
      content: [{ type: 'text', text: assistantText }],
      ...(completeAssistant
        ? {
            api: 'anthropic-messages',
            usage: {
              input: 10,
              output: 4,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 14,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: 'stop',
            timestamp: messageTimestamp + 1,
          }
        : {}),
    };
    writeFileSync(
      join(dir, '2026-07-19T00-00-00-000Z_ses_pi_0001.jsonl'),
      [
        JSON.stringify({
          type: 'session',
          version: 3,
          id: 'ses_pi_0001',
          timestamp: new Date().toISOString(),
          cwd: '/tmp',
        }),
        JSON.stringify({
          type: 'model_change',
          id: 'model-change-1',
          parentId: null,
          timestamp: new Date().toISOString(),
          provider: modelChangeProvider,
          modelId: modelChangeModelId,
        }),
        JSON.stringify({
          type: 'thinking_level_change',
          id: 'thinking-change-1',
          parentId: 'model-change-1',
          timestamp: new Date().toISOString(),
          thinkingLevel: 'low',
        }),
        JSON.stringify({
          type: 'message',
          id: 'user-1',
          parentId: 'thinking-change-1',
          timestamp: new Date().toISOString(),
          message: {
            role: 'user',
            content: [{ type: 'text', text: userPrompt }],
            timestamp: messageTimestamp,
          },
        }),
        JSON.stringify({
          type: 'message',
          id: 'assistant-1',
          parentId: 'user-1',
          timestamp: new Date().toISOString(),
          message: assistantMessage,
        }),
        '',
      ].join('\n'),
    );
    return dir;
  }

  const alive = () => true;

  it('pins the exact one-turn manual canary text', () => {
    expect(MANUAL_UI_PROMPT).toBe(
      'Do not use tools. Reply exactly ORION_PI_MANUAL_OK and nothing else.',
    );
    expect(MANUAL_UI_RESPONSE).toBe('ORION_PI_MANUAL_OK');
  });

  it('FAILs manual evidence when launch context lacks the installed production-root markers', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    const { appPath } = makeAppFixture(workDir);
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => okRow,
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir, {
        appPath,
        executable: join(appPath, 'Contents', 'MacOS', 'Orion'),
      }),
      appPath,
      isProcessAlive: alive,
      selectedModel: 'claude-sonnet-4-6',
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/installed-runtime|Resources|sidecar/i);
  });

  it('PASS when transcript dir, pi DB stamp, and exactly-one billing row all hold — receipt through the fail-closed writer', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    expect(typeof collectManualUiEvidence).toBe('function');
    const appDataDir = join(workDir, 'app-data');
    const transcriptDir = makeTranscriptDir(appDataDir);
    const sinceMs = Date.now() - 60_000;
    const { appPath, sourceCommit } = makeAppFixture(workDir);
    const launchMarkers = requiredInstalledLaunchMarkers(appPath);
    const observedMarkers = [
      ...launchMarkers,
      ...requiredInstalledQueryMarkers(appPath, CONV),
    ];

    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs,
      readConversationRow: async () => okRow,
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir, {
        appPath,
        executable: join(appPath, 'Contents', 'MacOS', 'Orion'),
        startupMarkers: launchMarkers,
        getObservedMarkers: () => observedMarkers,
        waitForMarkers: async (markers: string[]) =>
          markers.filter((marker) => observedMarkers.includes(marker)),
      }),
      appPath,
      isProcessAlive: alive,
      selectedModel: 'claude-sonnet-4-6',
    });

    expect(leg.status).toBe('PASS');
    // Every evidence piece is named in the artifacts with its observed value.
    const artifactText = leg.artifacts.join('\n');
    expect(artifactText).toContain(transcriptDir);
    expect(artifactText).toContain('runtime_kind=pi');
    expect(artifactText).toContain('ses_pi_0001');
    expect(artifactText).toContain('process-profile-db:pid=4242');
    expect(artifactText).toMatch(/billing/i);

    // The PASS receipt mints through the SAME digest-bound writer.
    const attestationPath = join(workDir, 'att.json');
    const { attestation } = verifyPiOnlyBundle({ appPath, outPath: attestationPath });
    const receiptPath = writeReceipt({
      receipt: makeReceipt({
        caseId: 'manual-ui',
        status: leg.status,
        sourceCommit,
        appPath,
        bundleSha256: attestation.bundleSha256,
        packageManifestSha256: attestation.packageManifestSha256,
        artifacts: leg.artifacts,
      }),
      outDir: join(workDir, 'proof'),
      appPath,
      attestationPath,
    });
    const onDisk = JSON.parse(readFileSync(receiptPath, 'utf8'));
    expect(onDisk.caseId).toBe('manual-ui');
    expect(onDisk.status).toBe('PASS');
  });

  it('FAILs when a same-process manual query lacks the orion-anthropic registry marker', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir);
    const { appPath } = makeAppFixture(workDir);
    const launchMarkers = requiredInstalledLaunchMarkers(appPath);
    // Spec 9 Task 16: this test used to withhold the '[pi-runtime-provenance]'
    // marker, whose emitter Task 10 deleted along with the flag — so the leg
    // could never satisfy it and this assertion passed for the wrong reason.
    // It now withholds the marker that IS still emitted
    // (pi-model-registry.mjs), so the gate is exercised against real evidence.
    const observedMarkers = [...launchMarkers];
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => okRow,
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir, {
        appPath,
        executable: join(appPath, 'Contents', 'MacOS', 'Orion'),
        startupMarkers: launchMarkers,
        getObservedMarkers: () => observedMarkers,
        waitForMarkers: async (markers: string[]) =>
          markers.filter((marker) => observedMarkers.includes(marker)),
      }),
      appPath,
      isProcessAlive: alive,
      selectedModel: 'claude-sonnet-4-6',
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/orion-anthropic|marker/i);
  });

  it('FAILs on a missing transcript dir', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => okRow,
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir),
      isProcessAlive: alive,
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/transcript/i);
  });

  it('FAILs when the manual chat is bound to a project', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir);
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => ({ ...okRow, project_id: 'project_existing' }),
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir),
      isProcessAlive: alive,
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/unbound|project_id|project_existing/i);
  });

  it('FAILs when the conversation row is not stamped runtime_kind=pi', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir);
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => ({ id: CONV, runtime_kind: 'legacy', runtime_session_id: 'x' }),
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir),
      isProcessAlive: alive,
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/runtime_kind/);
  });

  it('FAILs when the conversation row has no runtime_session_id', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir);
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => ({ id: CONV, runtime_kind: 'pi', runtime_session_id: null }),
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir),
      isProcessAlive: alive,
    });
    expect(leg.status).toBe('FAIL');
  });

  it('FAILs on a transcript dir created BEFORE the run window (stale evidence)', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir); // created "now"
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() + 60_000, // window starts in the future
      readConversationRow: async () => okRow,
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir),
      isProcessAlive: alive,
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/window|stale|before/i);
  });

  it('passes BLOCKED_CREDENTIALS through from the billing seam', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir);
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => okRow,
      runBilling: async () => ({
        exitCode: EXIT_CODES.BLOCKED_CREDENTIALS,
        ok: false,
        reason: 'wrangler unavailable',
      }),
      launchContext: makeLaunchContext(appDataDir),
      isProcessAlive: alive,
    });
    expect(leg.status).toBe('BLOCKED_CREDENTIALS');
  });

  it('returns BLOCKED_USER_INTERACTION when no conversation id is available (query never driven)', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: null,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => okRow,
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir),
      isProcessAlive: alive,
    });
    expect(leg.status).toBe('BLOCKED_USER_INTERACTION');
  });

  it('billing FAIL beats billing artifacts: exactly-one violated -> FAIL', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir);
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => okRow,
      runBilling: async () => ({
        exitCode: EXIT_CODES.FAIL,
        ok: false,
        reason: 'expected exactly one row, found 2',
        counts: { expectedRows: 2, otherServerRows: 0, clientDuplicateRows: 0 },
      }),
      launchContext: makeLaunchContext(appDataDir),
      isProcessAlive: alive,
    });
    expect(leg.status).toBe('FAIL');
  });

  it('FAILs when the transcript is not a real Pi session JSONL header', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    const dir = join(appDataDir, 'pi-sessions', CONV);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'fake.jsonl'), '{"type":"header","id":"ses_pi_0001"}\n');
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => okRow,
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir),
      isProcessAlive: alive,
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/session header|jsonl/i);
  });

  it('FAILs when the real Pi header id does not match the DB runtime_session_id', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir);
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => ({ id: CONV, runtime_kind: 'pi', runtime_session_id: 'unrelated' }),
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir),
      isProcessAlive: alive,
      selectedModel: 'claude-sonnet-4-6',
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/unrelated|ses_pi_0001|match/i);
  });

  it('FAILs when the DB evidence row belongs to another conversation', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir);
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => ({ ...okRow, id: 'conv-unrelated' }),
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir),
      isProcessAlive: alive,
      selectedModel: 'claude-sonnet-4-6',
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/conv-unrelated|conversation.*match/i);
  });

  it('FAILs when evidence is not collected while the same flag-on launch child is alive', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir);
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => okRow,
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir),
      isProcessAlive: () => false,
      selectedModel: 'claude-sonnet-4-6',
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/launch|pid|alive/i);
  });

  it('FAILs when the UI transcript route does not match the selected bare Claude model', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir);
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => okRow,
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir),
      isProcessAlive: alive,
      selectedModel: 'claude-opus-4-6',
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/model|route|claude-opus-4-6/i);
  });

  it('FAILs when the launch app-data root is not the root used for DB/transcript evidence', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir);
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => okRow,
      runBilling: okBilling,
      launchContext: makeLaunchContext(join(workDir, 'different-app-data')),
      isProcessAlive: alive,
      selectedModel: 'claude-sonnet-4-6',
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/appDataDir|evidence root|app.data/i);
  });

  it('FAILs when the candidate PID does not have the claimed profile DB open', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir);
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => okRow,
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir, { getOpenProfileDbPaths: () => [] }),
      isProcessAlive: alive,
      selectedModel: 'claude-sonnet-4-6',
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/profile DB|candidate PID|open/i);
  });

  it('FAILs when the same candidate never emits the claimed active-vault DB marker', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir);
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => okRow,
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir, {
        waitForActiveProfileDb: async () => null,
      }),
      isProcessAlive: alive,
      selectedModel: 'claude-sonnet-4-6',
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/never selected claimed profile DB/i);
  });

  it('FAILs when the candidate PID has a different or multiple profile DBs open', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir);
    const expectedDb = join(appDataDir, 'profiles', 'uid-canonical-1', 'orion.db');
    const otherDb = join(appDataDir, 'profiles', 'other-uid', 'orion.db');
    for (const openDbs of [[otherDb], [expectedDb, otherDb]]) {
      const leg = await collectManualUiEvidence({
        appDataDir,
        conversationId: CONV,
        sinceMs: Date.now() - 60_000,
        readConversationRow: async () => okRow,
        runBilling: okBilling,
        launchContext: makeLaunchContext(appDataDir, {
          profileDbPath: expectedDb,
          getOpenProfileDbPaths: () => openDbs,
        }),
        isProcessAlive: alive,
        selectedModel: 'claude-sonnet-4-6',
      });
      expect(leg.status).toBe('FAIL');
      expect(JSON.stringify(leg.detail)).toMatch(/profile DB|candidate PID|open/i);
    }
  });

  it('FAILs when the candidate PID open-DB probe errors', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir);
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => okRow,
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir, {
        getOpenProfileDbPaths: () => {
          throw new Error('lsof unavailable');
        },
      }),
      isProcessAlive: alive,
      selectedModel: 'claude-sonnet-4-6',
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/profile DB probe.*lsof unavailable/i);
  });

  it('FAILs when the candidate switches profile DBs before the receipt is minted', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir);
    const expectedDb = join(appDataDir, 'profiles', 'uid-canonical-1', 'orion.db');
    const otherDb = join(appDataDir, 'profiles', 'other-uid', 'orion.db');
    let probes = 0;
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => okRow,
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir, {
        profileDbPath: expectedDb,
        getOpenProfileDbPaths: () => {
          probes += 1;
          return probes === 1 ? [expectedDb] : [otherDb];
        },
      }),
      isProcessAlive: alive,
      selectedModel: 'claude-sonnet-4-6',
    });
    expect(probes).toBe(2);
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/before-receipt|other-uid/i);
  });

  it('FAILs when launch passed but the same child never emits the query-time registry marker', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir);
    const launchContext = makeLaunchContext(appDataDir, {
      startupMarkers: [...REQUIRED_LAUNCH_MARKERS],
      getObservedMarkers: () => [...REQUIRED_LAUNCH_MARKERS],
      waitForMarkers: async () => [],
    });
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => okRow,
      runBilling: okBilling,
      launchContext,
      isProcessAlive: alive,
      selectedModel: 'claude-sonnet-4-6',
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/query.*marker|registry marker/i);
  });

  it('FAILs a synthetic assistant record missing the real Pi message fields', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir, { completeAssistant: false });
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => okRow,
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir),
      isProcessAlive: alive,
      selectedModel: 'claude-sonnet-4-6',
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/canonical one-turn|prompt.*response/i);
  });

  it('FAILs when model_change and the full assistant message disagree', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir, { modelChangeProvider: 'anthropic' });
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => okRow,
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir),
      isProcessAlive: alive,
      selectedModel: 'claude-sonnet-4-6',
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/canonical one-turn|prompt.*response/i);
  });

  it('FAILs when the transcript did not persist the exact manual prompt and response', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir, { assistantText: `prefix ${MANUAL_UI_RESPONSE}` });
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => okRow,
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir),
      isProcessAlive: alive,
      selectedModel: 'claude-sonnet-4-6',
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/canonical one-turn|prompt.*response/i);
  });

  it('FAILs when the transcript provider is not the bare-Claude orion-anthropic route', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir, { provider: 'anthropic' });
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => okRow,
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir),
      isProcessAlive: alive,
      selectedModel: 'claude-sonnet-4-6',
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/provider|model route|orion-anthropic/i);
  });

  it('FAILs when the bound child exits after initial validation but before collection finishes', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir);
    let livenessChecks = 0;
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => okRow,
      runBilling: okBilling,
      launchContext: makeLaunchContext(appDataDir),
      isProcessAlive: () => {
        livenessChecks += 1;
        return livenessChecks === 1;
      },
      selectedModel: 'claude-sonnet-4-6',
    });
    expect(livenessChecks).toBe(2);
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/exited before evidence collection finished/i);
  });

  it('treats a child with signalCode set as dead even when its pid still exists', async () => {
    const { collectManualUiEvidence } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const appDataDir = join(workDir, 'app-data');
    makeTranscriptDir(appDataDir);
    const launchContext = makeLaunchContext(appDataDir, {
      pid: process.pid,
      child: { pid: process.pid, exitCode: null, signalCode: 'SIGTERM' },
    });
    const leg = await collectManualUiEvidence({
      appDataDir,
      conversationId: CONV,
      sinceMs: Date.now() - 60_000,
      readConversationRow: async () => okRow,
      runBilling: okBilling,
      launchContext,
      selectedModel: 'claude-sonnet-4-6',
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/pid|alive|live candidate/i);
  });
});

describe('manual-UI polling against production-shaped billing and SQLite', () => {
  let workDir: string;
  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'orion-pi-manual-poll-spec-'));
  });
  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  const billingSnapshot = (
    expectedRows: number,
    otherServerRows = 0,
    clientDuplicateRows = 0,
  ) => ({
    exitCode:
      expectedRows === 1 && otherServerRows === 0 && clientDuplicateRows === 0
        ? EXIT_CODES.PASS
        : EXIT_CODES.FAIL,
    ok: expectedRows === 1 && otherServerRows === 0 && clientDuplicateRows === 0,
    reason: `counts=${expectedRows}/${otherServerRows}/${clientDuplicateRows}`,
    counts: { expectedRows, otherServerRows, clientDuplicateRows },
  });

  it('waits through 0 rows and requires a quiet window after the first exactly-one snapshot', async () => {
    let clock = 0;
    const snapshots = [
      billingSnapshot(0),
      billingSnapshot(1),
      billingSnapshot(1),
      billingSnapshot(1),
    ];
    const result = await waitForStableBillingAssert({
      runSnapshot: async () => snapshots.shift() ?? billingSnapshot(1),
      timeoutMs: 100,
      stabilityMs: 10,
      pollMs: 5,
      now: () => clock,
      sleep: async (ms: number) => {
        clock += ms;
      },
    });
    expect(result.exitCode).toBe(EXIT_CODES.PASS);
    expect(result.ok).toBe(true);
    expect(result.observations).toBe(4);
    expect(result.reason).toMatch(/stable for 10ms/i);
  });

  it('fails immediately when a duplicate arrives during the billing quiet window', async () => {
    let clock = 0;
    const snapshots = [billingSnapshot(1), billingSnapshot(1), billingSnapshot(1, 0, 1)];
    const result = await waitForStableBillingAssert({
      runSnapshot: async () => snapshots.shift() ?? billingSnapshot(1, 0, 1),
      timeoutMs: 100,
      stabilityMs: 20,
      pollMs: 5,
      now: () => clock,
      sleep: async (ms: number) => {
        clock += ms;
      },
    });
    expect(result.exitCode).toBe(EXIT_CODES.FAIL);
    expect(result.ok).toBe(false);
    expect(result.observations).toBe(3);
    expect(result.counts).toEqual({
      expectedRows: 1,
      otherServerRows: 0,
      clientDuplicateRows: 1,
    });
  });

  it('auto-discovers a fresh real SQLite row even before the Pi stamp, then returns it on timeout', async () => {
    const { DatabaseSync } = runtimeRequire('node:sqlite');
    const dbPath = join(workDir, 'orion.db');
    const db = new DatabaseSync(dbPath);
    db.exec(
      'CREATE TABLE conversations (' +
        'id TEXT PRIMARY KEY, runtime_kind TEXT, runtime_session_id TEXT, project_id TEXT, ' +
        'started_at TEXT NOT NULL, last_message_at TEXT)',
    );
    const insert = db.prepare(
      'INSERT INTO conversations ' +
        '(id, runtime_kind, runtime_session_id, project_id, started_at, last_message_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    insert.run(
      'old-pi-row',
      'pi',
      'ses_old',
      null,
      '2026-07-19T23:59:00.000Z',
      '2026-07-19T23:59:01.000Z',
    );
    insert.run(
      'fresh-error-before-stamp',
      'unknown',
      null,
      null,
      '2026-07-20T00:00:01.000Z',
      '2026-07-20T00:00:02.000Z',
    );
    db.close();

    const readConversationRow = createDefaultConversationRowReader({
      dbPath,
      dbJsonPath: null,
      conversationId: null,
      sinceMs: Date.parse('2026-07-20T00:00:00.000Z'),
    });
    expect(await readConversationRow()).toMatchObject({
      id: 'fresh-error-before-stamp',
      runtime_kind: 'unknown',
      runtime_session_id: null,
    });

    const timedOutRow = await waitForManualConversationRow({
      readConversationRow,
      timeoutMs: 8,
      pollMs: 1,
    });
    expect(timedOutRow).toMatchObject({
      id: 'fresh-error-before-stamp',
      runtime_kind: 'unknown',
      runtime_session_id: null,
    });
  });
});

describe('same-process active profile DB probe', () => {
  it('parses and de-duplicates only exact profile DBs opened by the candidate PID', () => {
    const appDataDir = mkdtempSync(join(tmpdir(), 'orion-pi-open-db-'));
    try {
      const firstDb = join(appDataDir, 'profiles', 'uid-a', 'orion.db');
      const secondDb = join(appDataDir, 'profiles', 'uid-b', 'orion.db');
      for (const path of [firstDb, secondDb]) {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, '');
      }
      const calls: Array<{ file: string; args: string[] }> = [];
      const result = readOpenProfileDbPaths({
        pid: 4242,
        appDataDir,
        execFileSyncImpl: ((file: string, args: string[]) => {
          calls.push({ file, args });
          return [
            'p4242',
            `n${firstDb}`,
            `n${firstDb}`,
            `n${firstDb}-wal`,
            `n${secondDb}`,
            `n${join(appDataDir, 'orion.db')}`,
            'n/tmp/unrelated.db',
            '',
          ].join('\n');
        }) as never,
      });
      expect(calls).toEqual([
        {
          file: '/usr/sbin/lsof',
          args: ['-nP', '-a', '-p', '4242', '-Fn'],
        },
      ]);
      expect(result).toEqual([realpathSync(firstDb), realpathSync(secondDb)]);
    } finally {
      rmSync(appDataDir, { recursive: true, force: true });
    }
  });

  it('rejects an invalid PID before invoking lsof', () => {
    expect(() =>
      readOpenProfileDbPaths({
        pid: 0,
        appDataDir: '/tmp',
        execFileSyncImpl: (() => {
          throw new Error('must not run');
        }) as never,
      }),
    ).toThrow(/pid/i);
  });
});

describe('local billing identity binding', () => {
  let workDir: string;
  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'orion-pi-billing-identity-'));
  });
  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  function writeIdentityFixture({
    deviceId = 'device-canonical-1',
    uid = 'uid-canonical-1',
    withBoundAccount = true,
    boundUid = uid,
  }: {
    deviceId?: string;
    uid?: string;
    withBoundAccount?: boolean;
    boundUid?: string;
  } = {}) {
    const appDataDir = join(workDir, 'app-data');
    mkdirSync(appDataDir, { recursive: true });
    writeFileSync(join(appDataDir, 'device_id.txt'), `${deviceId}\n`);
    if (withBoundAccount) {
      writeFileSync(
        join(appDataDir, 'bound-account.json'),
        `${JSON.stringify({ uid: boundUid })}\n`,
      );
    }
    const dbPath = join(appDataDir, 'profiles', uid, 'orion.db');
    mkdirSync(dirname(dbPath), { recursive: true });
    writeFileSync(dbPath, '');
    return { appDataDir, dbPath, deviceId, uid };
  }

  it('derives canonical device and UID from the active profile DB while ignoring inert bound-account state', () => {
    const fixture = writeIdentityFixture({ boundUid: 'stale-account-binding' });
    expect(
      resolveLocalBillingIdentity({
        appDataDir: fixture.appDataDir,
        dbPath: fixture.dbPath,
      }),
    ).toEqual({
      deviceId: fixture.deviceId,
      firebaseUid: fixture.uid,
      devicePath: join(fixture.appDataDir, 'device_id.txt'),
      profileDbPath: fixture.dbPath,
    });
  });

  it('derives the active UID from the profile DB when no obsolete binding file exists', () => {
    const fixture = writeIdentityFixture({ withBoundAccount: false });
    expect(
      resolveLocalBillingIdentity({
        appDataDir: fixture.appDataDir,
        dbPath: fixture.dbPath,
      }),
    ).toMatchObject({
      deviceId: fixture.deviceId,
      firebaseUid: fixture.uid,
      profileDbPath: fixture.dbPath,
    });
  });

  it('ignores a malformed inert bound-account file', () => {
    const fixture = writeIdentityFixture();
    writeFileSync(join(fixture.appDataDir, 'bound-account.json'), '{not-json');
    expect(
      resolveLocalBillingIdentity({
        appDataDir: fixture.appDataDir,
        dbPath: fixture.dbPath,
      }),
    ).toMatchObject({ firebaseUid: fixture.uid, profileDbPath: fixture.dbPath });
  });

  it('rejects a caller device id that disagrees with appData/device_id.txt', () => {
    const fixture = writeIdentityFixture();
    expect(() =>
      resolveLocalBillingIdentity({
        appDataDir: fixture.appDataDir,
        dbPath: fixture.dbPath,
        deviceId: 'device-spliced',
      }),
    ).toThrow(/device-id.*device_id\.txt/i);
  });

  it('rejects a DB path that is not exactly appData/profiles/<uid>/orion.db', () => {
    const fixture = writeIdentityFixture();
    const wrongDbPath = join(fixture.appDataDir, 'profiles', fixture.uid, 'nested', 'orion.db');
    mkdirSync(dirname(wrongDbPath), { recursive: true });
    writeFileSync(wrongDbPath, '');
    expect(() =>
      resolveLocalBillingIdentity({
        appDataDir: fixture.appDataDir,
        dbPath: wrongDbPath,
      }),
    ).toThrow(/db-path.*profiles.*uid.*orion\.db/i);
  });

  it('rejects the wrong DB basename inside an otherwise valid profile directory', () => {
    const fixture = writeIdentityFixture();
    const wrongDbPath = join(dirname(fixture.dbPath), 'other.db');
    writeFileSync(wrongDbPath, '');
    expect(() =>
      resolveLocalBillingIdentity({
        appDataDir: fixture.appDataDir,
        dbPath: wrongDbPath,
      }),
    ).toThrow(/db-path.*profiles.*uid.*orion\.db/i);
  });

  it('rejects a profile-shaped DB path outside appData', () => {
    const fixture = writeIdentityFixture();
    const outsideDbPath = join(workDir, 'outside', 'profiles', fixture.uid, 'orion.db');
    mkdirSync(dirname(outsideDbPath), { recursive: true });
    writeFileSync(outsideDbPath, '');
    expect(() =>
      resolveLocalBillingIdentity({
        appDataDir: fixture.appDataDir,
        dbPath: outsideDbPath,
      }),
    ).toThrow(/db-path.*profiles.*uid.*orion\.db/i);
  });

  it('rejects an invalid UID encoded in the active profile DB path', () => {
    const fixture = writeIdentityFixture({ uid: 'invalid uid' });
    expect(() =>
      resolveLocalBillingIdentity({
        appDataDir: fixture.appDataDir,
        dbPath: fixture.dbPath,
      }),
    ).toThrow(/profile UID.*invalid/i);
  });

  it('rejects a missing profile DB and a directory masquerading as orion.db', () => {
    const fixture = writeIdentityFixture();
    rmSync(fixture.dbPath);
    expect(() =>
      resolveLocalBillingIdentity({
        appDataDir: fixture.appDataDir,
        dbPath: fixture.dbPath,
      }),
    ).toThrow(/does not exist|not a file/i);

    mkdirSync(fixture.dbPath);
    expect(() =>
      resolveLocalBillingIdentity({
        appDataDir: fixture.appDataDir,
        dbPath: fixture.dbPath,
      }),
    ).toThrow(/does not exist|not a file/i);
  });

  it('rejects a profile DB file symlink that escapes appData', () => {
    const fixture = writeIdentityFixture();
    const outsideDbPath = join(workDir, 'outside-file.db');
    writeFileSync(outsideDbPath, '');
    rmSync(fixture.dbPath);
    symlinkSync(outsideDbPath, fixture.dbPath);
    expect(() =>
      resolveLocalBillingIdentity({
        appDataDir: fixture.appDataDir,
        dbPath: fixture.dbPath,
      }),
    ).toThrow(/symlink|canonical profile DB/i);
  });

  it('rejects a symlinked profile UID directory that escapes appData', () => {
    const fixture = writeIdentityFixture();
    const outsideProfileDir = join(workDir, 'outside-profile');
    mkdirSync(outsideProfileDir);
    writeFileSync(join(outsideProfileDir, 'orion.db'), '');
    rmSync(dirname(fixture.dbPath), { recursive: true, force: true });
    symlinkSync(outsideProfileDir, dirname(fixture.dbPath), 'dir');
    expect(() =>
      resolveLocalBillingIdentity({
        appDataDir: fixture.appDataDir,
        dbPath: fixture.dbPath,
      }),
    ).toThrow(/symlink|canonical profile DB/i);
  });

  it('rejects a caller Firebase UID that disagrees with the active profile DB', () => {
    const fixture = writeIdentityFixture();
    expect(() =>
      resolveLocalBillingIdentity({
        appDataDir: fixture.appDataDir,
        dbPath: fixture.dbPath,
        firebaseUid: 'uid-spliced',
      }),
    ).toThrow(/firebase-uid.*active profile DB/i);
  });

  it('accepts exact caller identity cross-checks', () => {
    const fixture = writeIdentityFixture();
    expect(
      resolveLocalBillingIdentity({
        appDataDir: fixture.appDataDir,
        dbPath: fixture.dbPath,
        deviceId: fixture.deviceId,
        firebaseUid: fixture.uid,
      }),
    ).toMatchObject({ deviceId: fixture.deviceId, firebaseUid: fixture.uid });
  });

  it('rejects an explicitly empty Firebase UID cross-check', () => {
    const fixture = writeIdentityFixture();
    expect(() =>
      resolveLocalBillingIdentity({
        appDataDir: fixture.appDataDir,
        dbPath: fixture.dbPath,
        firebaseUid: '',
      }),
    ).toThrow(/firebase-uid.*active profile DB/i);
  });

  it('rejects an explicitly empty device-id cross-check', () => {
    const fixture = writeIdentityFixture();
    expect(() =>
      resolveLocalBillingIdentity({
        appDataDir: fixture.appDataDir,
        dbPath: fixture.dbPath,
        deviceId: '',
      }),
    ).toThrow(/device-id.*device_id\.txt/i);
  });
});

// ---------------------------------------------------------------------------
// F5 — overall exit code: BLOCKED is typed-distinct from PASS and FAIL
// ---------------------------------------------------------------------------

describe('resolveExitCode (F5)', () => {
  it('all-PASS exits 0', async () => {
    const { resolveExitCode } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    expect(resolveExitCode(['PASS', 'PASS', 'PASS'])).toBe(0);
  });

  it('completed-with-typed-BLOCKED receipts exits 78 (assert-pi-billing-row convention), never 0', async () => {
    const { resolveExitCode } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    expect(resolveExitCode(['PASS', 'PASS', 'BLOCKED_CREDENTIALS'])).toBe(78);
    expect(resolveExitCode(['BLOCKED_USER_INTERACTION'])).toBe(78);
  });

  it('any FAIL wins over BLOCKED and exits 1', async () => {
    const { resolveExitCode } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    expect(resolveExitCode(['FAIL', 'BLOCKED_CREDENTIALS'])).toBe(1);
    expect(resolveExitCode(['PASS', 'FAIL'])).toBe(1);
  });

  it('an unknown status is treated as FAIL (fail-closed)', async () => {
    const { resolveExitCode } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    expect(resolveExitCode(['PASS', 'SKIPPED' as never])).toBe(1);
  });

  it('an empty/partially skipped proof can never exit green', async () => {
    const { resolveExitCode } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    expect(resolveExitCode([])).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// F6 — launch proof must not trust a pre-existing :1420 listener
// ---------------------------------------------------------------------------

describe('runLaunchLeg port pre-flight (F6)', () => {
  it('matches proof markers as complete normalized stderr lines, never substrings', () => {
    const marker = '[sidecar] Entry script: /Applications/Orion.app/Contents/Resources/sidecar/sdk-runner.mjs';
    expect(collectExactStderrMarkers(`${marker}.backup\n`, [marker])).toEqual([]);
    expect(collectExactStderrMarkers(`  ${marker}  \n`, [marker])).toEqual([marker]);
  });

  it('binds query-time proof markers to the exact manual conversation stderr prefix', () => {
    const { appPath } = makeAppFixture(workDir);
    const conversationId = 'conv_manual_exact_marker';
    const markers = requiredInstalledQueryMarkers(appPath, conversationId);
    const wrongConversation = markers
      .map((marker) => `[sidecar:conv_wrong:stderr] ${marker}`)
      .join('\n');
    const expectedPrefix = `[sidecar:${conversationId}:stderr] `;

    expect(
      collectExactStderrMarkers(wrongConversation, markers, { linePrefix: expectedPrefix }),
    ).toEqual([]);
    expect(
      collectExactStderrMarkers(
        markers.map((marker) => `${expectedPrefix}${marker}`).join('\n'),
        markers,
        { linePrefix: expectedPrefix },
      ),
    ).toEqual(markers);
  });

  let workDir: string;
  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'orion-pi-launch-spec-'));
  });
  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it('FAILs typed on an occupied port 1420 and never spawns the candidate', async () => {
    const { runLaunchLeg } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    expect(typeof runLaunchLeg).toBe('function');
    const { appPath } = makeAppFixture(workDir);
    const spawnImpl = (() => {
      throw new Error('spawn must not be called with the port occupied');
    }) as never;
    const leg = await runLaunchLeg({
      appPath,
      outDir: join(workDir, 'proof'),
      proofRunId: 'run-f6',
      spawnImpl,
      probeLaunchUrl: async () => true, // a stale Orion already listens
    });
    expect(leg.status).toBe('FAIL');
    expect(String(leg.detail?.error ?? '')).toMatch(/port .*occupied|close other Orion/i);
  });

  it('passes launch with every exact installed-runtime marker and waits for query markers later', async () => {
    const { runLaunchLeg } = await import(
      '../../../scripts/run-pi-installed-smoke.mjs'
    );
    const { appPath } = makeAppFixture(workDir);
    const requiredLaunchMarkers = requiredInstalledLaunchMarkers(appPath);
    const appDataDir = join(workDir, 'app-data');
    let spawned = false;
    let spawnEnv: NodeJS.ProcessEnv | undefined;
    const fakeChild = {
      pid: 4242,
      exitCode: null as number | null,
      stderr: {
        on: (event: string, cb: (chunk: Buffer) => void) => {
          if (event === 'data') cb(Buffer.from(`${requiredLaunchMarkers.join('\n')}\n`));
        },
      },
      on: (_event: string, _cb: (...a: unknown[]) => void) => {},
      once: (_event: string, _cb: (...a: unknown[]) => void) => {},
      kill: () => {
        fakeChild.exitCode = 0;
        return true;
      },
    };
    const leg = await runLaunchLeg({
      appPath,
      appDataDir,
      outDir: join(workDir, 'proof'),
      proofRunId: 'run-f6b',
      spawnImpl: ((_cmd: string, _args: string[], options: { env?: NodeJS.ProcessEnv }) => {
        spawned = true;
        spawnEnv = options.env;
        return fakeChild;
      }) as never,
      probeLaunchUrl: async () => false, // pre-flight: free
      pollLaunch: async () => {
        // The poll seam must only run after the spawn happened.
        expect(spawned).toBe(true);
        return true;
      },
      portOwnerProbe: async () => ({ pid: 4242, executable: join(appPath, 'Contents', 'MacOS', 'Orion') }),
    });
    expect(spawned).toBe(true);
    expect(leg.status).toBe('PASS');
    expect(leg.detail?.startupMarkers).toEqual(requiredLaunchMarkers);
    expect(leg.detail?.startupMarkers).not.toEqual(expect.arrayContaining(REQUIRED_QUERY_MARKERS));
    expect(spawnEnv?.ORION_APP_DATA_DIR).toBe(resolve(appDataDir));
  });

  it('FAILs when any one exact installed-runtime launch marker is absent', async () => {
    const { runLaunchLeg } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const { appPath } = makeAppFixture(workDir);
    const executable = join(appPath, 'Contents', 'MacOS', 'Orion');
    const requiredLaunchMarkers = requiredInstalledLaunchMarkers(appPath);

    for (const [index, omitted] of requiredLaunchMarkers.entries()) {
      const observed = requiredLaunchMarkers.filter((marker) => marker !== omitted);
      const fakeChild = {
        pid: 4250 + index,
        exitCode: null as number | null,
        stderr: {
          on: (event: string, cb: (chunk: Buffer) => void) => {
            if (event === 'data') cb(Buffer.from(`${observed.join('\n')}\n`));
          },
        },
        on: (_event: string, _cb: (...a: unknown[]) => void) => {},
        once: (_event: string, _cb: (...a: unknown[]) => void) => {},
        kill: () => {
          fakeChild.exitCode = 0;
          return true;
        },
      };
      const leg = await runLaunchLeg({
        appPath,
        outDir: join(workDir, 'proof'),
        proofRunId: `run-marker-${index}`,
        spawnImpl: (() => fakeChild) as never,
        probeLaunchUrl: async () => false,
        pollLaunch: async () => true,
        markerWaitMs: 5,
        portOwnerProbe: async () => ({ pid: 4250 + index, executable }),
      });
      expect(leg.status, omitted).toBe('FAIL');
      expect(String(leg.detail?.error ?? ''), omitted).toContain(omitted);
    }
  });

  it('FAILs when the installed executable resolves its source checkout instead of bundled resources', async () => {
    const { runLaunchLeg } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const { appPath } = makeAppFixture(workDir);
    const executable = join(appPath, 'Contents', 'MacOS', 'Orion');
    const fakeChild = {
      pid: 4299,
      exitCode: null as number | null,
      stderr: {
        on: (event: string, cb: (chunk: Buffer) => void) => {
          if (event === 'data') {
            cb(Buffer.from([
              ...REQUIRED_LAUNCH_MARKERS,
              '[sidecar] Project root (dev): /tmp/source-checkout',
              '[sidecar] Sidecar dir: /tmp/source-checkout/src-tauri/sidecar',
            ].join('\n') + '\n'));
          }
        },
      },
      on: (_event: string, _cb: (...a: unknown[]) => void) => {},
      once: (_event: string, _cb: (...a: unknown[]) => void) => {},
      kill: () => {
        fakeChild.exitCode = 0;
        return true;
      },
    };
    const leg = await runLaunchLeg({
      appPath,
      outDir: join(workDir, 'proof'),
      proofRunId: 'run-source-root',
      spawnImpl: (() => fakeChild) as never,
      probeLaunchUrl: async () => false,
      pollLaunch: async () => true,
      markerWaitMs: 5,
      portOwnerProbe: async () => ({ pid: 4299, executable }),
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/bundled|resources|production root|source checkout/i);
  });

  it('FAILs when the candidate answers but the ORION_PI_ONLY launch marker is not observed', async () => {
    const { runLaunchLeg } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const { appPath } = makeAppFixture(workDir);
    const fakeChild = {
      pid: 4343,
      exitCode: null as number | null,
      stderr: { on: (_event: string, _cb: (chunk: Buffer) => void) => {} },
      on: (_event: string, _cb: (...a: unknown[]) => void) => {},
      once: (_event: string, _cb: (...a: unknown[]) => void) => {},
      kill: () => {
        fakeChild.exitCode = 0;
        return true;
      },
    };
    const leg = await runLaunchLeg({
      appPath,
      outDir: join(workDir, 'proof'),
      proofRunId: 'run-markers',
      spawnImpl: (() => fakeChild) as never,
      probeLaunchUrl: async () => false,
      pollLaunch: async () => true,
      markerWaitMs: 5,
      portOwnerProbe: async () => ({ pid: 4343, executable: join(appPath, 'Contents', 'MacOS', 'Orion') }),
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/ORION_PI_ONLY|marker/i);
  });

  it('M1: a launch spawn error resolves a FAIL leg result instead of crashing the run', async () => {
    const { runLaunchLeg } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const { appPath } = makeAppFixture(workDir);
    const handlers = new Map<string, (...a: unknown[]) => void>();
    const fakeChild = {
      exitCode: null as number | null,
      stderr: { on: (_event: string, _cb: (chunk: Buffer) => void) => {} },
      on: (event: string, cb: (...a: unknown[]) => void) => {
        handlers.set(event, cb);
      },
      once: (event: string, cb: (...a: unknown[]) => void) => {
        handlers.set(event, cb);
      },
      kill: () => {
        fakeChild.exitCode = 1;
        handlers.get('exit')?.(1);
        return true;
      },
    };
    const leg = await runLaunchLeg({
      appPath,
      outDir: join(workDir, 'proof'),
      proofRunId: 'run-m1',
      spawnImpl: (() => {
        // Async spawn failure (the real ChildProcess 'error' contract).
        setTimeout(() => handlers.get('error')?.(new Error('spawn EPERM')), 0);
        return fakeChild;
      }) as never,
      probeLaunchUrl: async () => false,
      // The poll hangs — only the spawn-error path can settle the leg.
      pollLaunch: () => new Promise<boolean>(() => {}),
    });
    expect(leg.status).toBe('FAIL');
    expect(String(leg.detail?.error ?? '')).toContain('spawn EPERM');
  });
});

// ---------------------------------------------------------------------------
// M2 — scripted-smoke child watchdog
// ---------------------------------------------------------------------------

describe('installed live smoke tool isolation', () => {
  it('offers only the nonce canary and counts every tool start in the report', () => {
    const source = readFileSync(
      join(ROOT, 'src-tauri', 'sidecar', 'scripts', 'pi-installed-live-smoke.mjs'),
      'utf8',
    );
    const callStart = source.indexOf('runPiAgentQuery({');
    const callEnd = source.indexOf('\n      }),\n      timeout,', callStart);
    expect(callStart).toBeGreaterThanOrEqual(0);
    expect(callEnd).toBeGreaterThan(callStart);

    const lifecycleCall = source.slice(callStart, callEnd);
    expect(lifecycleCall).toContain('baseToolsOverride: [],');
    expect(lifecycleCall).toContain('customTools: [tool],');
    expect(source).toContain(
      "const toolStartEvents = events.filter((event) => event?.type === 'toolStart')",
    );
    expect(source).toContain(
      'const unexpectedToolStarts = toolStartEvents.length - canaryToolStarts',
    );
    expect(source).toContain('const toolStarts = toolStartEvents.length');
    expect(source).toContain('unexpectedToolStarts !== 0');
  });
});

describe('runScriptedSmokeLeg watchdog (M2)', () => {
  let workDir: string;
  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'orion-pi-smoke-wd-spec-'));
  });
  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  function makeInstalledFixture({
    realNode = false,
    smokeSource = '// stub\n',
  }: { realNode?: boolean; smokeSource?: string } = {}) {
    const { appPath } = makeAppFixture(workDir);
    const resourcesDir = join(appPath, 'Contents', 'Resources');
    mkdirSync(join(resourcesDir, 'node', 'bin'), { recursive: true });
    const bundledNode = join(resourcesDir, 'node', 'bin', 'node');
    if (realNode) symlinkSync(process.execPath, bundledNode);
    else writeFileSync(bundledNode, '#!/bin/sh\n');
    mkdirSync(join(resourcesDir, 'sidecar', 'scripts'), { recursive: true });
    const smokeScript = join(resourcesDir, 'sidecar', 'scripts', 'pi-installed-live-smoke.mjs');
    writeFileSync(smokeScript, smokeSource);
    return { appPath, bundledNode, smokeScript };
  }

  function smokeReport(appPath: string, overrides: Record<string, unknown> = {}) {
    return {
      schemaVersion: 1,
      ok: true,
      engine: 'pi',
      sidecarRoot: join(appPath, 'Contents', 'Resources', 'sidecar'),
      selectedModel: 'claude-sonnet-4-6',
      provider: 'orion-anthropic',
      modelId: 'claude-sonnet-4-6',
      toolExecutions: 1,
      toolStarts: 1,
      errorEvents: 0,
      completeEvents: 1,
      finalMarker: true,
      ...overrides,
    };
  }

  it('SIGKILLs a hung child and resolves FAIL with a watchdog-timeout detail', async () => {
    const { runScriptedSmokeLeg } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    expect(typeof runScriptedSmokeLeg).toBe('function');
    const { appPath } = makeInstalledFixture();
    const kills: string[] = [];
    const fakeChild = {
      stdout: { on: () => {} },
      stderr: { on: () => {} },
      on: (_event: string, _cb: (...a: unknown[]) => void) => {
        // Never emits exit/error — the child hangs forever.
      },
      kill: (signal?: string) => {
        kills.push(signal ?? 'SIGTERM');
        return true;
      },
    };
    const leg = await runScriptedSmokeLeg({
      appPath,
      model: 'google/gemini-3-pro-preview',
      confirmNetwork: false,
      outDir: join(workDir, 'proof'),
      proofRunId: 'run-m2',
      spawnImpl: (() => fakeChild) as never,
      watchdogMs: 40,
    });
    expect(leg.status).toBe('FAIL');
    expect(String(leg.detail?.error ?? '')).toContain('watchdog timeout');
    expect(kills).toContain('SIGKILL');
  });

  it('waits for close so stdout/stderr delivered after exit are validated before PASS', async () => {
    const { runScriptedSmokeLeg } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const { appPath } = makeInstalledFixture();
    const kills: string[] = [];
    let spawnEnv: NodeJS.ProcessEnv | undefined;
    const fakeChild = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: (signal?: string) => {
        kills.push(signal ?? 'SIGTERM');
        return true;
      },
    });
    const leg = await runScriptedSmokeLeg({
      appPath,
      model: 'claude-sonnet-4-6',
      confirmNetwork: false,
      outDir: join(workDir, 'proof'),
      proofRunId: 'run-m2b',
      spawnImpl: ((_cmd: string, _args: string[], options: { env?: NodeJS.ProcessEnv }) => {
        spawnEnv = options.env;
        setTimeout(() => {
          // A real ChildProcess can emit `exit` before its stdio is drained.
          fakeChild.emit('exit', 0, null);
          setTimeout(() => {
            fakeChild.stdout.emit('data', Buffer.from(`${JSON.stringify(smokeReport(appPath))}\n`));
            fakeChild.stderr.emit('data', Buffer.from(`${REQUIRED_QUERY_MARKERS.join('\n')}\n`));
            fakeChild.emit('close', 0, null);
          }, 5);
        }, 0);
        return fakeChild;
      }) as never,
      watchdogMs: 60_000,
    });
    expect(leg.status).toBe('PASS');
    expect(leg.detail?.report?.provider).toBe('orion-anthropic');
    // Spec 9 Task 16: the flag is deleted from the child env, not set.
    expect(spawnEnv).not.toHaveProperty('ORION_PI_ONLY');
    // Watchdog cleared + no kill: the observable no-spurious-kill contract.
    expect(kills).toHaveLength(0);
  });

  it('runs an explicit subscription route flag-off and forwards its vault OAuth root', async () => {
    const { runScriptedSmokeLeg } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const { appPath } = makeInstalledFixture();
    const vaultRoot = join(workDir, 'active-vault');
    mkdirSync(vaultRoot, { recursive: true });
    let spawnEnv: NodeJS.ProcessEnv | undefined;
    const fakeChild = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: () => true,
    });
    const leg = await runScriptedSmokeLeg({
      appPath,
      model: 'anthropic/claude-sonnet-4-6',
      vaultRoot,
      confirmNetwork: false,
      outDir: join(workDir, 'proof'),
      proofRunId: 'run-vault-forwarding',
      spawnImpl: ((_cmd: string, _args: string[], options: { env?: NodeJS.ProcessEnv }) => {
        spawnEnv = options.env;
        setTimeout(() => {
          const report = smokeReport(appPath, {
            selectedModel: 'anthropic/claude-sonnet-4-6',
            provider: 'anthropic',
            engine: 'pi',
          });
          fakeChild.stdout.emit('data', Buffer.from(`${JSON.stringify(report)}\n`));
          fakeChild.emit('close', 0, null);
        }, 0);
        return fakeChild;
      }) as never,
      watchdogMs: 2_000,
    });
    expect(leg.status).toBe('PASS');
    expect(leg.detail?.report?.provider).toBe('anthropic');
    expect(spawnEnv).not.toHaveProperty('ORION_PI_ONLY');
    expect(spawnEnv?.ORION_VAULT_ROOT).toBe(resolve(vaultRoot));
  });

  it('scrubs inherited Anthropic credentials from the vault-subscription canary', () => {
    const vaultRoot = join(workDir, 'explicit-vault');
    const env = buildScriptedSmokeEnv({
      model: 'anthropic/claude-sonnet-4-6',
      vaultRoot,
      baseEnv: {
        ORION_PI_ONLY: '1',
        ORION_VAULT_ROOT: '/wrong/inherited/vault',
        ANTHROPIC_OAUTH_TOKEN: 'inherited-oauth',
        ANTHROPIC_API_KEY: 'inherited-api-key',
        ANTHROPIC_BASE_URL: 'https://inherited.invalid',
        ANTHROPIC_AUTH_TOKEN: 'inherited-auth-token',
        SAFE_SENTINEL: 'preserved',
      },
    });
    expect(env).toMatchObject({
      ORION_VAULT_ROOT: resolve(vaultRoot),
      SAFE_SENTINEL: 'preserved',
    });
    expect(env.ANTHROPIC_OAUTH_TOKEN).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
  });

  it('FAILs a code-0 child unless stdout is exactly one sanitized success JSON object', async () => {
    const { runScriptedSmokeLeg } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const { appPath } = makeInstalledFixture();
    const fakeChild = {
      stdout: {
        on: (event: string, cb: (chunk: Buffer) => void) => {
          if (event === 'data') {
            cb(Buffer.from(`${JSON.stringify(smokeReport(appPath))}\n${JSON.stringify({ ok: true })}\n`));
          }
        },
      },
      stderr: {
        on: (event: string, cb: (chunk: Buffer) => void) => {
          if (event === 'data') cb(Buffer.from(`${REQUIRED_QUERY_MARKERS.join('\n')}\n`));
        },
      },
      on: (event: string, cb: (...a: unknown[]) => void) => {
        if (event === 'close') setTimeout(() => cb(0), 0);
      },
      kill: () => true,
    };
    const leg = await runScriptedSmokeLeg({
      appPath,
      model: 'claude-sonnet-4-6',
      confirmNetwork: false,
      outDir: join(workDir, 'proof'),
      proofRunId: 'run-json-contract',
      spawnImpl: (() => fakeChild) as never,
      watchdogMs: 60_000,
    });
    expect(leg.status).toBe('FAIL');
    expect(JSON.stringify(leg.detail)).toMatch(/exactly one|sanitized|json/i);
  });

  it('spawns a real Node child, drains split output, and exits despite a retained handle', async () => {
    const { runScriptedSmokeLeg } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const smokeSource = `
      const args = process.argv.slice(2)
      const value = (flag) => args[args.indexOf(flag) + 1]
      const sidecarRoot = value('--sidecar-root')
      const selectedModel = value('--model')
      const report = {
        schemaVersion: 1,
        ok: true,
        engine: 'pi',
        sidecarRoot,
        selectedModel,
        provider: 'orion-anthropic',
        modelId: 'claude-sonnet-4-6',
        toolExecutions: 1,
        toolStarts: 1,
        errorEvents: 0,
        completeEvents: 1,
        finalMarker: true,
      }
      const json = JSON.stringify(report)
      setInterval(() => {}, 10_000)
      process.stderr.write(${JSON.stringify(`${REQUIRED_QUERY_MARKERS.join('\n')}\n`)})
      process.stdout.write(json.slice(0, 17))
      setTimeout(() => {
        process.stdout.write(json.slice(17) + '\\n', () => process.exit(0))
      }, 15)
    `;
    const { appPath } = makeInstalledFixture({ realNode: true, smokeSource });
    const startedAt = Date.now();
    const leg = await runScriptedSmokeLeg({
      appPath,
      model: 'claude-sonnet-4-6',
      confirmNetwork: false,
      outDir: join(workDir, 'proof'),
      proofRunId: 'run-real-child',
      watchdogMs: 2_000,
    });
    expect(leg.status).toBe('PASS');
    expect(leg.detail?.report).toMatchObject({
      provider: 'orion-anthropic',
      toolExecutions: 1,
      finalMarker: true,
    });
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });

  it('accepts a [1m] selection when the installed router reports the normalized model id', async () => {
    const { validateInstalledSmokeReport } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const { appPath } = makeInstalledFixture();
    const report = smokeReport(appPath, {
      selectedModel: 'claude-sonnet-4-6[1m]',
      modelId: 'claude-sonnet-4-6',
    });
    expect(
      validateInstalledSmokeReport(`${JSON.stringify(report)}\n`, {
        sidecarRoot: join(appPath, 'Contents', 'Resources', 'sidecar'),
        selectedModel: 'claude-sonnet-4-6[1m]',
      }),
    ).toMatchObject({ modelId: 'claude-sonnet-4-6' });
  });

  it('rejects a sanitized report whose provider does not match the selected route', async () => {
    const { validateInstalledSmokeReport } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const { appPath } = makeInstalledFixture();
    const report = smokeReport(appPath, { provider: 'anthropic' });
    expect(() =>
      validateInstalledSmokeReport(`${JSON.stringify(report)}\n`, {
        sidecarRoot: join(appPath, 'Contents', 'Resources', 'sidecar'),
        selectedModel: 'claude-sonnet-4-6',
      }),
    ).toThrow(/sanitized contract/i);
  });
});

// ---------------------------------------------------------------------------
// M3 — --confirm-network requires ORION_PI_LIVE_SMOKE=1 at the CLI boundary
// ---------------------------------------------------------------------------

describe('CLI env double-gate (M3)', () => {
  async function runCli(args: string[], env: NodeJS.ProcessEnv = process.env) {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const run = promisify(execFile);
    return run(process.execPath, [join(ROOT, 'scripts', 'run-pi-installed-smoke.mjs'), ...args], {
      env,
      encoding: 'utf8',
    }).then(
      (result) => ({ code: 0, stdout: result.stdout, stderr: result.stderr }),
      (error: { code?: number; stdout?: string; stderr?: string }) => ({
        code: error.code ?? -1,
        stdout: error.stdout ?? '',
        stderr: error.stderr ?? '',
      }),
    );
  }

  it('refuses --confirm-network without ORION_PI_LIVE_SMOKE=1 with usage exit 2 BEFORE any receipt', async () => {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const run = promisify(execFile);
    const outDir = mkdtempSync(join(tmpdir(), 'orion-pi-m3-out-'));
    try {
      const env = { ...process.env };
      delete env.ORION_PI_LIVE_SMOKE;
      const result = await run(
        process.execPath,
        [
          join(ROOT, 'scripts', 'run-pi-installed-smoke.mjs'),
          '--app',
          join(outDir, 'missing.app'),
          '--model',
          'google/gemini-3-pro-preview',
          '--confirm-network',
          '--out-dir',
          outDir,
        ],
        { env, encoding: 'utf8' },
      ).then(
        (r) => ({ code: 0, stderr: r.stderr }),
        (err: { code?: number; stderr?: string }) => ({
          code: err.code ?? -1,
          stderr: err.stderr ?? '',
        }),
      );
      expect(result.code).toBe(2);
      expect(result.stderr).toContain('ORION_PI_LIVE_SMOKE');
      // No receipt (or any other artifact) may be minted by the refusal.
      expect(readdirSync(outDir)).toEqual([]);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it('documents the env gate in --help', async () => {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const run = promisify(execFile);
    const { stdout } = await run(
      process.execPath,
      [join(ROOT, 'scripts', 'run-pi-installed-smoke.mjs'), '--help'],
      { encoding: 'utf8' },
    );
    expect(stdout).toContain('ORION_PI_LIVE_SMOKE');
  });

  it('refuses partial --skip-launch/--skip-billing runs before attestation', async () => {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const run = promisify(execFile);
    const outDir = mkdtempSync(join(tmpdir(), 'orion-pi-skip-out-'));
    try {
      for (const skipFlag of ['--skip-launch', '--skip-billing']) {
        const result = await run(
          process.execPath,
          [
            join(ROOT, 'scripts', 'run-pi-installed-smoke.mjs'),
            '--app',
            join(outDir, 'missing.app'),
            '--model',
            'google/gemini-3-pro-preview',
            skipFlag,
            '--out-dir',
            outDir,
          ],
          { encoding: 'utf8' },
        ).then(
          () => ({ code: 0, stderr: '' }),
          (err: { code?: number; stderr?: string }) => ({
            code: err.code ?? -1,
            stderr: err.stderr ?? '',
          }),
        );
        expect(result.code).toBe(2);
        expect(result.stderr).toMatch(/partial|proof-green|refused/i);
        expect(readdirSync(outDir)).toEqual([]);
      }
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it('refuses mismatched manual identity, Haiku, wrong-prefix, and db-json inputs before attestation', async () => {
    const guardRoot = mkdtempSync(join(tmpdir(), 'orion-pi-manual-guards-'));
    const outDir = join(guardRoot, 'proof-that-must-not-exist');
    const appDataDir = join(guardRoot, 'app-data');
    const dbPath = join(appDataDir, 'profiles', 'uid', 'orion.db');
    mkdirSync(dirname(dbPath), { recursive: true });
    writeFileSync(dbPath, '');
    writeFileSync(join(appDataDir, 'device_id.txt'), 'device-1\n');
    writeFileSync(join(appDataDir, 'bound-account.json'), `${JSON.stringify({ uid: 'uid' })}\n`);
    const common = [
      '--manual-ui',
      '--app',
      join(guardRoot, 'missing.app'),
      '--app-data-dir',
      appDataDir,
      '--db-path',
      dbPath,
      '--out-dir',
      outDir,
    ];
    try {
      const cases = [
        {
          args: [
            ...common,
            '--model',
            'claude-sonnet-4-6',
            '--device-id',
            'device-spliced',
          ],
          error: /device-id.*device_id\.txt/i,
        },
        {
          args: [
            ...common,
            '--model',
            'claude-sonnet-4-6',
            '--firebase-uid',
            'uid-spliced',
          ],
          error: /firebase-uid.*active profile DB/i,
        },
        {
          args: [
            ...common,
            '--model',
            'claude-sonnet-4-6',
            '--firebase-uid',
            '',
          ],
          error: /firebase-uid.*active profile DB/i,
        },
        {
          args: [...common, '--model', 'claude-haiku-4-5', '--device-id', 'device-1'],
          error: /non-Haiku/i,
        },
        {
          args: [
            ...common,
            '--model',
            'claude-sonnet-4-6',
            '--device-id',
            'device-1',
            '--request-prefix',
            'pi-proxy-',
          ],
          error: /request-prefix proxy-/i,
        },
        {
          args: [
            ...common,
            '--model',
            'claude-sonnet-4-6',
            '--device-id',
            'device-1',
            '--db-json',
            join(guardRoot, 'row.json'),
          ],
          error: /db-json.*diagnostic-only/i,
        },
      ];
      for (const testCase of cases) {
        const result = await runCli(testCase.args);
        expect(result.code).toBe(2);
        expect(result.stderr).toMatch(testCase.error);
        expect(existsSync(outDir)).toBe(false);
      }
    } finally {
      rmSync(guardRoot, { recursive: true, force: true });
    }
  });

  it('refuses explicit Anthropic and OpenAI Codex routes without an existing vault auth store', async () => {
    const guardRoot = mkdtempSync(join(tmpdir(), 'orion-pi-subscription-guards-'));
    const outDir = join(guardRoot, 'proof-that-must-not-exist');
    const emptyVault = join(guardRoot, 'vault-without-auth');
    mkdirSync(emptyVault, { recursive: true });
    try {
      const cases = [
        {
          route: 'anthropic/claude-sonnet-4-6',
          vaultArgs: [] as string[],
        },
        {
          route: 'openai-codex/gpt-5.4',
          vaultArgs: ['--vault-root', emptyVault],
        },
      ];
      for (const testCase of cases) {
        const result = await runCli([
          '--app',
          join(guardRoot, 'missing.app'),
          '--model',
          testCase.route,
          '--out-dir',
          outDir,
          ...testCase.vaultArgs,
        ]);
        expect(result.code).toBe(2);
        expect(result.stderr).toMatch(/subscription routes.*vault-root|codex-oauth.*auth\.json/i);
        expect(existsSync(outDir)).toBe(false);
      }
    } finally {
      rmSync(guardRoot, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// L1 — parseArgs value flags refuse a missing value
// ---------------------------------------------------------------------------

describe('parseArgs missing-value handling (L1)', () => {
  it('throws "missing value" when a value flag has no value or eats the next flag', async () => {
    const { parseArgs } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    expect(() => parseArgs(['--app'])).toThrow(/missing value for --app/);
    expect(() => parseArgs(['--model', '--confirm-network'])).toThrow(/missing value for --model/);
    expect(() => parseArgs(['--app', 'x.app', '--out-dir'])).toThrow(/missing value for --out-dir/);
    // Boolean flags and well-formed values still parse.
    const args = parseArgs(['--app', 'x.app', '--model', 'google/g', '--confirm-network']);
    expect(args.confirmNetwork).toBe(true);
    expect(args.model).toBe('google/g');
  });
});

// ---------------------------------------------------------------------------
// Billing assertion seams
// ---------------------------------------------------------------------------

describe('assert-pi-billing-row', () => {
  it('resolves the worker-local binary only when installed and lockfile versions agree', () => {
    const workerRoot = mkdtempSync(join(tmpdir(), 'orion-worker-wrangler-spec-'));
    try {
      mkdirSync(join(workerRoot, 'node_modules', '.bin'), { recursive: true });
      mkdirSync(join(workerRoot, 'node_modules', 'wrangler'), { recursive: true });
      writeFileSync(join(workerRoot, 'node_modules', '.bin', 'wrangler'), '#!/bin/sh\n');
      writeFileSync(
        join(workerRoot, 'node_modules', 'wrangler', 'package.json'),
        JSON.stringify({ version: '4.78.0' }),
      );
      writeFileSync(
        join(workerRoot, 'package-lock.json'),
        JSON.stringify({ packages: { 'node_modules/wrangler': { version: '4.78.0' } } }),
      );
      const resolved = resolveLockedWrangler(workerRoot);
      expect(resolved.ok).toBe(true);
      expect(resolved.command).toBe(join(workerRoot, 'node_modules', '.bin', 'wrangler'));
      expect(resolved.installedVersion).toBe(resolved.lockedVersion);
      writeFileSync(
        join(workerRoot, 'node_modules', 'wrangler', 'package.json'),
        JSON.stringify({ version: '4.77.0' }),
      );
      expect(resolveLockedWrangler(workerRoot)).toMatchObject({ ok: false });
    } finally {
      rmSync(workerRoot, { recursive: true, force: true });
    }
  });
  it('maps its distinct missing-credential exit code to BLOCKED_CREDENTIALS', () => {
    expect(EXIT_CODES.BLOCKED_CREDENTIALS).not.toBe(EXIT_CODES.PASS);
    expect(EXIT_CODES.BLOCKED_CREDENTIALS).not.toBe(EXIT_CODES.FAIL);
    expect(mapBillingExitCode(EXIT_CODES.BLOCKED_CREDENTIALS)).toBe('BLOCKED_CREDENTIALS');
    expect(mapBillingExitCode(EXIT_CODES.PASS)).toBe('PASS');
    expect(mapBillingExitCode(EXIT_CODES.FAIL)).toBe('FAIL');
    expect(mapBillingExitCode(99)).toBe('FAIL');
  });

  it('builds a windowed exactly-one query plus disjoint server/client duplicate channels', () => {
    const sinceMs = Date.parse('2026-07-19T00:00:00.000Z');
    const { sql, forbiddenServerPrefix } = buildAssertQuery({
      requestPrefix: 'pi-proxy-',
      model: 'gemini-3-pro-preview',
      sinceMs,
      deviceId: 'device-1',
    });
    expect(forbiddenServerPrefix).toBe('proxy-');
    expect(sql).toContain("request_id LIKE 'pi-proxy-%'");
    expect(sql).toContain("request_id LIKE 'proxy-%'");
    expect(sql).toContain("request_id LIKE 'pi-%'");
    expect(sql).toContain("request_id NOT LIKE 'pi-proxy-%'");
    expect(sql).toContain("request_id LIKE 'cron-pi-%'");
    expect(sql).toContain("model = 'gemini-3-pro-preview'");
    expect(sql).toContain(`timestamp >= ${sinceMs}`);
    expect(sql).toContain("device_id = 'device-1'");
  });

  it('rejects SQL-unsafe inputs instead of interpolating them', () => {
    expect(() =>
      buildAssertQuery({
        requestPrefix: 'pi-proxy-',
        model: "x' OR '1'='1",
        sinceMs: 0,
      }),
    ).toThrow(/model/i);
  });

  it('evaluates EXACTLY ONE expected row and ZERO forbidden rows', () => {
    expect(
      evaluateBillingCounts({ expectedRows: 1, otherServerRows: 0, clientDuplicateRows: 0 }).ok,
    ).toBe(true);
    expect(
      evaluateBillingCounts({ expectedRows: 0, otherServerRows: 0, clientDuplicateRows: 0 }).ok,
    ).toBe(false);
    expect(
      evaluateBillingCounts({ expectedRows: 2, otherServerRows: 0, clientDuplicateRows: 0 }).ok,
    ).toBe(false);
    expect(
      evaluateBillingCounts({ expectedRows: 1, otherServerRows: 1, clientDuplicateRows: 0 }).ok,
    ).toBe(false);
    expect(
      evaluateBillingCounts({ expectedRows: 1, otherServerRows: 0, clientDuplicateRows: 1 }).ok,
    ).toBe(false);
  });

  it('classifies only credential failures as blocked; local execution failures stay FAIL', () => {
    const enoent = Object.assign(new Error('spawn npx ENOENT'), { code: 'ENOENT' });
    expect(classifyWranglerFailure(enoent)).toBe('fail');
    const auth = Object.assign(new Error('wrangler failed'), {
      stderr: 'Authentication error: please run wrangler login or set CLOUDFLARE_API_TOKEN',
    });
    expect(classifyWranglerFailure(auth)).toBe('blocked-credentials');
    const other = Object.assign(new Error('boom'), { stderr: 'D1_ERROR: no such table' });
    expect(classifyWranglerFailure(other)).toBe('fail');
  });

  it('refuses a Wrangler D1 JSON envelope whose success field is false', async () => {
    const result = await runBillingAssert({
      requestPrefix: 'proxy-',
      model: 'claude-sonnet-4-6',
      since: '2026-07-20T00:00:00.000Z',
      resolveWrangler: () => ({
        ok: true,
        command: join(ROOT, 'orion-worker', 'node_modules', '.bin', 'wrangler'),
        cwd: join(ROOT, 'orion-worker'),
        installedVersion: '4.78.0',
        lockedVersion: '4.78.0',
      }),
      exec: async () =>
        JSON.stringify([
          {
            success: false,
            results: [{ expected_rows: 1, other_server_rows: 0, client_duplicate_rows: 0 }],
          },
        ]),
      log: () => {},
    });
    expect(result.exitCode).toBe(EXIT_CODES.FAIL);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/unparseable wrangler output/i);
  });

  it('runBillingAssert drives the injected exec and returns PASS/FAIL/BLOCKED exit codes', async () => {
    const seen: string[][] = [];
    const cwds: Array<string | undefined> = [];
    const localWrangler = () => ({
      ok: true,
      command: join(ROOT, 'orion-worker', 'node_modules', '.bin', 'wrangler'),
      cwd: join(ROOT, 'orion-worker'),
      installedVersion: '4.78.0',
      lockedVersion: '4.78.0',
    });
    const okExec = async (cmd: string, args: string[], options?: { cwd?: string }) => {
      seen.push([cmd, ...args]);
      cwds.push(options?.cwd);
      return JSON.stringify([
        {
          results: [{ expected_rows: 1, other_server_rows: 0, client_duplicate_rows: 0 }],
          success: true,
        },
      ]);
    };
    const pass = await runBillingAssert({
      requestPrefix: 'pi-proxy-',
      model: 'gemini-3-pro-preview',
      since: '2026-07-19T00:00:00.000Z',
      exec: okExec,
      resolveWrangler: localWrangler,
    });
    expect(pass.exitCode).toBe(EXIT_CODES.PASS);
    expect(seen[0][0]).toBe(join(ROOT, 'orion-worker', 'node_modules', '.bin', 'wrangler'));
    expect(seen[0]).toContain('orion-usage');
    expect(seen[0]).toContain('--remote');
    // H1: wrangler must resolve from orion-worker's pinned install — never a
    // registry fetch of wrangler@latest with the operator's CF credentials.
    expect(seen[0]).not.toContain('npx');
    expect(cwds[0]).toBeDefined();
    expect(cwds[0]!.endsWith('orion-worker')).toBe(true);
    // --config is relative to the orion-worker cwd, not repo-root-relative.
    const configIdx = seen[0].indexOf('--config');
    expect(configIdx).toBeGreaterThan(-1);
    expect(seen[0][configIdx + 1]).toBe('wrangler.toml');

    const dup = await runBillingAssert({
      requestPrefix: 'pi-proxy-',
      model: 'gemini-3-pro-preview',
      since: '2026-07-19T00:00:00.000Z',
      resolveWrangler: localWrangler,
      exec: async () =>
        JSON.stringify([
          {
            results: [{ expected_rows: 2, other_server_rows: 0, client_duplicate_rows: 0 }],
            success: true,
          },
        ]),
    });
    expect(dup.exitCode).toBe(EXIT_CODES.FAIL);

    const blocked = await runBillingAssert({
      requestPrefix: 'pi-proxy-',
      model: 'gemini-3-pro-preview',
      since: '2026-07-19T00:00:00.000Z',
      resolveWrangler: localWrangler,
      exec: async () => {
        throw Object.assign(new Error('wrangler failed'), {
          stderr: 'Authentication error: please run wrangler login',
        });
      },
      log: () => {},
    });
    expect(blocked.exitCode).toBe(EXIT_CODES.BLOCKED_CREDENTIALS);

    const localExecutionFailure = await runBillingAssert({
      requestPrefix: 'pi-proxy-',
      model: 'gemini-3-pro-preview',
      since: '2026-07-19T00:00:00.000Z',
      resolveWrangler: localWrangler,
      exec: async () => {
        throw Object.assign(new Error('spawn local wrangler ENOENT'), { code: 'ENOENT' });
      },
      log: () => {},
    });
    expect(localExecutionFailure.exitCode).toBe(EXIT_CODES.FAIL);

    for (const reason of ['worker-local Wrangler is missing', 'Wrangler version mismatch']) {
      let called = false;
      const resolutionBlocked = await runBillingAssert({
        requestPrefix: 'pi-proxy-',
        model: 'gemini-3-pro-preview',
        since: '2026-07-19T00:00:00.000Z',
        resolveWrangler: () => ({ ok: false, reason }),
        exec: async () => {
          called = true;
          return '';
        },
        log: () => {},
      });
      expect(resolutionBlocked.exitCode).toBe(EXIT_CODES.FAIL);
      expect(resolutionBlocked.reason).toContain(reason);
      expect(called).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// npm wiring
// ---------------------------------------------------------------------------

describe('package.json wiring (C2)', () => {
  it('exposes the smoke:pi-installed script', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    expect(pkg.scripts['smoke:pi-installed']).toBe('node scripts/run-pi-installed-smoke.mjs');
  });
});

// ───────────────────────── Spec 9 Task 16 ─────────────────────────
// The de-flag's root cause was DRIFT: the harness demanded marker strings that
// no longer had emitters (the flag-forward line, the provenance line) or whose
// text had changed (the registry line). Every prior test passed because the
// fixtures supplied the expected strings themselves — a closed loop that could
// never notice the runtime had stopped emitting them. These bind the constants
// to the actual emitting source.
describe('installed-smoke marker contract is bound to real emitters (Spec 9 Task 16)', () => {
  const SIDECAR = join(ROOT, 'src-tauri', 'sidecar');

  it('every REQUIRED_QUERY_MARKERS entry is a literal some sidecar source emits', async () => {
    const { REQUIRED_QUERY_MARKERS } = await import('../../../scripts/run-pi-installed-smoke.mjs');
    expect(REQUIRED_QUERY_MARKERS.length).toBeGreaterThan(0);
    const registry = readFileSync(join(SIDECAR, 'engine', 'pi-model-registry.mjs'), 'utf8');
    for (const marker of REQUIRED_QUERY_MARKERS) {
      expect(registry, `no emitter for query marker: ${marker}`).toContain(marker);
    }
  });

  it('carries no marker naming the removed ORION_PI_ONLY flag', async () => {
    const mod = await import('../../../scripts/run-pi-installed-smoke.mjs');
    const all = [...mod.REQUIRED_LAUNCH_MARKERS, ...mod.REQUIRED_QUERY_MARKERS];
    for (const marker of all) {
      expect(marker, `marker still names the removed flag: ${marker}`).not.toMatch(/ORION_PI_ONLY/);
    }
  });

  it('does not re-export the orphaned REQUIRED_PI_ONLY_STARTUP_MARKERS', async () => {
    const mod = await import('../../../scripts/run-pi-installed-smoke.mjs');
    expect(mod).not.toHaveProperty('REQUIRED_PI_ONLY_STARTUP_MARKERS');
  });

  it('the report key contract is sorted — it is compared with JSON.stringify', () => {
    // A key inserted in the wrong position silently fails EVERY report, which
    // is exactly how this fix first broke six tests.
    const src = readFileSync(join(ROOT, 'scripts', 'run-pi-installed-smoke.mjs'), 'utf8');
    const block = src.slice(src.indexOf('const INSTALLED_SMOKE_REPORT_KEYS'));
    const keys = [...block.slice(0, block.indexOf('])')).matchAll(/'([a-zA-Z]+)'/g)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(5);
    expect(keys).toEqual([...keys].sort());
    expect(keys).toContain('engine');
    expect(keys).not.toContain('piOnly');
  });
});
