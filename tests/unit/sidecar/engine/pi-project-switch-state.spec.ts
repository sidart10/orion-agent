import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  _configure as configureContext,
  _reset as resetContext,
  clearContext,
  flushAll,
  recordPiCompletedTurn,
} from '../../../../src-tauri/sidecar/query/conversation-context.mjs';
import {
  archivePiProjectSwitchPersistence,
  PiProjectSwitchStateError,
  PROJECT_SWITCH_PENDING,
  consumePiProjectSwitchPreparedReceipt,
} from '../../../../src-tauri/sidecar/engine/pi-project-switch-state.mjs';

const EXPECTED_ID = '019f9000-1111-7222-8333-444455556666';
const NEXT_ID = '019f9000-2222-7222-8333-444455556666';
const DISCONNECTED_ID = '019f9000-3333-7222-8333-444455556666';
const BRANCH_ID = '019f9000-4444-7222-8333-444455556666';
const CHILD_FIXTURE = join(
  process.cwd(),
  'tests/unit/sidecar/engine/fixtures/pi-project-switch-child.mjs',
);

function buildChildEnv(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
  crashStage: string | null = null,
  extraEnv: Record<string, string> = {},
) {
  return {
    ...process.env,
    ORION_APP_DATA_DIR: root,
    ORION_TEST_CONVERSATION_ID: conversationId,
    ORION_TEST_EXPECTED_RUNTIME_ID: expectedRuntimeSessionId ?? '__NULL__',
    ...(crashStage ? { ORION_TEST_CRASH_STAGE: crashStage } : {}),
    ...extraEnv,
  };
}

function spawnChild(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
  crashStage: string | null = null,
  extraEnv: Record<string, string> = {},
) {
  const child = spawn(process.execPath, [CHILD_FIXTURE], {
    env: buildChildEnv(root, conversationId, expectedRuntimeSessionId, crashStage, extraEnv),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const completed = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolveChild) => {
    child.on('close', (code) => resolveChild({ code, stdout, stderr }));
  });
  return { child, completed };
}

async function runChild(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
  crashStage: string | null = null,
  extraEnv: Record<string, string> = {},
) {
  return spawnChild(root, conversationId, expectedRuntimeSessionId, crashStage, extraEnv).completed;
}

function spawnConsumeChild(
  root: string,
  conversationId: string,
  incomingRuntimeSessionId: string | null,
  extraEnv: Record<string, string> = {},
) {
  return spawnChild(root, conversationId, '__consume__', null, {
    ORION_TEST_MODE: 'consume',
    ORION_TEST_INCOMING_RUNTIME_ID: incomingRuntimeSessionId ?? '__NULL__',
    ORION_TEST_EFFECTIVE_CWD: '/tmp/orion-project',
    ...extraEnv,
  });
}

async function runConsumeChild(
  root: string,
  conversationId: string,
  incomingRuntimeSessionId: string | null,
  extraEnv: Record<string, string> = {},
) {
  return spawnConsumeChild(root, conversationId, incomingRuntimeSessionId, extraEnv).completed;
}

function spawnTempOwnerChild(
  root: string,
  conversationId: string,
  {
    token,
    action,
    createdBarrierDir,
    actionBarrierDir,
    outsideLinkPath = null,
    linkFinal = false,
  }: {
    token: string;
    action: 'hold' | 'remove_temp' | 'unlink_final';
    createdBarrierDir: string;
    actionBarrierDir: string;
    outsideLinkPath?: string | null;
    linkFinal?: boolean;
  },
) {
  const child = spawn(process.execPath, [CHILD_FIXTURE], {
    env: {
      ...process.env,
      ORION_APP_DATA_DIR: root,
      ORION_TEST_CONVERSATION_ID: conversationId,
      ORION_TEST_MODE: 'temp-owner',
      ORION_TEST_TEMP_OWNER_TOKEN: token,
      ORION_TEST_TEMP_OWNER_ACTION: action,
      ORION_TEST_TEMP_OWNER_CREATED_BARRIER_DIR: createdBarrierDir,
      ORION_TEST_TEMP_OWNER_ACTION_BARRIER_DIR: actionBarrierDir,
      ...(outsideLinkPath ? { ORION_TEST_TEMP_OWNER_OUTSIDE_LINK_PATH: outsideLinkPath } : {}),
      ...(linkFinal ? { ORION_TEST_TEMP_OWNER_LINK_FINAL: '1' } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const completed = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolveChild) => {
    child.on('close', (code) => resolveChild({ code, stdout, stderr }));
  });
  return {
    child,
    completed,
    paths: processLockPaths(root, conversationId, child.pid!, token),
  };
}

function parseChildResult(output: { stdout: string }) {
  return JSON.parse(output.stdout.trim().split('\n').find((line) => line.startsWith('RESULT:'))!.slice(7));
}

function lastStderrLine(output: { stderr: string }) {
  return output.stderr.trim().split('\n').at(-1) ?? '';
}

function waitForPath(
  path: string,
  predicate: (path: string) => boolean = existsSync,
  attempts = 500,
) {
  return (async () => {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (predicate(path)) return;
      await new Promise((resolveBarrier) => setTimeout(resolveBarrier, 10));
    }
    throw new Error(`path did not satisfy predicate: ${path}`);
  })();
}

async function releaseBarrier(barrierDir: string, expectedReadyCount: number) {
  const goPath = join(barrierDir, 'go');
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const readyCount = existsSync(barrierDir)
      ? readdirSync(barrierDir).filter((name) => name.endsWith('.ready')).length
      : 0;
    if (readyCount >= expectedReadyCount) {
      writeFileSync(goPath, 'go\n');
      return;
    }
    await new Promise((resolveBarrier) => setTimeout(resolveBarrier, 10));
  }
  throw new Error(`barrier did not reach ${expectedReadyCount} ready children`);
}

async function waitForStageBarrierReady(barrierDir: string, stage: string, expectedReadyCount: number) {
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const readyCount = existsSync(barrierDir)
      ? readdirSync(barrierDir).filter((name) => name.endsWith(`.${stage}.ready`)).length
      : 0;
    if (readyCount >= expectedReadyCount) {
      return;
    }
    await new Promise((resolveBarrier) => setTimeout(resolveBarrier, 10));
  }
  throw new Error(`stage barrier ${stage} did not reach ${expectedReadyCount} ready children`);
}

function clearStageReadyFiles(barrierDir: string, stage: string) {
  if (!existsSync(barrierDir)) return;
  for (const name of readdirSync(barrierDir).filter((entry) => entry.endsWith(`.${stage}.ready`))) {
    rmSync(join(barrierDir, name));
  }
}

async function releaseStageBarrier(barrierDir: string, stage: string, expectedReadyCount: number) {
  await waitForStageBarrierReady(barrierDir, stage, expectedReadyCount);
  writeFileSync(join(barrierDir, `${stage}.go`), 'go\n');
}

function writeStaleProcessLock(
  root: string,
  conversationId: string,
  { withTempLink = false }: { withTempLink?: boolean } = {},
) {
  const lockDir = join(root, 'pi-project-switch-locks', conversationId);
  mkdirSync(lockDir, { recursive: true });
  const pid = 999_999;
  const ownerToken = 'dead-owner-token';
  const bytes = processLockBytes(pid, ownerToken);
  const { temp, final } = processLockPaths(root, conversationId, pid, ownerToken);
  if (withTempLink) {
    writeFileSync(temp, bytes);
    linkSync(temp, final);
  } else {
    writeFileSync(final, bytes);
  }
  return { lockDir, final, temp, pid, ownerToken, bytes };
}

function processLockBytes(pid = 999_999, ownerToken = 'dead-owner-token') {
  return Buffer.from(`${JSON.stringify({
    schema: 'orion.pi-project-switch.publication-lock',
    version: 1,
    operationKey: 'a'.repeat(64),
    ownerToken,
    pid,
  })}\n`);
}

function processLockPaths(root: string, conversationId: string, pid = 999_999, ownerToken = 'dead-owner-token') {
  const lockDir = join(root, 'pi-project-switch-locks', conversationId);
  return {
    lockDir,
    final: join(lockDir, 'publication.lock.json'),
    temp: join(lockDir, `.publication.lock.json.${pid}.${ownerToken}.tmp`),
    tombstone: join(lockDir, `.publication.lock.json.${pid}.${ownerToken}.stale`),
  };
}

function consumeDir(root: string, conversationId: string) {
  return join(root, 'pi-project-switch-consume', conversationId);
}

function sessionDir(root: string, conversationId: string) {
  return join(root, 'pi-sessions', conversationId);
}

function sessionHeaderId(path: string) {
  const [headerLine] = readFileSync(path, 'utf8').split('\n');
  return JSON.parse(headerLine).id as string;
}

function pruneSessionFiles(root: string, conversationId: string, keepRuntimeSessionIds: string[]) {
  const dir = sessionDir(root, conversationId);
  if (!existsSync(dir)) return;
  const keep = new Set(keepRuntimeSessionIds);
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (!keep.has(sessionHeaderId(path))) {
      rmSync(path);
    }
  }
}

function resetSessionDirectoryToSingleRuntime(
  root: string,
  conversationId: string,
  runtimeSessionId: string,
) {
  rmSync(sessionDir(root, conversationId), { recursive: true, force: true });
  writeSession(root, conversationId, runtimeSessionId);
}

function readConsumeEntries(root: string, conversationId: string) {
  const dir = consumeDir(root, conversationId);
  if (!existsSync(dir)) return [];
  const pattern = /^([a-f0-9]{64})\.([1-9]\d*)\.(attempt|claim|consumed|released)\.json$/;
  return readdirSync(dir)
    .sort()
    .map((name) => {
      const match = pattern.exec(name);
      if (!match) return null;
      return {
        name,
        path: join(dir, name),
        operationKey: match[1],
        ordinal: Number(match[2]),
        kind: match[3] as 'attempt' | 'claim' | 'consumed' | 'released',
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
}

function latestConsumeFamilyPaths(root: string, conversationId: string) {
  const entries = readConsumeEntries(root, conversationId);
  const latestOrdinal = entries.reduce((max, entry) => Math.max(max, entry.ordinal), 0);
  return consumeFamilyPaths(root, conversationId, latestOrdinal);
}

function consumeFamilyPaths(root: string, conversationId: string, ordinal: number) {
  const entries = readConsumeEntries(root, conversationId);
  const familyEntries = entries.filter((entry) => entry.ordinal === ordinal);
  return {
    ordinal,
    attempt: familyEntries.find((entry) => entry.kind === 'attempt')?.path ?? null,
    claim: familyEntries.find((entry) => entry.kind === 'claim')?.path ?? null,
    consumed: familyEntries.find((entry) => entry.kind === 'consumed')?.path ?? null,
    released: familyEntries.find((entry) => entry.kind === 'released')?.path ?? null,
  };
}

function consumeFamilyKinds(root: string, conversationId: string, ordinal: number) {
  return readConsumeEntries(root, conversationId)
    .filter((entry) => entry.ordinal === ordinal)
    .map((entry) => entry.kind)
    .sort();
}

function consumeOperationFamilyPaths(
  root: string,
  conversationId: string,
  operationKey: string,
  ordinal: number,
) {
  const familyEntries = readConsumeEntries(root, conversationId).filter(
    (entry) => entry.operationKey === operationKey && entry.ordinal === ordinal,
  );
  return {
    ordinal,
    attempt: familyEntries.find((entry) => entry.kind === 'attempt')?.path ?? null,
    claim: familyEntries.find((entry) => entry.kind === 'claim')?.path ?? null,
    consumed: familyEntries.find((entry) => entry.kind === 'consumed')?.path ?? null,
    released: familyEntries.find((entry) => entry.kind === 'released')?.path ?? null,
  };
}

function consumeOperationFamilyKinds(
  root: string,
  conversationId: string,
  operationKey: string,
  ordinal: number,
) {
  return readConsumeEntries(root, conversationId)
    .filter((entry) => entry.operationKey === operationKey && entry.ordinal === ordinal)
    .map((entry) => entry.kind)
    .sort();
}

function snapshotFileIdentity(path: string) {
  return {
    bytes: readFileSync(path),
    stat: lstatSync(path, { bigint: true }),
  };
}

function expectFileIdentityUnchanged(
  path: string,
  snapshot: ReturnType<typeof snapshotFileIdentity>,
) {
  expect(readFileSync(path)).toEqual(snapshot.bytes);
  const stat = lstatSync(path, { bigint: true });
  expect(stat.dev).toBe(snapshot.stat.dev);
  expect(stat.ino).toBe(snapshot.stat.ino);
  expect(stat.nlink).toBe(snapshot.stat.nlink);
}

function snapshotConsumeOperationFamily(
  root: string,
  conversationId: string,
  operationKey: string,
  ordinal: number,
) {
  const family = consumeOperationFamilyPaths(root, conversationId, operationKey, ordinal);
  return {
    attempt: family.attempt ? snapshotFileIdentity(family.attempt) : null,
    claim: family.claim ? snapshotFileIdentity(family.claim) : null,
    consumed: family.consumed ? snapshotFileIdentity(family.consumed) : null,
    released: family.released ? snapshotFileIdentity(family.released) : null,
  };
}

function expectConsumeOperationFamilySnapshotUnchanged(
  root: string,
  conversationId: string,
  operationKey: string,
  ordinal: number,
  snapshot: ReturnType<typeof snapshotConsumeOperationFamily>,
) {
  const family = consumeOperationFamilyPaths(root, conversationId, operationKey, ordinal);
  if (snapshot.attempt) {
    expect(family.attempt).toBeTruthy();
    expectFileIdentityUnchanged(family.attempt!, snapshot.attempt);
  }
  if (snapshot.claim) {
    expect(family.claim).toBeTruthy();
    expectFileIdentityUnchanged(family.claim!, snapshot.claim);
  }
  if (snapshot.consumed) {
    expect(family.consumed).toBeTruthy();
    expectFileIdentityUnchanged(family.consumed!, snapshot.consumed);
  }
  if (snapshot.released) {
    expect(family.released).toBeTruthy();
    expectFileIdentityUnchanged(family.released!, snapshot.released);
  } else {
    expect(family.released).toBeNull();
  }
}

async function seedPreparedProjectSwitch(root: string, conversationId: string) {
  const seeded = await consumePiProjectSwitchPreparedReceipt({
    conversationId,
    incomingRuntimeSessionId: null,
    effectiveCwd: '/tmp/orion-project',
  });
  expect(seeded.status).toBe('seed');
  if (seeded.status !== 'seed') {
    throw new Error('expected seed status');
  }
  expect(seeded.preflightResult(true)).toBe(true);
  expect(seeded.promptResolved()).toBe(true);
  return seeded;
}

async function consumePreparedProjectSwitchWithCanonicalTransition(
  root: string,
  conversationId: string,
  requestId: string,
) {
  const seeded = await seedPreparedProjectSwitch(root, conversationId);
  await writeCanonicalTransitionTurn(
    root,
    conversationId,
    seeded.adoptedRuntimeSessionId,
    seeded.canonicalTransition!,
    requestId,
  );
  return seeded;
}

async function completeProjectSwitchAndPrepareNext(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string,
  requestId: string,
) {
  const seeded = await consumePreparedProjectSwitchWithCanonicalTransition(
    root,
    conversationId,
    requestId,
  );
  await archivePiProjectSwitchPersistence({
    conversationId,
    expectedRuntimeSessionId: seeded.adoptedRuntimeSessionId,
  });
  expect(seeded.canonicalTransition?.expectedRuntimeSessionId).toBe(expectedRuntimeSessionId);
  return seeded;
}

function rewriteCompletedConsumeFamilyAdoptedRuntimeSessionId(
  root: string,
  conversationId: string,
  operationKey: string,
  ordinal: number,
  adoptedRuntimeSessionId: string,
) {
  const family = consumeOperationFamilyPaths(root, conversationId, operationKey, ordinal);
  if (!family.attempt || !family.claim || !family.consumed) {
    throw new Error('expected exact completed consume family');
  }
  const attempt = readJsonManifest(family.attempt);
  attempt.adoptedRuntimeSessionId = adoptedRuntimeSessionId;
  writeJsonManifest(family.attempt, attempt);

  const claim = readJsonManifest(family.claim);
  claim.adoptedRuntimeSessionId = adoptedRuntimeSessionId;
  claim.attemptSha256 = sha256(canonicalManifestBytes(attempt));
  writeJsonManifest(family.claim, claim);

  const consumed = readJsonManifest(family.consumed);
  consumed.adoptedRuntimeSessionId = adoptedRuntimeSessionId;
  consumed.claimSha256 = sha256(canonicalManifestBytes(claim));
  writeJsonManifest(family.consumed, consumed);
}

function consumeTempPath(finalPath: string, kind: 'attempt' | 'claim' | 'consumed' | 'released') {
  return join(
    dirname(finalPath),
    `.${basename(finalPath)}.999999.dead-owner-token.${kind}.tmp`,
  );
}

function readJsonManifest(path: string) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function writeJsonManifest(path: string, value: unknown) {
  writeFileSync(path, `${JSON.stringify(value)}\n`);
}

function canonicalManifestBytes(value: unknown) {
  return Buffer.from(`${JSON.stringify(value)}\n`);
}

function appendedNonHeaderTurnBytes(id = 'tail-1') {
  return Buffer.from(
    `${JSON.stringify({
      type: 'message',
      id,
      parentId: 'a1b2c3d4',
      timestamp: '2026-07-22T00:00:02.000Z',
      message: { role: 'assistant', content: 'tail', timestamp: 2 },
    })}\n`,
  );
}

function appendNonHeaderTurn(sessionFilePath: string, id = 'tail-1') {
  const adoptedBefore = readFileSync(sessionFilePath);
  writeFileSync(sessionFilePath, Buffer.concat([adoptedBefore, appendedNonHeaderTurnBytes(id)]));
}

function consumeRecordPath(root: string, conversationId: string, operationKey: string, ordinal: number, kind: 'attempt' | 'claim' | 'consumed' | 'released') {
  return join(consumeDir(root, conversationId), `${operationKey}.${ordinal}.${kind}.json`);
}

async function createTempOnlyConsumeFamily(
  root: string,
  conversationId: string,
  kind: 'attempt' | 'claim' | 'consumed',
) {
  let adoptedRuntimeSessionId: string | null = null;
  let finalPath: string | null = null;
  let sessionFilePath: string | null = null;
  if (kind === 'consumed') {
    const consumed = await runConsumeChild(root, conversationId, null, {
      ORION_TEST_CONSUME_PREFLIGHT: 'accept',
      ORION_TEST_APPEND_NON_HEADER_BEFORE_PROMPT_RESOLVED: '1',
    });
    expect(consumed.code).toBe(0);
    const consumedResult = parseChildResult(consumed);
    expect(consumedResult.status).toBe('seed');
    expect(consumedResult.preflightAccepted).toBe(true);
    adoptedRuntimeSessionId = consumedResult.adoptedRuntimeSessionId;
    finalPath = latestConsumeFamilyPaths(root, conversationId).consumed;
  } else {
    const seededOutput = await runConsumeChild(root, conversationId, null);
    expect(seededOutput.code).toBe(0);
    const seeded = parseChildResult(seededOutput);
    expect(seeded.status).toBe('seed');
    adoptedRuntimeSessionId = seeded.adoptedRuntimeSessionId;
    sessionFilePath = seeded.sessionFilePath;
    if (kind === 'attempt') {
      const firstFamily = latestConsumeFamilyPaths(root, conversationId);
      rmSync(firstFamily.claim!);
      rmSync(seeded.sessionFilePath);
      finalPath = firstFamily.attempt;
    } else {
      finalPath = latestConsumeFamilyPaths(root, conversationId).claim;
    }
  }
  if (!finalPath) {
    throw new Error('expected temp-only final path');
  }
  const familyMatch = /^([a-f0-9]{64})\.([1-9]\d*)\./.exec(basename(finalPath));
  if (!familyMatch) {
    throw new Error('expected temp-only family identity');
  }
  const tempPath = consumeTempPath(finalPath, kind);
  renameSync(finalPath, tempPath);
  return {
    kind,
    operationKey: familyMatch[1],
    ordinal: Number(familyMatch[2]),
    adoptedRuntimeSessionId,
    finalPath,
    tempPath,
    sessionFilePath,
    bytes: readFileSync(tempPath),
    stat: lstatSync(tempPath, { bigint: true }),
  };
}

function findOnlyConsumeTempPath(
  root: string,
  conversationId: string,
  suffix: '.attempt.tmp' | '.claim.tmp' | '.consumed.tmp',
) {
  const matches = readdirSync(consumeDir(root, conversationId)).filter((name) =>
    name.endsWith(suffix),
  );
  expect(matches).toHaveLength(1);
  return join(consumeDir(root, conversationId), matches[0]!);
}

async function crashChildIntoTempOnlyConsumeFamily(
  root: string,
  conversationId: string,
  kind: 'claim' | 'consumed',
) {
  const exitStage =
    kind === 'claim'
      ? 'claimTempFlushedBeforeFinalLink'
      : 'consumedTempFlushedBeforeFinalLink';
  const crashed = await runConsumeChild(root, conversationId, null, {
    ...(kind === 'consumed'
      ? {
          ORION_TEST_CONSUME_PREFLIGHT: 'accept',
          ORION_TEST_APPEND_NON_HEADER_BEFORE_PROMPT_RESOLVED: '1',
        }
      : {}),
    ORION_TEST_CONSUME_STAGE_EXIT: exitStage,
    ORION_TEST_CONSUME_EXIT_CODE: '73',
  });
  expect(crashed.code).toBe(73);

  const tempPath = findOnlyConsumeTempPath(
    root,
    conversationId,
    kind === 'claim' ? '.claim.tmp' : '.consumed.tmp',
  );
  const family = latestConsumeFamilyPaths(root, conversationId);
  const attempt = readJsonManifest(family.attempt!);
  const finalPath = consumeRecordPath(
    root,
    conversationId,
    attempt.operationKey,
    attempt.attemptOrdinal,
    kind,
  );
  expect(existsSync(finalPath!)).toBe(false);
  return {
    kind,
    operationKey: attempt.operationKey,
    ordinal: attempt.attemptOrdinal,
    adoptedRuntimeSessionId: attempt.adoptedRuntimeSessionId,
    finalPath: finalPath!,
    tempPath,
    sessionFilePath: consumeDir(root, conversationId),
    bytes: readFileSync(tempPath),
    stat: lstatSync(tempPath, { bigint: true }),
  };
}

function writeClaimedStaleProcessLock(
  root: string,
  conversationId: string,
  { withTempLink = false, pid = 999_999, ownerToken = 'dead-owner-token' } = {},
) {
  const paths = processLockPaths(root, conversationId, pid, ownerToken);
  mkdirSync(paths.lockDir, { recursive: true });
  const bytes = processLockBytes(pid, ownerToken);
  writeFileSync(paths.tombstone, bytes);
  if (withTempLink) {
    linkSync(paths.tombstone, paths.temp);
  }
  return { ...paths, bytes, pid, ownerToken };
}

function replaceProcessLockDir(root: string, conversationId: string, suffix: string) {
  const lockDir = join(root, 'pi-project-switch-locks', conversationId);
  const displaced = `${lockDir}-${suffix}-displaced`;
  renameSync(lockDir, displaced);
  mkdirSync(lockDir, { recursive: true });
  return {
    lockDir,
    displaced,
    displacedEntries: readdirSync(displaced).sort(),
    replacementEntries: readdirSync(lockDir).sort(),
  };
}

async function expectProcessLockParentReplacementReject(
  root: string,
  conversationId: string,
  stage: string,
  expectedRuntimeSessionId: string | null,
) {
  const seamDir = join(root, `lock-parent-replacement-${stage}`);
  const operation = runChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      stage,
      dir: seamDir,
    }),
  });
  await waitForStageBarrierReady(seamDir, stage, 1);
  const replaced = replaceProcessLockDir(root, conversationId, stage);
  writeFileSync(join(seamDir, `${stage}.go`), 'go\n');
  const failed = await operation;
  expect(failed.code, failed.stderr).toBe(2);
  expect(failed.stdout).toBe('');
  expect(lastStderrLine(failed)).toContain('PI_PROJECT_SWITCH_RACE');
  expect(readdirSync(replaced.displaced).sort()).toEqual(replaced.displacedEntries);
  expect(readdirSync(replaced.lockDir).sort()).toEqual(replaced.replacementEntries);
  return replaced;
}

function leafName(path: string) {
  return path.split('/').at(-1)!;
}

function expectProcessLockEntries(replaced: { displaced: string }, names: string[]) {
  for (const name of names) {
    expect(existsSync(join(replaced.displaced, name))).toBe(true);
  }
}

async function expectForeignClaimDestinationReject(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: false });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(root, 'lock-foreign-claim-destination');
  const operation = runChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      stage: 'acquireProcessLockBeforeStaleClaimRename',
      dir: seamDir,
    }),
  });
  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  const foreignClaimBytes = Buffer.from(stale.bytes);
  writeFileSync(claim.tombstone, foreignClaimBytes);
  const foreignClaimBefore = lstatSync(claim.tombstone, { bigint: true });
  const finalBefore = lstatSync(stale.final, { bigint: true });
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  const failed = await operation;
  expect(failed.code, failed.stderr).toBe(2);
  expect(failed.stdout).toBe('');
  expect(lastStderrLine(failed)).toContain('PI_PROJECT_SWITCH_STATE_CORRUPT');
  expect(readFileSync(claim.tombstone)).toEqual(foreignClaimBytes);
  expect(readFileSync(stale.final)).toEqual(stale.bytes);
  const foreignClaimAfter = lstatSync(claim.tombstone, { bigint: true });
  const finalAfter = lstatSync(stale.final, { bigint: true });
  expect([foreignClaimAfter.dev, foreignClaimAfter.ino]).toEqual([foreignClaimBefore.dev, foreignClaimBefore.ino]);
  expect([finalAfter.dev, finalAfter.ino]).toEqual([finalBefore.dev, finalBefore.ino]);
  return stale;
}

async function expectExactMovedClaimRetry(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(root, 'lock-exact-moved-claim');
  const operation = runChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      stage: 'acquireProcessLockBeforeStaleClaimRename',
      dir: seamDir,
    }),
  });
  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  const claimAfterMove = lstatSync(claim.tombstone, { bigint: true });
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  const completed = await operation;
  expect(completed.code, completed.stderr).toBe(0);
  const result = parseChildResult(completed);
  expect(['archived', 'adopted']).toContain(result.status);
  const converged = await archivePiProjectSwitchPersistence({
    conversationId,
    expectedRuntimeSessionId,
  });
  expect(['archived', 'adopted']).toContain(converged.status);
  expect(existsSync(claim.tombstone)).toBe(false);
  expect(existsSync(stale.temp)).toBe(false);
  const lockDir = join(root, 'pi-project-switch-locks', conversationId);
  expect(readdirSync(lockDir).filter((name) => name.endsWith('.stale') || name.endsWith('.tmp'))).toEqual([]);
  return claimAfterMove;
}

async function expectObservedClaimVanishedWinnerLiveFinalConverges(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const loserSeamDir = join(root, 'lock-observed-claim-live-final-loser');
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: loserSeamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'observedStaleProcessLockBeforePostInspectionRestat',
      ],
      signalStages: [
        'observedStaleProcessLockExactClaim',
        'acquireProcessLockObservedMissingOrReplacement',
      ],
    }),
  });

  await waitForStageBarrierReady(loserSeamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  const movedClaimBeforeWinner = lstatSync(claim.tombstone, { bigint: true });
  writeFileSync(join(loserSeamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  await waitForStageBarrierReady(loserSeamDir, 'observedStaleProcessLockExactClaim', 1);

  const winnerSeamDir = join(root, 'lock-observed-claim-live-final-winner');
  const winner = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      stage: 'releaseProcessLockBeforeFinalUnlink',
      dir: winnerSeamDir,
    }),
  });
  await waitForStageBarrierReady(winnerSeamDir, 'releaseProcessLockBeforeFinalUnlink', 1);

  expect(existsSync(claim.tombstone)).toBe(false);
  expect(existsSync(stale.temp)).toBe(false);
  const liveFinalBytes = readFileSync(stale.final);
  const liveFinalStat = lstatSync(stale.final, { bigint: true });
  const liveFinal = JSON.parse(liveFinalBytes.toString('utf8'));
  expect(liveFinalBytes).not.toEqual(stale.bytes);
  expect(liveFinal.pid).not.toBe(stale.pid);
  expect(liveFinal.ownerToken).not.toBe(stale.ownerToken);
  expect([liveFinalStat.dev, liveFinalStat.ino]).not.toEqual([
    movedClaimBeforeWinner.dev,
    movedClaimBeforeWinner.ino,
  ]);

  writeFileSync(join(loserSeamDir, 'observedStaleProcessLockBeforePostInspectionRestat.go'), 'go\n');
  await waitForStageBarrierReady(loserSeamDir, 'acquireProcessLockObservedMissingOrReplacement', 1);
  writeFileSync(join(winnerSeamDir, 'releaseProcessLockBeforeFinalUnlink.go'), 'go\n');

  const [winnerDone, loserDone] = await Promise.all([winner.completed, loser.completed]);
  expect(winnerDone.code, winnerDone.stderr).toBe(0);
  expect(loserDone.code, loserDone.stderr).toBe(0);
  const statuses = [parseChildResult(winnerDone).status, parseChildResult(loserDone).status].sort();
  expect(statuses).toEqual(['adopted', 'archived']);

  const lockDir = join(root, 'pi-project-switch-locks', conversationId);
  expect(readdirSync(lockDir).filter((name) => name.endsWith('.stale') || name.endsWith('.tmp'))).toEqual([]);
}

async function expectObservedClaimPostInspectionReject(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
  mutate: (input: {
    stale: ReturnType<typeof writeStaleProcessLock>;
    claim: ReturnType<typeof processLockPaths>;
    seamDir: string;
  }) => Array<{ path: string; bytes: Buffer; stat: ReturnType<typeof lstatSync> }>,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(root, `lock-observed-claim-reject-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'observedStaleProcessLockBeforePostInspectionRestat',
      ],
      signalStages: ['observedStaleProcessLockExactClaim'],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'observedStaleProcessLockExactClaim', 1);

  const preserved = mutate({ stale, claim, seamDir });
  writeFileSync(join(seamDir, 'observedStaleProcessLockBeforePostInspectionRestat.go'), 'go\n');

  const failed = await loser.completed;
  expect(failed.code, failed.stderr).toBe(2);
  expect(failed.stdout).toBe('');
  expect(lastStderrLine(failed)).toContain('PI_PROJECT_SWITCH_STATE_CORRUPT');
  for (const artifact of preserved) {
    expect(readFileSync(artifact.path)).toEqual(artifact.bytes);
    const after = lstatSync(artifact.path, { bigint: true });
    expect([after.dev, after.ino]).toEqual([artifact.stat.dev, artifact.stat.ino]);
  }
}

async function expectCleanupLinkedTopologyReject(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
  expectedCodeFragment: string,
  mutate: (input: {
    stale: ReturnType<typeof writeStaleProcessLock>;
    seamDir: string;
  }) => Array<{ path: string; bytes: Buffer; stat: ReturnType<typeof lstatSync> }>,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const seamDir = join(root, `lock-cleanup-linked-reject-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      stage: 'cleanupProcessLockTempsAfterLinkedTopologyObserved',
      dir: seamDir,
    }),
  });

  await Promise.race([
    waitForStageBarrierReady(seamDir, 'cleanupProcessLockTempsAfterLinkedTopologyObserved', 1),
    loser.completed.then((output) => {
      throw new Error(
        `cleanup linked-topology loser exited before seam:\ncode=${output.code}\n${output.stderr}`,
      );
    }),
  ]);

  const preserved = mutate({ stale, seamDir });
  writeFileSync(join(seamDir, 'cleanupProcessLockTempsAfterLinkedTopologyObserved.go'), 'go\n');

  const failed = await loser.completed;
  expect(failed.code, failed.stderr).toBe(2);
  expect(failed.stdout).toBe('');
  expect(lastStderrLine(failed)).toContain(expectedCodeFragment);
  for (const artifact of preserved) {
    expect(readFileSync(artifact.path)).toEqual(artifact.bytes);
    const after = lstatSync(artifact.path, { bigint: true });
    expect([after.dev, after.ino]).toEqual([artifact.stat.dev, artifact.stat.ino]);
  }
}

async function expectClaimReadObservedReplacementReject(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
  expectedCodeFragment: string,
  mutate: (input: {
    stale: ReturnType<typeof writeStaleProcessLock>;
    seamDir: string;
  }) => Array<{ path: string; bytes: Buffer; stat: ReturnType<typeof lstatSync> }>,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const seamDir = join(root, `lock-claim-read-reject-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, EXPECTED_ID, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'claimStaleProcessLockAfterExactFinalObserved',
      ],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'claimStaleProcessLockAfterExactFinalObserved', 1);

  const preserved = mutate({ stale, seamDir });
  writeFileSync(join(seamDir, 'claimStaleProcessLockAfterExactFinalObserved.go'), 'go\n');

  const failed = await loser.completed;
  expect(failed.code, failed.stderr).toBe(2);
  expect(failed.stdout).toBe('');
  expect(lastStderrLine(failed)).toContain(expectedCodeFragment);
  for (const artifact of preserved) {
    expect(readFileSync(artifact.path)).toEqual(artifact.bytes);
    const after = lstatSync(artifact.path, { bigint: true });
    expect([after.dev, after.ino]).toEqual([artifact.stat.dev, artifact.stat.ino]);
  }
}

async function expectAcquireReadObservedReplacementReject(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
  expectedCodeFragment: string,
  mutate: (input: {
    stale: ReturnType<typeof writeStaleProcessLock>;
    seamDir: string;
  }) => Array<{ path: string; bytes: Buffer; stat: ReturnType<typeof lstatSync> }>,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const seamDir = join(root, `lock-acquire-read-reject-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: ['acquireProcessLockAfterLinkedExistingObserved'],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockAfterLinkedExistingObserved', 1);
  const preserved = mutate({ stale, seamDir });
  writeFileSync(join(seamDir, 'acquireProcessLockAfterLinkedExistingObserved.go'), 'go\n');

  const failed = await loser.completed;
  expect(failed.code, failed.stderr).toBe(2);
  expect(failed.stdout).toBe('');
  expect(lastStderrLine(failed)).toContain(expectedCodeFragment);
  for (const artifact of preserved) {
    expect(readFileSync(artifact.path)).toEqual(artifact.bytes);
    const after = lstatSync(artifact.path, { bigint: true });
    expect([after.dev, after.ino]).toEqual([artifact.stat.dev, artifact.stat.ino]);
  }
}

async function expectAcquireReadSameInodeSingletonFinalConverges(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const seamDir = join(root, `lock-acquire-read-same-inode-singleton-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockAfterLinkedExistingObserved',
        'observedStaleProcessLockBeforeCurrentFinalRead',
      ],
    }),
  });

  await Promise.race([
    waitForStageBarrierReady(seamDir, 'acquireProcessLockAfterLinkedExistingObserved', 1),
    loser.completed.then((output) => {
      throw new Error(
        `same-inode singleton loser exited before the linked-existing seam:\ncode=${output.code}\n${output.stderr}`,
      );
    }),
  ]);

  rmSync(stale.temp);
  writeFileSync(join(seamDir, 'acquireProcessLockAfterLinkedExistingObserved.go'), 'go\n');
  await Promise.race([
    waitForStageBarrierReady(seamDir, 'observedStaleProcessLockBeforeCurrentFinalRead', 1),
    loser.completed.then((output) => {
      throw new Error(
        `same-inode singleton loser exited before the final-read seam:\ncode=${output.code}\n${output.stderr}`,
      );
    }),
  ]);
  writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeCurrentFinalRead.go'), 'go\n');

  const completed = await loser.completed;
  expect(completed.code, completed.stderr).toBe(0);
  const result = parseChildResult(completed);
  expect(['archived', 'adopted']).toContain(result.status);
  expect(existsSync(stale.temp)).toBe(false);
}

async function expectAcquireReadSameInodeReject(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
  expectedCodeFragment: string,
  mutate: (input: {
    stale: ReturnType<typeof writeStaleProcessLock>;
    claim: ReturnType<typeof processLockPaths>;
    seamDir: string;
  }) => Array<{ path: string; bytes: Buffer; stat: ReturnType<typeof lstatSync> }>,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(root, `lock-acquire-read-same-inode-reject-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockAfterLinkedExistingObserved',
        'observedStaleProcessLockBeforeCurrentFinalRead',
      ],
    }),
  });

  await Promise.race([
    waitForStageBarrierReady(seamDir, 'acquireProcessLockAfterLinkedExistingObserved', 1),
    loser.completed.then((output) => {
      throw new Error(
        `same-inode reject loser exited before the linked-existing seam:\ncode=${output.code}\n${output.stderr}`,
      );
    }),
  ]);

  rmSync(stale.temp);
  writeFileSync(join(seamDir, 'acquireProcessLockAfterLinkedExistingObserved.go'), 'go\n');
  await Promise.race([
    waitForStageBarrierReady(seamDir, 'observedStaleProcessLockBeforeCurrentFinalRead', 1),
    loser.completed.then((output) => {
      throw new Error(
        `same-inode reject loser exited before the final-read seam:\ncode=${output.code}\n${output.stderr}`,
      );
    }),
  ]);

  const preserved = mutate({ stale, claim, seamDir });
  writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeCurrentFinalRead.go'), 'go\n');

  const failed = await loser.completed;
  expect(failed.code, failed.stderr).toBe(2);
  expect(failed.stdout).toBe('');
  expect(lastStderrLine(failed)).toContain(expectedCodeFragment);
  for (const artifact of preserved) {
    expect(readFileSync(artifact.path)).toEqual(artifact.bytes);
    const after = lstatSync(artifact.path, { bigint: true });
    expect([after.dev, after.ino]).toEqual([artifact.stat.dev, artifact.stat.ino]);
  }
}

async function expectAcquireTopologyObservedReplacementReject(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
  expectedCodeFragment: string,
  mutate: (input: {
    stale: ReturnType<typeof writeStaleProcessLock>;
    seamDir: string;
  }) => Array<{ path: string; bytes: Buffer; stat: ReturnType<typeof lstatSync> }>,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const seamDir = join(root, `lock-acquire-topology-reject-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: ['acquireProcessLockBeforeExistingFinalTopologyValidation'],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeExistingFinalTopologyValidation', 1);
  const preserved = mutate({ stale, seamDir });
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeExistingFinalTopologyValidation.go'), 'go\n');

  const failed = await loser.completed;
  expect(failed.code, failed.stderr).toBe(2);
  expect(failed.stdout).toBe('');
  expect(lastStderrLine(failed)).toContain(expectedCodeFragment);
  for (const artifact of preserved) {
    expect(readFileSync(artifact.path)).toEqual(artifact.bytes);
    const after = lstatSync(artifact.path, { bigint: true });
    expect([after.dev, after.ino]).toEqual([artifact.stat.dev, artifact.stat.ino]);
  }
}

async function expectClaimTopologyObservedReplacementReject(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
  expectedCodeFragment: string,
  mutate: (input: {
    stale: ReturnType<typeof writeStaleProcessLock>;
    seamDir: string;
  }) => Array<{ path: string; bytes: Buffer; stat: ReturnType<typeof lstatSync> }>,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const seamDir = join(root, `lock-claim-topology-reject-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, EXPECTED_ID, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'claimStaleProcessLockBeforeFinalTopologyValidation',
      ],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'claimStaleProcessLockBeforeFinalTopologyValidation', 1);

  const preserved = mutate({ stale, seamDir });
  writeFileSync(join(seamDir, 'claimStaleProcessLockBeforeFinalTopologyValidation.go'), 'go\n');

  const failed = await loser.completed;
  expect(failed.code, failed.stderr).toBe(2);
  expect(failed.stdout).toBe('');
  expect(lastStderrLine(failed)).toContain(expectedCodeFragment);
  for (const artifact of preserved) {
    expect(readFileSync(artifact.path)).toEqual(artifact.bytes);
    const after = lstatSync(artifact.path, { bigint: true });
    expect([after.dev, after.ino]).toEqual([artifact.stat.dev, artifact.stat.ino]);
  }
}

async function expectClaimReadLoopExhaustionRace(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const seamDir = join(root, `lock-claim-read-loop-exhaustion-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'claimStaleProcessLockAfterExactFinalObserved',
        'claimStaleProcessLockBeforeRetryObservation',
      ],
      signalStages: ['claimStaleProcessLockRetryObservation'],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'claimStaleProcessLockAfterExactFinalObserved', 1);
  rmSync(stale.final);
  writeFileSync(join(seamDir, 'claimStaleProcessLockAfterExactFinalObserved.go'), 'go\n');

  await Promise.race([
    waitForStageBarrierReady(seamDir, 'claimStaleProcessLockRetryObservation', 1),
    loser.completed.then((output) => {
      throw new Error(
        `claim-read loop exhaustion loser exited before the first retry signal:\ncode=${output.code}\n${output.stderr}`,
      );
    }),
  ]);
  writeFileSync(join(seamDir, 'claimStaleProcessLockBeforeRetryObservation.go'), 'go\n');

  const failed = await loser.completed;
  expect(failed.code, failed.stderr).toBe(2);
  expect(failed.stdout).toBe('');
  expect(lastStderrLine(failed)).toContain('PI_PROJECT_SWITCH_RACE');
}

async function expectObservedClaimLoopExhaustionRace(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(root, 'lock-observed-claim-loop-exhaustion');
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'observedStaleProcessLockBeforePostInspectionRestat',
        'observedStaleProcessLockBeforeRetryObservation',
      ],
      signalStages: [
        'observedStaleProcessLockExactClaim',
        'observedStaleProcessLockClaimVanished',
      ],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');

  let nextExactClaimPrimed = false;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (!nextExactClaimPrimed) {
      await Promise.race([
        waitForStageBarrierReady(seamDir, 'observedStaleProcessLockExactClaim', 1),
        loser.completed.then((output) => {
          throw new Error(
            `loop exhaustion loser exited before exact-claim signal ${attempt + 1}:\ncode=${output.code}\n${output.stderr}`,
          );
        }),
      ]);
    }
    nextExactClaimPrimed = false;
    clearStageReadyFiles(seamDir, 'observedStaleProcessLockExactClaim');
    if (existsSync(claim.tombstone)) {
      rmSync(claim.tombstone);
    }
    writeFileSync(join(seamDir, 'observedStaleProcessLockBeforePostInspectionRestat.go'), 'go\n');
    await Promise.race([
      waitForStageBarrierReady(seamDir, 'observedStaleProcessLockClaimVanished', 1),
      loser.completed.then((output) => {
        throw new Error(
          `loop exhaustion loser exited before vanished signal ${attempt + 1}:\ncode=${output.code}\n${output.stderr}`,
        );
      }),
    ]);
    clearStageReadyFiles(seamDir, 'observedStaleProcessLockClaimVanished');
    rmSync(join(seamDir, 'observedStaleProcessLockBeforePostInspectionRestat.go'));
    if (attempt < 3) {
      linkSync(stale.temp, claim.tombstone);
    }
    writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeRetryObservation.go'), 'go\n');
    if (attempt < 3) {
      await Promise.race([
        waitForStageBarrierReady(seamDir, 'observedStaleProcessLockExactClaim', 1),
        loser.completed.then((output) => {
          throw new Error(
            `loop exhaustion loser exited before next exact-claim signal ${attempt + 2}:\ncode=${output.code}\n${output.stderr}`,
          );
        }),
      ]);
      rmSync(join(seamDir, 'observedStaleProcessLockBeforeRetryObservation.go'));
      nextExactClaimPrimed = true;
    }
  }

  const failed = await loser.completed;
  expect(failed.code, failed.stderr).toBe(2);
  expect(failed.stdout).toBe('');
  expect(lastStderrLine(failed)).toContain('PI_PROJECT_SWITCH_RACE');
}

async function expectObservedClaimSingletonRetryConverges(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(root, `lock-observed-claim-singleton-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'inspectClaimedProcessLockFamilyBeforeTempRead',
        'observedStaleProcessLockBeforeRetryObservation',
      ],
      signalStages: ['observedStaleProcessLockSingletonClaim'],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'inspectClaimedProcessLockFamilyBeforeTempRead', 1);

  rmSync(stale.temp);
  writeFileSync(join(seamDir, 'inspectClaimedProcessLockFamilyBeforeTempRead.go'), 'go\n');

  await Promise.race([
    waitForStageBarrierReady(seamDir, 'observedStaleProcessLockSingletonClaim', 1),
    loser.completed.then((output) => {
      throw new Error(
        `singleton-claim loser exited before the retry signal:\ncode=${output.code}\n${output.stderr}`,
      );
    }),
  ]);

  rmSync(claim.tombstone);
  writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeRetryObservation.go'), 'go\n');

  const completed = await loser.completed;
  expect(completed.code, completed.stderr).toBe(0);
  const result = parseChildResult(completed);
  expect(['archived', 'adopted']).toContain(result.status);
  expect(existsSync(claim.tombstone)).toBe(false);
  expect(existsSync(stale.temp)).toBe(false);
}

async function expectObservedClaimInitialFamilyReadSingletonRetryConverges(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(
    root,
    `lock-observed-claim-family-read-singleton-${Math.random().toString(16).slice(2)}`,
  );
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'inspectClaimedProcessLockFamilyClaimReadBeforeOpen',
        'observedStaleProcessLockBeforeRetryObservation',
      ],
      signalStages: ['observedStaleProcessLockSingletonClaim'],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'inspectClaimedProcessLockFamilyClaimReadBeforeOpen', 1);

  rmSync(stale.temp);
  writeFileSync(join(seamDir, 'inspectClaimedProcessLockFamilyClaimReadBeforeOpen.go'), 'go\n');

  await Promise.race([
    waitForStageBarrierReady(seamDir, 'observedStaleProcessLockSingletonClaim', 1),
    loser.completed.then((output) => {
      throw new Error(
        `initial family-read singleton loser exited before retry signal:\ncode=${output.code}\n${output.stderr}`,
      );
    }),
  ]);

  rmSync(claim.tombstone);
  writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeRetryObservation.go'), 'go\n');

  const completed = await loser.completed;
  expect(completed.code, completed.stderr).toBe(0);
  const result = parseChildResult(completed);
  expect(['archived', 'adopted']).toContain(result.status);
  expect(existsSync(claim.tombstone)).toBe(false);
  expect(existsSync(stale.temp)).toBe(false);
}

async function expectObservedClaimSingletonReject(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
  expectedCodeFragment: string,
  mutate: (input: {
    stale: ReturnType<typeof writeStaleProcessLock>;
    claim: ReturnType<typeof processLockPaths>;
    seamDir: string;
  }) => Array<{ path: string; bytes: Buffer; stat: ReturnType<typeof lstatSync> }>,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(root, `lock-observed-claim-singleton-reject-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'inspectClaimedProcessLockFamilyBeforeTempRead',
      ],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'inspectClaimedProcessLockFamilyBeforeTempRead', 1);

  const preserved = mutate({ stale, claim, seamDir });
  writeFileSync(join(seamDir, 'inspectClaimedProcessLockFamilyBeforeTempRead.go'), 'go\n');

  const failed = await loser.completed;
  expect(failed.code, failed.stderr).toBe(2);
  expect(failed.stdout).toBe('');
  expect(lastStderrLine(failed)).toContain(expectedCodeFragment);
  for (const artifact of preserved) {
    expect(readFileSync(artifact.path)).toEqual(artifact.bytes);
    const after = lstatSync(artifact.path, { bigint: true });
    expect([after.dev, after.ino]).toEqual([artifact.stat.dev, artifact.stat.ino]);
  }
}

async function expectObservedClaimExactRereadRaceGapConverges(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(root, `lock-observed-claim-reread-race-gap-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'observedStaleProcessLockBeforeExactClaimReread',
        'observedStaleProcessLockExactClaimRereadBeforeOpen',
        'observedStaleProcessLockAfterExactClaimRereadRace',
        'observedStaleProcessLockBeforeRetryObservation',
      ],
      signalStages: ['observedStaleProcessLockClaimVanished'],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');

  await waitForStageBarrierReady(seamDir, 'observedStaleProcessLockBeforeExactClaimReread', 1);
  writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeExactClaimReread.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'observedStaleProcessLockExactClaimRereadBeforeOpen', 1);

  rmSync(claim.tombstone);
  writeFileSync(claim.tombstone, stale.bytes);
  writeFileSync(join(seamDir, 'observedStaleProcessLockExactClaimRereadBeforeOpen.go'), 'go\n');

  await waitForStageBarrierReady(seamDir, 'observedStaleProcessLockAfterExactClaimRereadRace', 1);
  rmSync(claim.tombstone);
  rmSync(stale.temp);
  writeFileSync(join(seamDir, 'observedStaleProcessLockAfterExactClaimRereadRace.go'), 'go\n');

  await Promise.race([
    waitForStageBarrierReady(seamDir, 'observedStaleProcessLockClaimVanished', 1),
    loser.completed.then((output) => {
      throw new Error(
        `exact-claim reread race loser exited before vanished signal:\ncode=${output.code}\n${output.stderr}`,
      );
    }),
  ]);
  await waitForStageBarrierReady(seamDir, 'observedStaleProcessLockBeforeRetryObservation', 1);
  writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeRetryObservation.go'), 'go\n');

  const completed = await loser.completed;
  expect(completed.code, completed.stderr).toBe(0);
  const result = parseChildResult(completed);
  expect(['archived', 'adopted']).toContain(result.status);
  expect(existsSync(claim.tombstone)).toBe(false);
  expect(existsSync(stale.temp)).toBe(false);
}

async function expectObservedClaimExactRereadSingletonRetryConverges(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(
    root,
    `lock-observed-claim-reread-singleton-${Math.random().toString(16).slice(2)}`,
  );
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'observedStaleProcessLockBeforeExactClaimReread',
        'observedStaleProcessLockBeforeRetryObservation',
      ],
      signalStages: ['observedStaleProcessLockSingletonClaim'],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'observedStaleProcessLockBeforeExactClaimReread', 1);

  rmSync(stale.temp);
  writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeExactClaimReread.go'), 'go\n');

  await Promise.race([
    waitForStageBarrierReady(seamDir, 'observedStaleProcessLockSingletonClaim', 1),
    loser.completed.then((output) => {
      throw new Error(
        `exact-claim reread singleton loser exited before retry signal:\ncode=${output.code}\n${output.stderr}`,
      );
    }),
  ]);

  rmSync(claim.tombstone);
  writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeRetryObservation.go'), 'go\n');

  const completed = await loser.completed;
  expect(completed.code, completed.stderr).toBe(0);
  const result = parseChildResult(completed);
  expect(['archived', 'adopted']).toContain(result.status);
  expect(existsSync(claim.tombstone)).toBe(false);
  expect(existsSync(stale.temp)).toBe(false);
}

async function expectObservedClaimExactRereadRaceRetryReject(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
  expectedCodeFragment: string,
  mutateAfterRace: (input: {
    stale: ReturnType<typeof writeStaleProcessLock>;
    claim: ReturnType<typeof processLockPaths>;
    seamDir: string;
  }) => Array<{ path: string; bytes: Buffer; stat: ReturnType<typeof lstatSync> }>,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(root, `lock-observed-claim-reread-race-retry-reject-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'observedStaleProcessLockBeforeExactClaimReread',
        'observedStaleProcessLockExactClaimRereadBeforeOpen',
        'observedStaleProcessLockAfterExactClaimRereadRace',
        'observedStaleProcessLockBeforeRetryObservation',
      ],
      signalStages: ['observedStaleProcessLockClaimVanished'],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');

  await waitForStageBarrierReady(seamDir, 'observedStaleProcessLockBeforeExactClaimReread', 1);
  writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeExactClaimReread.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'observedStaleProcessLockExactClaimRereadBeforeOpen', 1);

  rmSync(claim.tombstone);
  writeFileSync(claim.tombstone, stale.bytes);
  writeFileSync(join(seamDir, 'observedStaleProcessLockExactClaimRereadBeforeOpen.go'), 'go\n');

  await waitForStageBarrierReady(seamDir, 'observedStaleProcessLockAfterExactClaimRereadRace', 1);
  rmSync(claim.tombstone);
  const preserved = mutateAfterRace({ stale, claim, seamDir });
  writeFileSync(join(seamDir, 'observedStaleProcessLockAfterExactClaimRereadRace.go'), 'go\n');

  await Promise.race([
    waitForStageBarrierReady(seamDir, 'observedStaleProcessLockClaimVanished', 1),
    loser.completed.then((output) => {
      throw new Error(
        `exact-claim reread retry loser exited before vanished signal:\ncode=${output.code}\n${output.stderr}`,
      );
    }),
  ]);
  await waitForStageBarrierReady(seamDir, 'observedStaleProcessLockBeforeRetryObservation', 1);
  writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeRetryObservation.go'), 'go\n');

  const failed = await loser.completed;
  expect(failed.code, failed.stderr).toBe(2);
  expect(failed.stdout).toBe('');
  expect(lastStderrLine(failed)).toContain(expectedCodeFragment);
  for (const artifact of preserved) {
    expect(readFileSync(artifact.path)).toEqual(artifact.bytes);
    const after = lstatSync(artifact.path, { bigint: true });
    expect([after.dev, after.ino]).toEqual([artifact.stat.dev, artifact.stat.ino]);
  }
}

async function expectObservedClaimPostRereadRestatGapConverges(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(root, `lock-observed-claim-post-reread-gap-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'observedStaleProcessLockBeforeClaimAfterRestat',
        'observedStaleProcessLockBeforeRetryObservation',
      ],
      signalStages: ['observedStaleProcessLockClaimVanished'],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'observedStaleProcessLockBeforeClaimAfterRestat', 1);

  rmSync(claim.tombstone);
  rmSync(stale.temp);
  writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeClaimAfterRestat.go'), 'go\n');

  await Promise.race([
    waitForStageBarrierReady(seamDir, 'observedStaleProcessLockClaimVanished', 1),
    loser.completed.then((output) => {
      throw new Error(
        `post-reread restat gap loser exited before vanished signal:\ncode=${output.code}\n${output.stderr}`,
      );
    }),
  ]);
  await waitForStageBarrierReady(seamDir, 'observedStaleProcessLockBeforeRetryObservation', 1);
  writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeRetryObservation.go'), 'go\n');

  const completed = await loser.completed;
  expect(completed.code, completed.stderr).toBe(0);
  const result = parseChildResult(completed);
  expect(['archived', 'adopted']).toContain(result.status);
  expect(existsSync(claim.tombstone)).toBe(false);
  expect(existsSync(stale.temp)).toBe(false);
}

async function expectObservedClaimPostRereadRestatWinnerLiveReplacementConverges(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const loserSeamDir = join(
    root,
    `lock-observed-claim-post-reread-live-replacement-loser-${Math.random().toString(16).slice(2)}`,
  );
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: loserSeamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'observedStaleProcessLockBeforeClaimAfterRestat',
        'observedStaleProcessLockBeforeRetryObservation',
        'acquireProcessLockObservedLiveReplacement',
      ],
      signalStages: ['observedStaleProcessLockClaimVanished'],
    }),
  });

  await waitForStageBarrierReady(loserSeamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  const movedClaimBeforeWinner = lstatSync(claim.tombstone, { bigint: true });
  writeFileSync(join(loserSeamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  await waitForStageBarrierReady(loserSeamDir, 'observedStaleProcessLockBeforeClaimAfterRestat', 1);

  rmSync(claim.tombstone);
  rmSync(stale.temp);
  writeFileSync(join(loserSeamDir, 'observedStaleProcessLockBeforeClaimAfterRestat.go'), 'go\n');

  await Promise.race([
    waitForStageBarrierReady(loserSeamDir, 'observedStaleProcessLockClaimVanished', 1),
    loser.completed.then((output) => {
      throw new Error(
        `post-reread live-replacement loser exited before vanished signal:\ncode=${output.code}\n${output.stderr}`,
      );
    }),
  ]);
  await waitForStageBarrierReady(loserSeamDir, 'observedStaleProcessLockBeforeRetryObservation', 1);

  const winnerSeamDir = join(
    root,
    `lock-observed-claim-post-reread-live-replacement-winner-${Math.random().toString(16).slice(2)}`,
  );
  const winner = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      stage: 'releaseProcessLockBeforeFinalUnlink',
      dir: winnerSeamDir,
    }),
  });
  await waitForStageBarrierReady(winnerSeamDir, 'releaseProcessLockBeforeFinalUnlink', 1);

  expect(existsSync(claim.tombstone)).toBe(false);
  expect(existsSync(stale.temp)).toBe(false);
  const liveFinalBytes = readFileSync(stale.final);
  const liveFinalStat = lstatSync(stale.final, { bigint: true });
  expect(liveFinalBytes).not.toEqual(stale.bytes);
  expect([liveFinalStat.dev, liveFinalStat.ino]).not.toEqual([
    movedClaimBeforeWinner.dev,
    movedClaimBeforeWinner.ino,
  ]);

  writeFileSync(join(loserSeamDir, 'observedStaleProcessLockBeforeRetryObservation.go'), 'go\n');
  await waitForStageBarrierReady(loserSeamDir, 'acquireProcessLockObservedLiveReplacement', 1);
  writeFileSync(join(loserSeamDir, 'acquireProcessLockObservedLiveReplacement.go'), 'go\n');
  writeFileSync(join(winnerSeamDir, 'releaseProcessLockBeforeFinalUnlink.go'), 'go\n');

  const [winnerDone, loserDone] = await Promise.all([winner.completed, loser.completed]);
  expect(winnerDone.code, winnerDone.stderr).toBe(0);
  expect(loserDone.code, loserDone.stderr).toBe(0);
  const statuses = [parseChildResult(winnerDone).status, parseChildResult(loserDone).status].sort();
  expect(statuses).toEqual(['adopted', 'archived']);
}

async function expectObservedClaimPostRereadRestatReject(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
  expectedCodeFragment: string,
  mutate: (input: {
    stale: ReturnType<typeof writeStaleProcessLock>;
    claim: ReturnType<typeof processLockPaths>;
    seamDir: string;
  }) => Array<{ path: string; bytes: Buffer; stat: ReturnType<typeof lstatSync> }>,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(root, `lock-observed-claim-post-reread-reject-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'observedStaleProcessLockBeforeClaimAfterRestat',
      ],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'observedStaleProcessLockBeforeClaimAfterRestat', 1);

  const preserved = mutate({ stale, claim, seamDir });
  writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeClaimAfterRestat.go'), 'go\n');

  const failed = await loser.completed;
  expect(failed.code, failed.stderr).toBe(2);
  expect(failed.stdout).toBe('');
  expect(lastStderrLine(failed)).toContain(expectedCodeFragment);
  for (const artifact of preserved) {
    expect(readFileSync(artifact.path)).toEqual(artifact.bytes);
    const after = lstatSync(artifact.path, { bigint: true });
    expect([after.dev, after.ino]).toEqual([artifact.stat.dev, artifact.stat.ino]);
  }
}

async function expectValidateMovedRecoveryClaimVanishedConverges(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(root, `lock-validate-moved-vanish-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'validateMovedStaleProcessLockBeforeCurrentClaimRead',
        'observedStaleProcessLockBeforeRetryObservation',
      ],
      signalStages: ['observedStaleProcessLockClaimVanished'],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'validateMovedStaleProcessLockBeforeCurrentClaimRead', 1);

  rmSync(claim.tombstone);
  rmSync(stale.temp);
  writeFileSync(join(seamDir, 'validateMovedStaleProcessLockBeforeCurrentClaimRead.go'), 'go\n');

  await Promise.race([
    waitForStageBarrierReady(seamDir, 'observedStaleProcessLockClaimVanished', 1),
    loser.completed.then((output) => {
      throw new Error(
        `validate-moved vanish loser exited before vanished signal:\ncode=${output.code}\n${output.stderr}`,
      );
    }),
  ]);
  await waitForStageBarrierReady(seamDir, 'observedStaleProcessLockBeforeRetryObservation', 1);
  writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeRetryObservation.go'), 'go\n');

  const completed = await loser.completed;
  expect(completed.code, completed.stderr).toBe(0);
  const result = parseChildResult(completed);
  expect(['archived', 'adopted']).toContain(result.status);
  expect(existsSync(claim.tombstone)).toBe(false);
  expect(existsSync(stale.temp)).toBe(false);
}

async function expectValidateMovedRecoverySingletonRetryConverges(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(root, `lock-validate-moved-singleton-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'validateMovedStaleProcessLockBeforeCurrentClaimRead',
        'observedStaleProcessLockBeforeRetryObservation',
      ],
      signalStages: ['observedStaleProcessLockSingletonClaim'],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'validateMovedStaleProcessLockBeforeCurrentClaimRead', 1);

  rmSync(stale.temp);
  writeFileSync(join(seamDir, 'validateMovedStaleProcessLockBeforeCurrentClaimRead.go'), 'go\n');

  await Promise.race([
    waitForStageBarrierReady(seamDir, 'observedStaleProcessLockSingletonClaim', 1),
    loser.completed.then((output) => {
      throw new Error(
        `validate-moved singleton loser exited before retry signal:\ncode=${output.code}\n${output.stderr}`,
      );
    }),
  ]);

  rmSync(claim.tombstone);
  writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeRetryObservation.go'), 'go\n');

  const completed = await loser.completed;
  expect(completed.code, completed.stderr).toBe(0);
  const result = parseChildResult(completed);
  expect(['archived', 'adopted']).toContain(result.status);
  expect(existsSync(claim.tombstone)).toBe(false);
  expect(existsSync(stale.temp)).toBe(false);
}

async function expectValidateMovedRecoveryReject(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
  expectedCodeFragment: string,
  mutate: (input: {
    stale: ReturnType<typeof writeStaleProcessLock>;
    claim: ReturnType<typeof processLockPaths>;
    seamDir: string;
  }) => Array<{ path: string; bytes: Buffer; stat: ReturnType<typeof lstatSync> }>,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(root, `lock-validate-moved-reject-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'validateMovedStaleProcessLockBeforeCurrentClaimRead',
      ],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'validateMovedStaleProcessLockBeforeCurrentClaimRead', 1);

  const preserved = mutate({ stale, claim, seamDir });
  writeFileSync(join(seamDir, 'validateMovedStaleProcessLockBeforeCurrentClaimRead.go'), 'go\n');

  const failed = await loser.completed;
  expect(failed.code, failed.stderr).toBe(2);
  expect(failed.stdout).toBe('');
  expect(lastStderrLine(failed)).toContain(expectedCodeFragment);
  for (const artifact of preserved) {
    expect(readFileSync(artifact.path)).toEqual(artifact.bytes);
    const after = lstatSync(artifact.path, { bigint: true });
    expect([after.dev, after.ino]).toEqual([artifact.stat.dev, artifact.stat.ino]);
  }
}

async function expectValidateMovedInventoryClaimDisappearanceConverges(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(root, `lock-validate-moved-inventory-vanish-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'observedStaleProcessLockBeforeMovedClaimValidation',
        'validateMovedStaleProcessLockBeforeInventoryCompare',
        'observedStaleProcessLockBeforeRetryObservation',
      ],
      signalStages: ['observedStaleProcessLockClaimVanished'],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'observedStaleProcessLockBeforeMovedClaimValidation', 1);

  rmSync(stale.temp);
  writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeMovedClaimValidation.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'validateMovedStaleProcessLockBeforeInventoryCompare', 1);

  rmSync(claim.tombstone);
  writeFileSync(join(seamDir, 'validateMovedStaleProcessLockBeforeInventoryCompare.go'), 'go\n');

  await Promise.race([
    waitForStageBarrierReady(seamDir, 'observedStaleProcessLockClaimVanished', 1),
    loser.completed.then((output) => {
      throw new Error(
        `validate-moved inventory vanish loser exited before vanished signal:\ncode=${output.code}\n${output.stderr}`,
      );
    }),
  ]);
  await waitForStageBarrierReady(seamDir, 'observedStaleProcessLockBeforeRetryObservation', 1);
  writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeRetryObservation.go'), 'go\n');

  const completed = await loser.completed;
  expect(completed.code, completed.stderr).toBe(0);
  const result = parseChildResult(completed);
  expect(['archived', 'adopted']).toContain(result.status);
  expect(existsSync(claim.tombstone)).toBe(false);
}

async function expectValidateMovedInventoryOldTempDisappearanceConverges(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
  mutate?: (input: {
    stale: ReturnType<typeof writeStaleProcessLock>;
    claim: ReturnType<typeof processLockPaths>;
    seamDir: string;
  }) => void,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(root, `lock-validate-moved-inventory-old-temp-vanish-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'validateMovedStaleProcessLockBeforeInventoryCompare',
        'observedStaleProcessLockBeforeRetryObservation',
      ],
      signalStages: ['observedStaleProcessLockSingletonClaim'],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'validateMovedStaleProcessLockBeforeInventoryCompare', 1);

  rmSync(stale.temp);
  mutate?.({ stale, claim, seamDir });
  writeFileSync(join(seamDir, 'validateMovedStaleProcessLockBeforeInventoryCompare.go'), 'go\n');

  await Promise.race([
    waitForStageBarrierReady(seamDir, 'observedStaleProcessLockSingletonClaim', 1),
    loser.completed.then((output) => {
      throw new Error(
        `validate-moved old-temp vanish loser exited before singleton signal:\ncode=${output.code}\n${output.stderr}`,
      );
    }),
  ]);

  rmSync(claim.tombstone);
  writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeRetryObservation.go'), 'go\n');

  const completed = await loser.completed;
  expect(completed.code, completed.stderr).toBe(0);
  const result = parseChildResult(completed);
  expect(['archived', 'adopted']).toContain(result.status);
  expect(existsSync(claim.tombstone)).toBe(false);
  expect(existsSync(stale.temp)).toBe(false);
}

async function expectValidateMovedInventoryOldTempUnchangedConverges(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
  mutate?: (input: {
    stale: ReturnType<typeof writeStaleProcessLock>;
    claim: ReturnType<typeof processLockPaths>;
    seamDir: string;
  }) => void,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(root, `lock-validate-moved-inventory-old-temp-unchanged-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'validateMovedStaleProcessLockBeforeInventoryCompare',
      ],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'validateMovedStaleProcessLockBeforeInventoryCompare', 1);

  mutate?.({ stale, claim, seamDir });
  writeFileSync(join(seamDir, 'validateMovedStaleProcessLockBeforeInventoryCompare.go'), 'go\n');

  const completed = await loser.completed;
  expect(completed.code, completed.stderr).toBe(0);
  const result = parseChildResult(completed);
  expect(['archived', 'adopted']).toContain(result.status);
}

async function expectValidateMovedPostInventoryClaimDisappearanceConverges(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(root, `lock-validate-moved-post-inventory-claim-vanish-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'validateMovedStaleProcessLockBeforePostInventoryClaimRead',
        'observedStaleProcessLockBeforeRetryObservation',
      ],
      signalStages: ['observedStaleProcessLockClaimVanished'],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'validateMovedStaleProcessLockBeforePostInventoryClaimRead', 1);

  rmSync(claim.tombstone);
  writeFileSync(join(seamDir, 'validateMovedStaleProcessLockBeforePostInventoryClaimRead.go'), 'go\n');

  await Promise.race([
    waitForStageBarrierReady(seamDir, 'observedStaleProcessLockClaimVanished', 1),
    loser.completed.then((output) => {
      throw new Error(
        `validate-moved post-inventory claim vanish loser exited before vanished signal:\ncode=${output.code}\n${output.stderr}`,
      );
    }),
  ]);
  await waitForStageBarrierReady(seamDir, 'observedStaleProcessLockBeforeRetryObservation', 1);

  rmSync(stale.temp);
  writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeRetryObservation.go'), 'go\n');

  const completed = await loser.completed;
  expect(completed.code, completed.stderr).toBe(0);
  const result = parseChildResult(completed);
  expect(['archived', 'adopted']).toContain(result.status);
  expect(existsSync(claim.tombstone)).toBe(false);
  expect(existsSync(stale.temp)).toBe(false);
}

async function expectValidateMovedPostInventoryClaimReject(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
  expectedErrorCode: string,
  mutate: (input: {
    stale: ReturnType<typeof writeStaleProcessLock>;
    claim: ReturnType<typeof processLockPaths>;
    seamDir: string;
  }) => Array<{ path: string; bytes: Buffer; stat: ReturnType<typeof lstatSync> }>,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(root, `lock-validate-moved-post-inventory-claim-reject-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'validateMovedStaleProcessLockBeforePostInventoryClaimRead',
        'observedStaleProcessLockBeforeRetryObservation',
      ],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'validateMovedStaleProcessLockBeforePostInventoryClaimRead', 1);

  const preserved = mutate({ stale, claim, seamDir });
  writeFileSync(join(seamDir, 'validateMovedStaleProcessLockBeforePostInventoryClaimRead.go'), 'go\n');
  writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeRetryObservation.go'), 'go\n');

  const failed = await loser.completed;
  expect(failed.code, failed.stderr).toBe(2);
  expect(failed.stdout).toBe('');
  expect(lastStderrLine(failed)).toContain(`ERROR:${expectedErrorCode}:`);
  for (const artifact of preserved) {
    expect(readFileSync(artifact.path)).toEqual(artifact.bytes);
    const after = lstatSync(artifact.path, { bigint: true });
    expect([after.dev, after.ino]).toEqual([artifact.stat.dev, artifact.stat.ino]);
  }
}

async function expectValidateMovedInventoryOldTempReject(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
  expectedErrorCode: string,
  mutate: (input: {
    stale: ReturnType<typeof writeStaleProcessLock>;
    claim: ReturnType<typeof processLockPaths>;
    seamDir: string;
  }) => Array<{ path: string; bytes: Buffer; stat: ReturnType<typeof lstatSync> }>,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(root, `lock-validate-moved-inventory-old-temp-reject-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'validateMovedStaleProcessLockBeforeInventoryCompare',
      ],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'validateMovedStaleProcessLockBeforeInventoryCompare', 1);

  const preserved = mutate({ stale, claim, seamDir });
  writeFileSync(join(seamDir, 'validateMovedStaleProcessLockBeforeInventoryCompare.go'), 'go\n');

  const failed = await loser.completed;
  expect(failed.code, failed.stderr).toBe(2);
  expect(failed.stdout).toBe('');
  expect(lastStderrLine(failed)).toContain(`ERROR:${expectedErrorCode}:`);
  for (const artifact of preserved) {
    expect(readFileSync(artifact.path)).toEqual(artifact.bytes);
    const after = lstatSync(artifact.path, { bigint: true });
    expect([after.dev, after.ino]).toEqual([artifact.stat.dev, artifact.stat.ino]);
  }
}

async function expectValidateMovedInventoryReject(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
  expectedCodeFragment: string,
  mutate: (input: {
    stale: ReturnType<typeof writeStaleProcessLock>;
    claim: ReturnType<typeof processLockPaths>;
    seamDir: string;
  }) => Array<{ path: string; bytes: Buffer; stat: ReturnType<typeof lstatSync> }>,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(root, `lock-validate-moved-inventory-reject-${Math.random().toString(16).slice(2)}`);
  const loser = spawnChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      dir: seamDir,
      waitStages: [
        'acquireProcessLockBeforeStaleClaimRename',
        'observedStaleProcessLockBeforeMovedClaimValidation',
        'validateMovedStaleProcessLockBeforeInventoryCompare',
      ],
    }),
  });

  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  renameSync(stale.final, claim.tombstone);
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'observedStaleProcessLockBeforeMovedClaimValidation', 1);

  rmSync(stale.temp);
  writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeMovedClaimValidation.go'), 'go\n');
  await waitForStageBarrierReady(seamDir, 'validateMovedStaleProcessLockBeforeInventoryCompare', 1);

  const preserved = mutate({ stale, claim, seamDir });
  writeFileSync(join(seamDir, 'validateMovedStaleProcessLockBeforeInventoryCompare.go'), 'go\n');

  const failed = await loser.completed;
  expect(failed.code, failed.stderr).toBe(2);
  expect(failed.stdout).toBe('');
  expect(lastStderrLine(failed)).toContain(expectedCodeFragment);
  for (const artifact of preserved) {
    expect(readFileSync(artifact.path)).toEqual(artifact.bytes);
    const after = lstatSync(artifact.path, { bigint: true });
    expect([after.dev, after.ino]).toEqual([artifact.stat.dev, artifact.stat.ino]);
  }
}

async function expectForeignClaimWithoutFinalReject(
  root: string,
  conversationId: string,
  expectedRuntimeSessionId: string | null,
) {
  const stale = writeStaleProcessLock(root, conversationId, { withTempLink: false });
  const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
  const seamDir = join(root, 'lock-foreign-claim-without-final');
  const operation = runChild(root, conversationId, expectedRuntimeSessionId, null, {
    ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
      stage: 'acquireProcessLockBeforeStaleClaimRename',
      dir: seamDir,
    }),
  });
  await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
  rmSync(stale.final);
  const foreignClaimBytes = Buffer.from('not-json\n');
  writeFileSync(claim.tombstone, foreignClaimBytes);
  const foreignClaimBefore = lstatSync(claim.tombstone, { bigint: true });
  writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
  const failed = await operation;
  expect(failed.code, failed.stderr).toBe(2);
  expect(failed.stdout).toBe('');
  expect(lastStderrLine(failed)).toContain('PI_PROJECT_SWITCH_STATE_CORRUPT');
  expect(existsSync(stale.final)).toBe(false);
  expect(readFileSync(claim.tombstone)).toEqual(foreignClaimBytes);
  const foreignClaimAfter = lstatSync(claim.tombstone, { bigint: true });
  expect([foreignClaimAfter.dev, foreignClaimAfter.ino]).toEqual([foreignClaimBefore.dev, foreignClaimBefore.ino]);
}

function readProjectSwitchState(root: string, conversationId: string) {
  const stateRoot = join(root, 'pi-project-switch', conversationId);
  const names = existsSync(stateRoot) ? readdirSync(stateRoot).sort() : [];
  const activePath = join(stateRoot, 'active.claim.json');
  const preparedName = names.find((name) => name.endsWith('.prepared.json')) ?? null;
  const retiredName = names.find((name) => name.endsWith('.retired-claim.json')) ?? null;
  return {
    stateRoot,
    names,
    activeExists: existsSync(activePath),
    activeStat: existsSync(activePath) ? lstatSync(activePath, { bigint: true }) : null,
    preparedExists: preparedName !== null,
    retiredExists: retiredName !== null,
  };
}

function sha256(bytes: Buffer | string) {
  return createHash('sha256').update(bytes).digest('hex');
}

function sessionBytes(id: string, cwd = '/tmp/orion-project', parentSession: string | null = null) {
  return Buffer.from(
    `${JSON.stringify({
      type: 'session',
      version: 3,
      id,
      timestamp: '2026-07-22T00:00:00.000Z',
      cwd,
      ...(parentSession ? { parentSession } : {}),
    })}\n${JSON.stringify({
      type: 'message',
      id: 'a1b2c3d4',
      parentId: null,
      timestamp: '2026-07-22T00:00:01.000Z',
      message: { role: 'user', content: 'hello', timestamp: 1 },
    })}\n`,
  );
}

function sizedSessionBytes(id: string, byteLength: number) {
  const header = Buffer.from(`${JSON.stringify({
    type: 'session', version: 3, id, timestamp: '2026-07-22T00:00:00.000Z', cwd: '/tmp/orion-project',
  })}\n`);
  const prefix = Buffer.from('{"type":"message","content":"');
  const suffix = Buffer.from('"}\n');
  const remaining = byteLength - header.length;
  const firstLength = Math.floor(remaining / 2);
  const secondLength = remaining - firstLength;
  const line = (length: number) => Buffer.concat([
    prefix,
    Buffer.alloc(length - prefix.length - suffix.length, 0x78),
    suffix,
  ]);
  return Buffer.concat([header, line(firstLength), line(secondLength)]);
}

function writeSession(
  root: string,
  conversationId: string,
  id = EXPECTED_ID,
  name = `2026-07-22T00-00-00-000Z_${id}.jsonl`,
  mtimeMs = 1_750_000_000_000,
  parentSession: string | null = null,
) {
  const dir = join(root, 'pi-sessions', conversationId);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, sessionBytes(id, '/tmp/orion-project', parentSession), { mode: 0o600 });
  const seconds = mtimeMs / 1000;
  utimesSync(path, seconds, seconds);
  return { dir, path, bytes: readFileSync(path) };
}

async function writeCanonicalContext(
  root: string,
  conversationId: string,
  runtimeSessionId = EXPECTED_ID,
) {
  const contextDir = join(root, 'context');
  mkdirSync(contextDir, { recursive: true });
  configureContext({ contextDir, debounceMs: 60_000 });
  recordPiCompletedTurn({
    conversationId,
    requestId: 'request_1',
    runtimeSessionId,
    userContent: 'hello',
    assistantContent: 'hi',
  });
  await flushAll();
}

async function resetCanonicalRuntimeContext(
  root: string,
  conversationId: string,
  runtimeSessionId: string,
) {
  clearContext(conversationId);
  await writeCanonicalContext(root, conversationId, runtimeSessionId);
}

function projectSwitchOperationKey(conversationId: string, expectedRuntimeSessionId: string) {
  return sha256(JSON.stringify({
    schema: 'orion.pi-project-switch.operation-key',
    version: 1,
    conversationId,
    expectedRuntimeSessionId,
  }));
}

function projectSwitchProofHash(proof: Record<string, unknown>) {
  const { receiptSha256: _ignored, ...rest } = proof;
  return sha256(JSON.stringify(rest));
}

function buildProjectSwitchCanonicalTransition(
  conversationId: string,
  expectedRuntimeSessionId: string,
  adoptedRuntimeSessionId: string,
  snapshot: { turnCount: number; turnsSha256: string; seedPayloadSha256: string },
) {
  return {
    schema: 'orion.pi-project-switch.canonical-transition-input',
    version: 1,
    operationKey: projectSwitchOperationKey(conversationId, expectedRuntimeSessionId),
    expectedRuntimeSessionId,
    adoptedRuntimeSessionId,
    turnCount: snapshot.turnCount,
    turnsSha256: snapshot.turnsSha256,
    seedPayloadSha256: snapshot.seedPayloadSha256,
  };
}

async function writeCanonicalTransitionTurn(
  root: string,
  conversationId: string,
  runtimeSessionId: string,
  projectSwitchCanonicalTransition: Record<string, unknown>,
  requestId = 'request_2',
  userContent = 'post switch user',
  assistantContent = 'post switch assistant',
) {
  const contextDir = join(root, 'context');
  mkdirSync(contextDir, { recursive: true });
  configureContext({ contextDir, debounceMs: 60_000 });
  recordPiCompletedTurn({
    conversationId,
    requestId,
    runtimeSessionId,
    userContent,
    assistantContent,
    projectSwitchCanonicalTransition,
  });
  await flushAll();
}

function mutateStoredTransitionProof(
  root: string,
  conversationId: string,
  mutate: (proof: Record<string, unknown>, stored: any) => void,
  { rehash = true } = {},
) {
  const contextPath = join(root, 'context', `${conversationId}.json`);
  const stored = JSON.parse(readFileSync(contextPath, 'utf8'));
  const proof = stored?.piMirror?.latestProjectSwitchTransition;
  if (!proof) {
    throw new Error('expected stored project-switch transition proof');
  }
  mutate(proof, stored);
  if (rehash && stored?.piMirror?.latestProjectSwitchTransition) {
    stored.piMirror.latestProjectSwitchTransition.receiptSha256 = projectSwitchProofHash(
      stored.piMirror.latestProjectSwitchTransition,
    );
  }
  writeFileSync(contextPath, JSON.stringify(stored));
}

describe('pi-project-switch-state', () => {
  let root: string;
  const conversationId = 'conv_project_switch_test';
  const originalPlatform = process.platform;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'orion-pi-project-switch-'));
    process.env.ORION_APP_DATA_DIR = root;
    process.env.ORION_PROCESS_GENERATION = '7';
    resetContext();
    await writeCanonicalContext(root, conversationId);
  });

  afterEach(() => {
    resetContext();
    Object.defineProperty(process, 'platform', { value: originalPlatform });
    delete process.env.ORION_PROCESS_GENERATION;
    rmSync(root, { recursive: true, force: true });
  });

  it('returns noPersistence for null plus an absent source without durable state', async () => {
    await expect(
      archivePiProjectSwitchPersistence({
        conversationId,
        expectedRuntimeSessionId: null,
      }),
    ).resolves.toEqual({
      status: 'noPersistence',
      conversationId,
      expectedRuntimeSessionId: null,
    });
    expect(existsSync(join(root, 'pi-project-switch', conversationId))).toBe(false);
    expect(existsSync(join(root, 'pi-session-archives', conversationId))).toBe(false);
  });

  it.each(['directory', 'file', 'symlink'])('rejects null with a present source %s', async (kind) => {
    const parent = join(root, 'pi-sessions');
    mkdirSync(parent, { recursive: true });
    const source = join(parent, conversationId);
    if (kind === 'directory') mkdirSync(source);
    if (kind === 'file') writeFileSync(source, 'foreign');
    if (kind === 'symlink') {
      const target = join(root, 'foreign-source');
      mkdirSync(target);
      symlinkSync(target, source);
    }
    await expect(
      archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: null }),
    ).rejects.toBeInstanceOf(PiProjectSwitchStateError);
    expect(lstatSync(source)).toBeDefined();
  });

  it.each(['partial', 'foreign', 'oversizeManifest', 'tooManyTemps', 'tooManyHistories'])(
    'rejects null with contradictory durable %s state',
    async (kind) => {
      const stateDir = join(root, 'pi-project-switch', conversationId);
      mkdirSync(stateDir, { recursive: true });
      if (kind === 'partial') {
        writeFileSync(join(stateDir, `${'a'.repeat(64)}.intent.json`), '{}\n');
      } else if (kind === 'foreign') {
        writeFileSync(join(stateDir, 'foreign.json'), 'owned-by-test\n');
      } else if (kind === 'oversizeManifest') {
        writeFileSync(join(stateDir, 'active.claim.json'), Buffer.alloc(64 * 1024 + 1, 0x78));
      } else if (kind === 'tooManyTemps') {
        for (let index = 0; index < 33; index += 1) {
          writeFileSync(
            join(stateDir, `.${'a'.repeat(64)}.intent.json.123.token${index}.intent.tmp`),
            '{}\n',
          );
        }
      } else {
        for (let index = 0; index < 1025; index += 1) {
          const key = index.toString(16).padStart(64, '0');
          writeFileSync(join(stateDir, `${key}.intent.json`), '{}\n');
        }
      }
      await expect(
        archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: null }),
      ).rejects.toBeInstanceOf(PiProjectSwitchStateError);
    },
  );

  it('rejects null with an unfinished active claim even when the source path is absent', async () => {
    const source = writeSession(root, conversationId);
    const crashed = await runChild(root, conversationId, EXPECTED_ID, 'activeClaimDurable');
    expect(crashed.code).toBe(73);
    renameSync(source.dir, join(root, 'displaced-active-source'));
    await expect(
      archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: null }),
    ).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_NULL_STATE_CONFLICT' });
  });

  it('rejects an unknown transient-lock entry without deleting it', async () => {
    const lockDir = join(root, 'pi-project-switch-locks', conversationId);
    mkdirSync(lockDir, { recursive: true });
    const foreign = join(lockDir, 'foreign.lock');
    writeFileSync(foreign, 'foreign\n');
    await expect(
      archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: null }),
    ).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_STATE_CORRUPT' });
    expect(readFileSync(foreign, 'utf8')).toBe('foreign\n');
  });

  it('recovers an exact dead-owner transient lock temp/final hard-link boundary', async () => {
    const lockDir = join(root, 'pi-project-switch-locks', conversationId);
    mkdirSync(lockDir, { recursive: true });
    const pid = 999_999;
    const ownerToken = 'dead-owner-token';
    const temp = join(lockDir, `.publication.lock.json.${pid}.${ownerToken}.tmp`);
    const final = join(lockDir, 'publication.lock.json');
    writeFileSync(temp, `${JSON.stringify({
      schema: 'orion.pi-project-switch.publication-lock',
      version: 1,
      operationKey: 'a'.repeat(64),
      ownerToken,
      pid,
    })}\n`);
    linkSync(temp, final);
    await expect(
      archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: null }),
    ).resolves.toMatchObject({ status: 'noPersistence' });
    expect(existsSync(temp)).toBe(false);
    expect(existsSync(final)).toBe(false);
  });

  it('rejects a dead-owner transient lock temp with an unexplained hard link', async () => {
    const lockDir = join(root, 'pi-project-switch-locks', conversationId);
    mkdirSync(lockDir, { recursive: true });
    const pid = 999_999;
    const ownerToken = 'dead-owner-token';
    const temp = join(lockDir, `.publication.lock.json.${pid}.${ownerToken}.tmp`);
    writeFileSync(temp, `${JSON.stringify({
      schema: 'orion.pi-project-switch.publication-lock',
      version: 1,
      operationKey: 'a'.repeat(64),
      ownerToken,
      pid,
    })}\n`);
    const foreignLink = join(root, 'foreign-process-lock-temp-link');
    linkSync(temp, foreignLink);
    await expect(
      archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: null }),
    ).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_STATE_CORRUPT' });
    expect(existsSync(temp)).toBe(true);
    expect(existsSync(foreignLink)).toBe(true);
  });

  it.each([
    ['tombstoneOnly', false],
    ['tombstoneAndTemp', true],
  ] as const)('recovers a claimed stale lock family from %s', async (_label, withTempLink) => {
    const claimed = writeClaimedStaleProcessLock(root, conversationId, { withTempLink });
    await expect(
      archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: null }),
    ).resolves.toMatchObject({ status: 'noPersistence' });
    expect(existsSync(claimed.tombstone)).toBe(false);
    expect(existsSync(claimed.temp)).toBe(false);
  });

  it.each(['malformed', 'symlink', 'hardlink', 'differentInodeTemp'] as const)(
    'fails closed on a %s claimed stale tombstone',
    async (kind) => {
      const claimed = writeClaimedStaleProcessLock(root, conversationId);
      if (kind === 'malformed') {
        writeFileSync(claimed.tombstone, '{not-json\n');
      } else if (kind === 'symlink') {
        rmSync(claimed.tombstone);
        const target = join(root, 'foreign-claimed-lock-target');
        writeFileSync(target, 'foreign\n');
        symlinkSync(target, claimed.tombstone);
      } else if (kind === 'hardlink') {
        const foreignLink = join(root, 'foreign-claimed-lock-link');
        linkSync(claimed.tombstone, foreignLink);
      } else {
        writeFileSync(claimed.temp, claimed.bytes);
      }

      await expect(
        archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: null }),
      ).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_STATE_CORRUPT' });
      expect(existsSync(claimed.tombstone)).toBe(true);
    },
  );

  it('recovers multiple bounded stale temp and tombstone families before returning noPersistence', async () => {
    const orphanTemp = writeStaleProcessLock(root, conversationId, { withTempLink: false });
    rmSync(orphanTemp.final);
    const claimedLinked = writeClaimedStaleProcessLock(root, conversationId, {
      withTempLink: true,
      pid: 999_998,
      ownerToken: 'dead-owner-token-2',
    });
    const claimedOnly = writeClaimedStaleProcessLock(root, conversationId, {
      withTempLink: false,
      pid: 999_997,
      ownerToken: 'dead-owner-token-3',
    });

    await expect(
      archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: null }),
    ).resolves.toMatchObject({ status: 'noPersistence' });
    expect(existsSync(orphanTemp.temp)).toBe(false);
    expect(existsSync(claimedLinked.temp)).toBe(false);
    expect(existsSync(claimedLinked.tombstone)).toBe(false);
    expect(existsSync(claimedOnly.tombstone)).toBe(false);
  });

  it.each([
    {
      label: 'stale final claim rename',
      stage: 'acquireProcessLockBeforeStaleClaimRename',
      expectedRuntimeSessionId: EXPECTED_ID,
      setup() {
        writeSession(root, conversationId);
        return writeStaleProcessLock(root, conversationId, { withTempLink: false });
      },
      assertOriginal(replaced: { displaced: string }) {
        expectProcessLockEntries(replaced, ['publication.lock.json']);
      },
    },
    {
      label: 'claimed tombstone removal',
      stage: 'cleanupClaimedProcessLockBeforeClaimUnlink',
      expectedRuntimeSessionId: null,
      setup() {
        return writeClaimedStaleProcessLock(root, conversationId, { withTempLink: false });
      },
      assertOriginal(replaced: { displaced: string }, claimed: { tombstone: string }) {
        expectProcessLockEntries(replaced, [leafName(claimed.tombstone)]);
      },
    },
    {
      label: 'claimed stale temp removal',
      stage: 'cleanupClaimedProcessLockBeforeTempUnlink',
      expectedRuntimeSessionId: null,
      setup() {
        return writeClaimedStaleProcessLock(root, conversationId, { withTempLink: true });
      },
      assertOriginal(replaced: { displaced: string }, claimed: { tombstone: string; temp: string }) {
        expectProcessLockEntries(replaced, [leafName(claimed.tombstone), leafName(claimed.temp)]);
      },
    },
    {
      label: 'generic stale temp cleanup',
      stage: 'cleanupProcessLockTempsBeforeTempUnlink',
      expectedRuntimeSessionId: null,
      setup() {
        const orphan = writeClaimedStaleProcessLock(root, conversationId, {
          withTempLink: false,
          pid: 999_996,
          ownerToken: 'dead-owner-token-4',
        });
        renameSync(orphan.tombstone, orphan.temp);
        return orphan;
      },
      assertOriginal(replaced: { displaced: string }, orphan: { temp: string }) {
        expectProcessLockEntries(replaced, [leafName(orphan.temp)]);
      },
    },
  ] as const)('fails before mutation on process-lock parent replacement during $label', async (scenario) => {
    const artifact = scenario.setup();
    const replaced = await expectProcessLockParentReplacementReject(
      root,
      conversationId,
      scenario.stage,
      scenario.expectedRuntimeSessionId,
    );
    scenario.assertOriginal(replaced, artifact);
  });

  it('does not clobber a foreign deterministic stale-claim destination inserted during the rename seam', async () => {
    writeSession(root, conversationId);
    await expectForeignClaimDestinationReject(root, conversationId, EXPECTED_ID);
  });

  it('treats the exact moved deterministic stale claim as an observed replacement and converges safely', async () => {
    writeSession(root, conversationId);
    await expectExactMovedClaimRetry(root, conversationId, EXPECTED_ID);
  });

  it('retries when an exact claimed stale lock vanishes under inspection and a winner publishes a live final', async () => {
    writeSession(root, conversationId);
    await expectObservedClaimVanishedWinnerLiveFinalConverges(
      root,
      conversationId,
      EXPECTED_ID,
    );
  });

  it('fails closed on a malformed foreign claim inserted at the post-inspection seam and preserves its bytes/inode', async () => {
    writeSession(root, conversationId);
    await expectObservedClaimPostInspectionReject(root, conversationId, EXPECTED_ID, ({ claim }) => {
      rmSync(claim.tombstone);
      writeFileSync(claim.tombstone, 'not-json\n');
      return [{
        path: claim.tombstone,
        bytes: readFileSync(claim.tombstone),
        stat: lstatSync(claim.tombstone, { bigint: true }),
      }];
    });
  });

  it('fails closed on a same-inode claim/final replacement at the post-inspection seam and preserves both paths', async () => {
    writeSession(root, conversationId);
    await expectObservedClaimPostInspectionReject(root, conversationId, EXPECTED_ID, ({ stale, claim }) => {
      linkSync(claim.tombstone, stale.final);
      return [
        {
          path: claim.tombstone,
          bytes: readFileSync(claim.tombstone),
          stat: lstatSync(claim.tombstone, { bigint: true }),
        },
        {
          path: stale.final,
          bytes: readFileSync(stale.final),
          stat: lstatSync(stale.final, { bigint: true }),
        },
      ];
    });
  });

  it('fails closed on a different-inode deterministic claim replacement at the post-inspection seam and preserves its bytes/inode', async () => {
    writeSession(root, conversationId);
    await expectObservedClaimPostInspectionReject(root, conversationId, EXPECTED_ID, ({ stale, claim }) => {
      rmSync(claim.tombstone);
      writeFileSync(claim.tombstone, stale.bytes);
      return [{
        path: claim.tombstone,
        bytes: readFileSync(claim.tombstone),
        stat: lstatSync(claim.tombstone, { bigint: true }),
      }];
    });
  });

  it('fails closed on an invalid replacement live final at the post-inspection seam and preserves its bytes/inode', async () => {
    writeSession(root, conversationId);
    await expectObservedClaimPostInspectionReject(root, conversationId, EXPECTED_ID, ({ stale, claim }) => {
      rmSync(claim.tombstone);
      writeFileSync(stale.final, processLockBytes(999_998, 'replacement-dead-owner'));
      return [{
        path: stale.final,
        bytes: readFileSync(stale.final),
        stat: lstatSync(stale.final, { bigint: true }),
      }];
    });
  });

  it('surfaces typed race on post-inspection claim-vanish loop exhaustion instead of silently retrying forever', async () => {
    writeSession(root, conversationId);
    await expectObservedClaimLoopExhaustionRace(root, conversationId, EXPECTED_ID);
  });

  it('retries when a claimed stale family collapses to an exact singleton claim before temp inspection and then converges safely', async () => {
    writeSession(root, conversationId);
    await expectObservedClaimSingletonRetryConverges(root, conversationId, EXPECTED_ID);
  });

  it('retries when the initial claimed-family read sees the stale family collapse to an exact singleton claim before the claim read and then converges safely', async () => {
    writeSession(root, conversationId);
    await expectObservedClaimInitialFamilyReadSingletonRetryConverges(root, conversationId, EXPECTED_ID);
  });

  it('fails closed on a malformed replacement final while an exact singleton stale claim remains and preserves its bytes/inode', async () => {
    writeSession(root, conversationId);
    await expectObservedClaimSingletonReject(
      root,
      conversationId,
      EXPECTED_ID,
      'stale process-lock claim remained while replacement final appeared',
      ({ stale }) => {
        rmSync(stale.temp);
        writeFileSync(stale.final, Buffer.from('not-json\n'));
        return [{
          path: stale.final,
          bytes: readFileSync(stale.final),
          stat: lstatSync(stale.final, { bigint: true }),
        }];
      },
    );
  });

  it('fails closed on a dead replacement final while an exact singleton stale claim remains and preserves its bytes/inode', async () => {
    writeSession(root, conversationId);
    await expectObservedClaimSingletonReject(
      root,
      conversationId,
      EXPECTED_ID,
      'stale process-lock claim remained while replacement final appeared',
      ({ stale }) => {
        rmSync(stale.temp);
        writeFileSync(stale.final, processLockBytes(999_995, 'dead-singleton-claim-replacement-token'));
        return [{
          path: stale.final,
          bytes: readFileSync(stale.final),
          stat: lstatSync(stale.final, { bigint: true }),
        }];
      },
    );
  });

  it('fails closed on a foreign live replacement while an exact singleton stale claim remains and preserves both bytes/inodes', async () => {
    writeSession(root, conversationId);
    await expectObservedClaimSingletonReject(
      root,
      conversationId,
      EXPECTED_ID,
      'stale process-lock claim remained while replacement final appeared',
      ({ stale, claim }) => {
        rmSync(stale.temp);
        writeFileSync(stale.final, processLockBytes(process.pid, 'foreign-live-singleton-claim-replacement-token'));
        return [
          {
            path: claim.tombstone,
            bytes: readFileSync(claim.tombstone),
            stat: lstatSync(claim.tombstone, { bigint: true }),
          },
          {
            path: stale.final,
            bytes: readFileSync(stale.final),
            stat: lstatSync(stale.final, { bigint: true }),
          },
        ];
      },
    );
  });

  it('fails closed on a same-owner live replacement while an exact singleton stale claim remains and preserves both bytes/inodes', async () => {
    writeSession(root, conversationId);
    await expectObservedClaimSingletonReject(
      root,
      conversationId,
      EXPECTED_ID,
      'stale process-lock claim remained while replacement final appeared',
      ({ stale, claim }) => {
        rmSync(stale.temp);
        writeFileSync(stale.final, processLockBytes(process.pid, stale.ownerToken));
        return [
          {
            path: claim.tombstone,
            bytes: readFileSync(claim.tombstone),
            stat: lstatSync(claim.tombstone, { bigint: true }),
          },
          {
            path: stale.final,
            bytes: readFileSync(stale.final),
            stat: lstatSync(stale.final, { bigint: true }),
          },
        ];
      },
    );
  });

  it('retries when an exact-claim reread hits a forced before-read race and the stale family then collapses to a gap', async () => {
    writeSession(root, conversationId);
    await expectObservedClaimExactRereadRaceGapConverges(root, conversationId, EXPECTED_ID);
  });

  it('retries when an exact-claim reread sees the claimed stale family collapse to an exact singleton before the reread and then converges safely', async () => {
    writeSession(root, conversationId);
    await expectObservedClaimExactRereadSingletonRetryConverges(root, conversationId, EXPECTED_ID);
  });

  it('fails closed on a malformed substituted claim when the exact-claim reread hits a forced before-read race', async () => {
    writeSession(root, conversationId);
    const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
    const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
    const seamDir = join(root, `lock-observed-claim-reread-race-malformed-${Math.random().toString(16).slice(2)}`);
    const loser = spawnChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        dir: seamDir,
        waitStages: [
          'acquireProcessLockBeforeStaleClaimRename',
          'observedStaleProcessLockBeforeExactClaimReread',
          'observedStaleProcessLockExactClaimRereadBeforeOpen',
        ],
      }),
    });

    await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
    renameSync(stale.final, claim.tombstone);
    writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
    await waitForStageBarrierReady(seamDir, 'observedStaleProcessLockBeforeExactClaimReread', 1);
    writeFileSync(join(seamDir, 'observedStaleProcessLockBeforeExactClaimReread.go'), 'go\n');
    await waitForStageBarrierReady(seamDir, 'observedStaleProcessLockExactClaimRereadBeforeOpen', 1);

    rmSync(claim.tombstone);
    writeFileSync(claim.tombstone, 'not-json\n');
    const preserved = [{
      path: claim.tombstone,
      bytes: readFileSync(claim.tombstone),
      stat: lstatSync(claim.tombstone, { bigint: true }),
    }];
    writeFileSync(join(seamDir, 'observedStaleProcessLockExactClaimRereadBeforeOpen.go'), 'go\n');

    const failed = await loser.completed;
    expect(failed.code, failed.stderr).toBe(2);
    expect(failed.stdout).toBe('');
    expect(lastStderrLine(failed)).toContain('PI_PROJECT_SWITCH_STATE_CORRUPT');
    for (const artifact of preserved) {
      expect(readFileSync(artifact.path)).toEqual(artifact.bytes);
      const after = lstatSync(artifact.path, { bigint: true });
      expect([after.dev, after.ino]).toEqual([artifact.stat.dev, artifact.stat.ino]);
    }
  });

  it('fails closed on a dead replacement final after a forced exact-claim reread before-read race and preserves its bytes/inode', async () => {
    writeSession(root, conversationId);
    await expectObservedClaimExactRereadRaceRetryReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
        rmSync(stale.temp);
        writeFileSync(stale.final, processLockBytes(999_994, 'dead-reread-race-replacement-token'));
        return [{
          path: stale.final,
          bytes: readFileSync(stale.final),
          stat: lstatSync(stale.final, { bigint: true }),
        }];
      },
    );
  });

  it('fails closed when the old temp remains beside a foreign live replacement final after a forced exact-claim reread before-read race and preserves both bytes/inodes', async () => {
    writeSession(root, conversationId);
    await expectObservedClaimExactRereadRaceRetryReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
        writeFileSync(stale.final, processLockBytes(process.pid, 'foreign-live-reread-race-replacement-token'));
        return [
          {
            path: stale.temp,
            bytes: readFileSync(stale.temp),
            stat: lstatSync(stale.temp, { bigint: true }),
          },
          {
            path: stale.final,
            bytes: readFileSync(stale.final),
            stat: lstatSync(stale.final, { bigint: true }),
          },
        ];
      },
    );
  });

  it('fails closed on a same-owner live replacement final after a forced exact-claim reread before-read race and preserves its bytes/inode', async () => {
    writeSession(root, conversationId);
    await expectObservedClaimExactRereadRaceRetryReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
        rmSync(stale.temp);
        writeFileSync(stale.final, processLockBytes(process.pid, stale.ownerToken));
        return [{
          path: stale.final,
          bytes: readFileSync(stale.final),
          stat: lstatSync(stale.final, { bigint: true }),
        }];
      },
    );
  });

  it('retries when a post-reread restat sees the claimed stale inode disappear and then converges safely', async () => {
    writeSession(root, conversationId);
    await expectObservedClaimPostRereadRestatGapConverges(root, conversationId, EXPECTED_ID);
  });

  it('converges when a post-reread restat sees the claimed stale inode disappear and a winner publishes a live replacement', async () => {
    writeSession(root, conversationId);
    await expectObservedClaimPostRereadRestatWinnerLiveReplacementConverges(root, conversationId, EXPECTED_ID);
  });

  it('fails closed on a substituted claim after the post-reread restat seam and preserves its bytes/inode', async () => {
    writeSession(root, conversationId);
    await expectObservedClaimPostRereadRestatReject(
      root,
      conversationId,
      EXPECTED_ID,
      'claimed stale process-lock inode drifted',
      ({ stale, claim }) => {
        rmSync(claim.tombstone);
        writeFileSync(claim.tombstone, stale.bytes);
        return [{
          path: claim.tombstone,
          bytes: readFileSync(claim.tombstone),
          stat: lstatSync(claim.tombstone, { bigint: true }),
        }];
      },
    );
  });

  it('fails closed when a singleton stale claim persists while a replacement final appears after the post-reread restat seam and preserves both paths', async () => {
    writeSession(root, conversationId);
    await expectObservedClaimPostRereadRestatReject(
      root,
      conversationId,
      EXPECTED_ID,
      'stale process-lock claim remained while replacement final appeared',
      ({ stale, claim }) => {
        rmSync(stale.temp);
        writeFileSync(stale.final, processLockBytes(process.pid, 'foreign-live-post-reread-restat-token'));
        return [
          {
            path: claim.tombstone,
            bytes: readFileSync(claim.tombstone),
            stat: lstatSync(claim.tombstone, { bigint: true }),
          },
          {
            path: stale.final,
            bytes: readFileSync(stale.final),
            stat: lstatSync(stale.final, { bigint: true }),
          },
        ];
      },
    );
  });

  it('retries when validateMovedStaleProcessLockClaim sees the moved stale claim disappear before the current-claim read and then converges safely', async () => {
    writeSession(root, conversationId);
    await expectValidateMovedRecoveryClaimVanishedConverges(root, conversationId, EXPECTED_ID);
  });

  it('retries when validateMovedStaleProcessLockClaim sees the moved stale family collapse to an exact singleton before the current-claim read and then converges safely', async () => {
    writeSession(root, conversationId);
    await expectValidateMovedRecoverySingletonRetryConverges(root, conversationId, EXPECTED_ID);
  });

  it('fails closed when a substituted claim persists across validateMovedStaleProcessLockClaim retry observation and preserves both claim and temp evidence', async () => {
    writeSession(root, conversationId);
    await expectValidateMovedRecoveryReject(
      root,
      conversationId,
      EXPECTED_ID,
      'claimed stale process-lock inode drifted',
      ({ stale, claim }) => {
        rmSync(claim.tombstone);
        writeFileSync(claim.tombstone, stale.bytes);
        return [
          {
            path: claim.tombstone,
            bytes: readFileSync(claim.tombstone),
            stat: lstatSync(claim.tombstone, { bigint: true }),
          },
          {
            path: stale.temp,
            bytes: readFileSync(stale.temp),
            stat: lstatSync(stale.temp, { bigint: true }),
          },
        ];
      },
    );
  });

  it('retries when validateMovedStaleProcessLockClaim sees the exact allowed inventory delta of old stale-temp disappearance with the stale claim and contender temp siblings preserved', async () => {
    writeSession(root, conversationId);
    await expectValidateMovedInventoryOldTempDisappearanceConverges(root, conversationId, EXPECTED_ID);
  });

  it('retries when validateMovedStaleProcessLockClaim sees the old stale temp disappear and one contender temp also disappears', async () => {
    writeSession(root, conversationId);
    const createdBarrierDir = join(root, 'inventory-bystander-remove-created');
    const actionBarrierDir = join(root, 'inventory-bystander-remove-action');
    const bystander = spawnTempOwnerChild(root, conversationId, {
      token: 'inventory-bystander-remove-token',
      action: 'remove_temp',
      createdBarrierDir,
      actionBarrierDir,
    });
    await releaseBarrier(createdBarrierDir, 1);
    await waitForPath(join(actionBarrierDir, `${bystander.child.pid}.ready`));
    try {
      await expectValidateMovedInventoryOldTempDisappearanceConverges(
        root,
        conversationId,
        EXPECTED_ID,
        () => {
          writeFileSync(join(actionBarrierDir, 'go'), 'go\n');
        },
      );
      const bystanderResult = await bystander.completed;
      expect(bystanderResult.code, bystanderResult.stderr).toBe(0);
      expect(existsSync(bystander.paths.temp)).toBe(false);
    } finally {
      if (!existsSync(join(actionBarrierDir, 'go'))) {
        writeFileSync(join(actionBarrierDir, 'go'), 'go\n');
      }
    }
  });

  it('fails closed when validateMovedStaleProcessLockClaim sees the old stale temp disappear but an unknown extra sibling appears', async () => {
    writeSession(root, conversationId);
    await expectValidateMovedInventoryOldTempReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
        rmSync(stale.temp);
        const roguePath = join(stale.lockDir, 'rogue-inventory-entry');
        writeFileSync(roguePath, 'rogue\n');
        return [{
          path: roguePath,
          bytes: readFileSync(roguePath),
          stat: lstatSync(roguePath, { bigint: true }),
        }];
      },
    );
  });

  it('converges when validateMovedStaleProcessLockClaim sees a valid new contender temp appear at the inventory seam', async () => {
    writeSession(root, conversationId);
    await expectValidateMovedInventoryOldTempUnchangedConverges(
      root,
      conversationId,
      EXPECTED_ID,
      ({ stale }) => {
        const contenderPid = 777_771;
        const contenderToken = 'inventory-valid-bystander-token';
        const contenderPath = join(
          stale.lockDir,
          `.publication.lock.json.${contenderPid}.${contenderToken}.tmp`,
        );
        writeFileSync(contenderPath, processLockBytes(contenderPid, contenderToken));
      },
    );
  });

  it('fails closed when validateMovedStaleProcessLockClaim sees a malformed extra contender temp at the inventory seam', async () => {
    writeSession(root, conversationId);
    await expectValidateMovedInventoryOldTempReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
        const contenderPath = join(
          stale.lockDir,
          '.publication.lock.json.777772.inventory-malformed-bystander-token.tmp',
        );
        writeFileSync(contenderPath, 'not-json\n');
        return [{
          path: contenderPath,
          bytes: readFileSync(contenderPath),
          stat: lstatSync(contenderPath, { bigint: true }),
        }];
      },
    );
  });

  it('fails closed when validateMovedStaleProcessLockClaim sees an extra contender temp whose basename does not match its record content', async () => {
    writeSession(root, conversationId);
    await expectValidateMovedInventoryOldTempReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
        const contenderPath = join(
          stale.lockDir,
          '.publication.lock.json.777773.inventory-mismatch-bystander-token.tmp',
        );
        const substitutedBytes = processLockBytes(777_774, 'inventory-mismatch-record-token');
        writeFileSync(contenderPath, substitutedBytes);
        return [{
          path: contenderPath,
          bytes: substitutedBytes,
          stat: lstatSync(contenderPath, { bigint: true }),
        }];
      },
    );
  });

  it('retries when validateMovedStaleProcessLockClaim sees a contender temp lose its coherent final link before the contender final read and then converges safely', async () => {
    writeSession(root, conversationId);
    const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });
    const claim = processLockPaths(root, conversationId, stale.pid, stale.ownerToken);
    const seamDir = join(root, `lock-validate-moved-contender-final-collapse-${Math.random().toString(16).slice(2)}`);
    const contenderToken = 'inventory-final-collapse-bystander-token';
    const contender = processLockPaths(root, conversationId, process.pid, contenderToken);
    const contenderBytes = processLockBytes(process.pid, contenderToken);
    const loser = spawnChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        dir: seamDir,
        waitStages: [
          'acquireProcessLockBeforeStaleClaimRename',
          'validateMovedStaleProcessLockBeforeInventoryCompare',
          'validateMovedContenderProcessLockBeforeFinalRead',
        ],
      }),
    });

    writeFileSync(contender.temp, contenderBytes);
    const contenderStatBeforeLink = lstatSync(contender.temp, { bigint: true });
    await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
    renameSync(stale.final, claim.tombstone);
    writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
    await waitForStageBarrierReady(seamDir, 'validateMovedStaleProcessLockBeforeInventoryCompare', 1);
    expect(existsSync(claim.tombstone)).toBe(true);
    expect(existsSync(stale.final)).toBe(false);
    if (existsSync(contender.final)) {
      throw new Error('expected contender final to be absent before contender link');
    }
    linkSync(contender.temp, contender.final);
    writeFileSync(join(seamDir, 'validateMovedStaleProcessLockBeforeInventoryCompare.go'), 'go\n');
    await waitForStageBarrierReady(seamDir, 'validateMovedContenderProcessLockBeforeFinalRead', 1);
    rmSync(contender.final);
    writeFileSync(join(seamDir, 'validateMovedContenderProcessLockBeforeFinalRead.go'), 'go\n');

    try {
      const completed = await loser.completed;
      expect(completed.code, completed.stderr).toBe(0);
      const result = parseChildResult(completed);
      expect(['archived', 'adopted']).toContain(result.status);
      expect(existsSync(contender.temp)).toBe(true);
      expect(existsSync(contender.final)).toBe(false);
      expect(readFileSync(contender.temp)).toEqual(contenderBytes);
      const contenderStatAfter = lstatSync(contender.temp, { bigint: true });
      expect([contenderStatAfter.dev, contenderStatAfter.ino]).toEqual([
        contenderStatBeforeLink.dev,
        contenderStatBeforeLink.ino,
      ]);
      expect(contenderStatAfter.nlink).toBe(1n);
      rmSync(contender.temp);
      expect(existsSync(contender.temp)).toBe(false);
    } finally {
      if (existsSync(contender.temp)) rmSync(contender.temp);
      if (existsSync(contender.final)) rmSync(contender.final);
    }
  });

  it('fails closed when validateMovedStaleProcessLockClaim sees an extra contender temp with a persistent external hard link at the inventory seam', async () => {
    writeSession(root, conversationId);
    const createdBarrierDir = join(root, 'inventory-bystander-conflict-created');
    const actionBarrierDir = join(root, 'inventory-bystander-conflict-action');
    const outsideLinkPath = join(root, 'inventory-linked-bystander-foreign-link');
    const bystander = spawnTempOwnerChild(root, conversationId, {
      token: 'inventory-linked-bystander-token',
      action: 'hold',
      createdBarrierDir,
      actionBarrierDir,
      outsideLinkPath,
    });
    await releaseBarrier(createdBarrierDir, 1);
    await waitForPath(join(actionBarrierDir, `${bystander.child.pid}.ready`));
    try {
      await expectValidateMovedInventoryOldTempReject(
        root,
        conversationId,
        EXPECTED_ID,
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        () => [
          {
            path: bystander.paths.temp,
            bytes: readFileSync(bystander.paths.temp),
            stat: lstatSync(bystander.paths.temp, { bigint: true }),
          },
          {
            path: outsideLinkPath,
            bytes: readFileSync(outsideLinkPath),
            stat: lstatSync(outsideLinkPath, { bigint: true }),
          },
        ],
      );
    } finally {
      writeFileSync(join(actionBarrierDir, 'go'), 'go\n');
      const bystanderResult = await bystander.completed;
      expect(bystanderResult.code, bystanderResult.stderr).toBe(0);
    }
  });

  it('converges when validateMovedStaleProcessLockClaim sees unchanged authenticated stale-family inventory at the inventory seam', async () => {
    writeSession(root, conversationId);
    await expectValidateMovedInventoryOldTempUnchangedConverges(root, conversationId, EXPECTED_ID);
  });

  it('retries when validateMovedStaleProcessLockClaim sees the retained stale claim disappear at the post-inventory claim revalidation seam and then converges safely', async () => {
    writeSession(root, conversationId);
    await expectValidateMovedPostInventoryClaimDisappearanceConverges(root, conversationId, EXPECTED_ID);
  });

  it('fails closed when validateMovedStaleProcessLockClaim sees the old stale temp replaced with substituted bytes at the same basename', async () => {
    writeSession(root, conversationId);
    await expectValidateMovedInventoryOldTempReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
        const substitutedBytes = processLockBytes(process.pid, 'substituted-stale-temp-token');
        rmSync(stale.temp);
        writeFileSync(stale.temp, substitutedBytes);
        return [{
          path: stale.temp,
          bytes: substitutedBytes,
          stat: lstatSync(stale.temp, { bigint: true }),
        }];
      },
    );
  });

  it('fails closed when validateMovedStaleProcessLockClaim sees the retained stale claim replaced with substituted bytes at the same basename and preserves that substituted claim', async () => {
    writeSession(root, conversationId);
    await expectValidateMovedPostInventoryClaimReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ claim }) => {
        const substitutedBytes = processLockBytes(process.pid, 'substituted-claim-post-inventory-token');
        rmSync(claim.tombstone);
        writeFileSync(claim.tombstone, substitutedBytes);
        return [{
          path: claim.tombstone,
          bytes: substitutedBytes,
          stat: lstatSync(claim.tombstone, { bigint: true }),
        }];
      },
    );
  });

  it('rejects a foreign malformed deterministic stale claim when the final disappears during the rename seam', async () => {
    writeSession(root, conversationId);
    await expectForeignClaimWithoutFinalReject(root, conversationId, EXPECTED_ID);
  });

  it.each(['activeClaimTempFlushed', 'activeClaimLinkedBeforeTempUnlink'])(
    'rejects an immutable publication temp with an extra hard link after %s',
    async (stage) => {
      writeSession(root, conversationId);
      const crashed = await runChild(root, conversationId, EXPECTED_ID, stage);
      expect(crashed.code).toBe(73);
      const stateRoot = join(root, 'pi-project-switch', conversationId);
      const tempName = readdirSync(stateRoot).find((name) => name.endsWith('.activeClaim.tmp'))!;
      const temp = join(stateRoot, tempName);
      const foreignLink = join(root, `foreign-${stage}-link`);
      linkSync(temp, foreignLink);
      await expect(
        archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: EXPECTED_ID }),
      ).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_STATE_CORRUPT' });
      expect(existsSync(foreignLink)).toBe(true);
    },
  );

  it('archives the complete directory, publishes a bounded receipt, and adopts retry', async () => {
    const source = writeSession(root, conversationId);
    const first = await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });
    expect(first.status).toBe('archived');
    if (first.status !== 'archived') throw new Error('unexpected result');
    expect(first.receipt).toMatchObject({
      schema: 'orion.pi-project-switch.prepared',
      version: 1,
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
      contextMirrorOwner: 'pi',
      turnCount: 2,
    });
    expect(first.receipt).not.toHaveProperty('turns');
    expect(first.receipt).not.toHaveProperty('seedPayload');
    const payload = join(root, ...first.receipt.archiveRelativePath.split('/'));
    expect(existsSync(source.dir)).toBe(false);
    expect(readFileSync(join(payload, readdirSync(payload)[0]))).toEqual(source.bytes);
    const archiveRoot = join(root, 'pi-session-archives', conversationId);
    const externalClaim = join(archiveRoot, `.${first.receipt.rotationId}.archive-claim.json`);
    const internalClaim = join(archiveRoot, first.receipt.rotationId, '.archive-slot-claim.json');
    const externalStat = lstatSync(externalClaim);
    const internalStat = lstatSync(internalClaim);
    expect([internalStat.dev, internalStat.ino, internalStat.nlink]).toEqual([
      externalStat.dev,
      externalStat.ino,
      2,
    ]);

    const second = await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });
    expect(second).toEqual({ status: 'adopted', receipt: first.receipt });
  });

  it('allows older valid Pi JSONLs with other header IDs and binds the SDK mtimeMs winner', async () => {
    const source = writeSession(root, conversationId, EXPECTED_ID, undefined, 1_750_000_002_000);
    writeSession(
      root,
      conversationId,
      '019f8000-aaaa-7000-8000-bbbbbbbbbbbb',
      '2026-07-21T00-00-00-000Z_019f8000-aaaa-7000-8000-bbbbbbbbbbbb.jsonl',
      1_750_000_001_000,
    );

    const result = await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });
    expect(result.status).toBe('archived');
    if (result.status !== 'archived') throw new Error('unexpected result');
    expect(result.receipt.archivedSourceIdentity.activeFile.headerId).toBe(EXPECTED_ID);
    expect(result.receipt.archivedSourceIdentity.inventory.files).toHaveLength(2);
    expect(existsSync(source.dir)).toBe(false);
  });

  it('accepts and explicitly inventories a bounded lineage clone receipt', async () => {
    const source = writeSession(root, conversationId, EXPECTED_ID, undefined, undefined, '/old/source.jsonl');
    const jsonlName = source.path.split('/').at(-1)!;
    const receipt = {
      schema: 'orion.pi-lineage.clone-receipt',
      version: 2,
      claimId: 'claim-1',
      inputDigest: 'a'.repeat(64),
      executionOwnerConversationId: 'source_conv',
      processGeneration: '1',
      source: { conversationId: 'source_conv', runtimeSessionId: 'source-id', path: '/old/source.jsonl' },
      target: {
        conversationId,
        runtimeSessionId: EXPECTED_ID,
        jsonlFilename: jsonlName,
        prefixByteLength: source.bytes.length,
        prefixSha256: sha256(source.bytes),
        parentSession: '/old/source.jsonl',
      },
    };
    writeFileSync(join(source.dir, '.orion-lineage-receipt.json'), `${JSON.stringify(receipt)}\n`);

    const result = await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });
    expect(result.status).toBe('archived');
    if (result.status !== 'archived') throw new Error('unexpected result');
    expect(result.receipt.archivedSourceIdentity.inventory.lineageReceipt).toMatchObject({
      kind: 'piLineageCloneReceipt',
      name: '.orion-lineage-receipt.json',
      sourcePathSha256: sha256('/old/source.jsonl'),
      parentSessionSha256: sha256('/old/source.jsonl'),
      targetRuntimeSessionId: EXPECTED_ID,
    });
  });

  it('rejects a lineage receipt whose target header is not cloned from its source', async () => {
    const source = writeSession(root, conversationId);
    const jsonlName = source.path.split('/').at(-1)!;
    writeFileSync(join(source.dir, '.orion-lineage-receipt.json'), `${JSON.stringify({
      schema: 'orion.pi-lineage.clone-receipt',
      version: 2,
      claimId: 'claim-1',
      inputDigest: 'a'.repeat(64),
      executionOwnerConversationId: 'source_conv',
      processGeneration: '1',
      source: { conversationId: 'source_conv', runtimeSessionId: 'source-id', path: '/old/source.jsonl' },
      target: {
        conversationId,
        runtimeSessionId: EXPECTED_ID,
        jsonlFilename: jsonlName,
        prefixByteLength: source.bytes.length,
        prefixSha256: sha256(source.bytes),
        parentSession: '/old/source.jsonl',
      },
    })}\n`);

    await expect(
      archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: EXPECTED_ID }),
    ).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_PERSISTENCE_CORRUPT' });
  });

  it('rejects a lineage receipt whose execution owner is not its source conversation', async () => {
    const source = writeSession(root, conversationId, EXPECTED_ID, undefined, undefined, '/old/source.jsonl');
    const jsonlName = source.path.split('/').at(-1)!;
    writeFileSync(join(source.dir, '.orion-lineage-receipt.json'), `${JSON.stringify({
      schema: 'orion.pi-lineage.clone-receipt',
      version: 2,
      claimId: 'claim-1',
      inputDigest: 'a'.repeat(64),
      executionOwnerConversationId: conversationId,
      processGeneration: '1',
      source: { conversationId: 'source_conv', runtimeSessionId: 'source-id', path: '/old/source.jsonl' },
      target: {
        conversationId,
        runtimeSessionId: EXPECTED_ID,
        jsonlFilename: jsonlName,
        prefixByteLength: source.bytes.length,
        prefixSha256: sha256(source.bytes),
        parentSession: '/old/source.jsonl',
      },
    })}\n`);
    await expect(
      archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: EXPECTED_ID }),
    ).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_PERSISTENCE_CORRUPT' });
  });

  it('rejects a lineage receipt whose source path is not a safe jsonl parent session', async () => {
    const source = writeSession(root, conversationId, EXPECTED_ID, undefined, undefined, '/tmp/not-a-session.txt');
    const jsonlName = source.path.split('/').at(-1)!;
    writeFileSync(join(source.dir, '.orion-lineage-receipt.json'), `${JSON.stringify({
      schema: 'orion.pi-lineage.clone-receipt',
      version: 2,
      claimId: 'claim-1',
      inputDigest: 'a'.repeat(64),
      executionOwnerConversationId: 'source_conv',
      processGeneration: '1',
      source: { conversationId: 'source_conv', runtimeSessionId: 'source-id', path: '/tmp/not-a-session.txt' },
      target: {
        conversationId,
        runtimeSessionId: EXPECTED_ID,
        jsonlFilename: jsonlName,
        prefixByteLength: source.bytes.length,
        prefixSha256: sha256(source.bytes),
        parentSession: '/tmp/not-a-session.txt',
      },
    })}\n`);
    await expect(
      archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: EXPECTED_ID }),
    ).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_PERSISTENCE_CORRUPT' });
  });

  it('fails closed when expected runtime is not the unique pinned-SDK winner', async () => {
    writeSession(root, conversationId, EXPECTED_ID, undefined, 1_750_000_001_000);
    writeSession(
      root,
      conversationId,
      '019f9999-aaaa-7000-8000-bbbbbbbbbbbb',
      '2026-07-23T00-00-00-000Z_019f9999-aaaa-7000-8000-bbbbbbbbbbbb.jsonl',
      1_750_000_002_000,
    );
    await expect(
      archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: EXPECTED_ID }),
    ).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_RUNTIME_MISMATCH' });
    expect(existsSync(join(root, 'pi-sessions', conversationId))).toBe(true);
  });

  it.each(['missing', 'empty', 'malformed', 'missingHeader', 'headerMismatch', 'mtimeTie'])(
    'fails closed for %s non-null persistence',
    async (kind) => {
      const parent = join(root, 'pi-sessions');
      mkdirSync(parent, { recursive: true });
      const dir = join(parent, conversationId);
      if (kind !== 'missing') mkdirSync(dir);
      if (kind === 'malformed') writeFileSync(join(dir, 'malformed.jsonl'), '{nope}\n');
      if (kind === 'missingHeader') writeFileSync(join(dir, 'messages.jsonl'), '{"type":"message"}\n');
      if (kind === 'headerMismatch') {
        writeFileSync(join(dir, 'other.jsonl'), sessionBytes(NEXT_ID));
      }
      if (kind === 'mtimeTie') {
        const first = join(dir, 'expected.jsonl');
        const second = join(dir, 'other.jsonl');
        writeFileSync(first, sessionBytes(EXPECTED_ID));
        writeFileSync(second, sessionBytes(NEXT_ID));
        const seconds = 1_750_000_000;
        utimesSync(first, seconds, seconds);
        utimesSync(second, seconds, seconds);
      }
      await expect(
        archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: EXPECTED_ID }),
      ).rejects.toBeInstanceOf(PiProjectSwitchStateError);
    },
  );

  it('requires the strict context runtime identity even when the source header matches', async () => {
    writeSession(root, conversationId, NEXT_ID);
    await expect(
      archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: NEXT_ID }),
    ).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_CONTEXT_INVALID' });
  });

  it.each(['count', 'fileSize', 'totalSize', 'headerSize', 'lineSize', 'lineCount', 'lineageSize'])(
    'rejects persistence beyond the %s bound',
    async (kind) => {
      const dir = join(root, 'pi-sessions', conversationId);
      mkdirSync(dir, { recursive: true });
      if (kind === 'count') {
        for (let index = 0; index < 33; index += 1) {
          const id = index === 0 ? EXPECTED_ID : `history-${index}`;
          writeFileSync(join(dir, `history-${index}.jsonl`), sessionBytes(id));
        }
      } else if (kind === 'fileSize') {
        const path = join(dir, 'oversize.jsonl');
        writeFileSync(path, sessionBytes(EXPECTED_ID));
        truncateSync(path, 32 * 1024 * 1024 + 1);
      } else if (kind === 'totalSize') {
        const targetSize = 22 * 1024 * 1024;
        writeFileSync(join(dir, 'expected.jsonl'), sizedSessionBytes(EXPECTED_ID, targetSize));
        writeFileSync(join(dir, 'history-1.jsonl'), sizedSessionBytes('history-1', targetSize));
        writeFileSync(join(dir, 'history-2.jsonl'), sizedSessionBytes('history-2', targetSize));
      } else if (kind === 'headerSize') {
        writeFileSync(join(dir, 'header.jsonl'), `${JSON.stringify({
          type: 'session', id: EXPECTED_ID, cwd: '/tmp/orion-project', padding: 'x'.repeat(4096),
        })}\n`);
      } else if (kind === 'lineSize') {
        const header = sessionBytes(EXPECTED_ID).subarray(0, sessionBytes(EXPECTED_ID).indexOf(0x0a) + 1);
        const line = Buffer.concat([
          Buffer.from('{"type":"message","content":"'),
          Buffer.alloc(16 * 1024 * 1024, 0x78),
          Buffer.from('"}\n'),
        ]);
        writeFileSync(join(dir, 'line.jsonl'), Buffer.concat([header, line]));
      } else if (kind === 'lineCount') {
        const header = sessionBytes(EXPECTED_ID).subarray(0, sessionBytes(EXPECTED_ID).indexOf(0x0a) + 1);
        writeFileSync(
          join(dir, 'lines.jsonl'),
          Buffer.concat([header, Buffer.from('{"type":"message"}\n'.repeat(100_000))]),
        );
      } else {
        writeFileSync(join(dir, 'expected.jsonl'), sessionBytes(EXPECTED_ID));
        writeFileSync(
          join(dir, '.orion-lineage-receipt.json'),
          Buffer.alloc(256 * 1024 + 1, 0x78),
        );
      }
      await expect(
        archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: EXPECTED_ID }),
      ).rejects.toBeInstanceOf(PiProjectSwitchStateError);
    },
    30_000,
  );

  it.each(['special', 'unexpected'])('rejects a %s source entry', async (kind) => {
    const source = writeSession(root, conversationId);
    if (kind === 'special') mkdirSync(join(source.dir, 'special.jsonl'));
    else writeFileSync(join(source.dir, 'foreign.txt'), 'foreign\n');
    await expect(
      archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: EXPECTED_ID }),
    ).rejects.toBeInstanceOf(PiProjectSwitchStateError);
  });

  it.each(['activeClaimDurable', 'intentDurable', 'archiveSlotLinkedBeforeDirectoryFsync',
    'archiveClaimContainerDurable',
    'sourceFinallyAttested', 'cacheManagerDisposed', 'renameAttempt',
    'renameCompletedBeforeParentFsync',
    'archiveVerified', 'preparedDurable', 'retiredClaimLinkedBeforeDirectoryFsync',
    'retiredClaimLinked', 'activeClaimRemoved'])(
    'recovers after an injected crash at %s',
    async (crashStage) => {
      writeSession(root, conversationId);
      await expect(
        archivePiProjectSwitchPersistence({
          conversationId,
          expectedRuntimeSessionId: EXPECTED_ID,
          onStage(stage) {
            if (stage === crashStage) throw new Error(`crash:${stage}`);
          },
        }),
      ).rejects.toThrow(`crash:${crashStage}`);

      const recovered = await archivePiProjectSwitchPersistence({
        conversationId,
        expectedRuntimeSessionId: EXPECTED_ID,
      });
      expect(['archived', 'adopted']).toContain(recovered.status);
    },
  );

  it('lets null/absent coexist with an exact completed history', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });
    await expect(
      archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: null }),
    ).resolves.toEqual({ status: 'noPersistence', conversationId, expectedRuntimeSessionId: null });
  });

  it.each(['symlink', 'hardlink'])('rejects an unsafe %s entry without changing it', async (kind) => {
    const source = writeSession(root, conversationId);
    const unsafe = join(source.dir, 'unsafe.jsonl');
    if (kind === 'symlink') symlinkSync(source.path, unsafe);
    else linkSync(source.path, unsafe);
    const before = lstatSync(unsafe);

    await expect(
      archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: EXPECTED_ID }),
    ).rejects.toBeInstanceOf(PiProjectSwitchStateError);
    const after = lstatSync(unsafe);
    expect([after.dev, after.ino]).toEqual([before.dev, before.ino]);
  });

  it.each(['source', 'piSessionsParent', 'stateParent', 'archiveParent'])(
    'rejects a managed %s symlink',
    async (kind) => {
      const target = join(root, `foreign-${kind}`);
      mkdirSync(target, { recursive: true });
      if (kind === 'source') {
        const parent = join(root, 'pi-sessions');
        mkdirSync(parent);
        writeFileSync(join(target, 'expected.jsonl'), sessionBytes(EXPECTED_ID));
        symlinkSync(target, join(parent, conversationId));
      } else if (kind === 'piSessionsParent') {
        const dir = join(target, conversationId);
        mkdirSync(dir);
        writeFileSync(join(dir, 'expected.jsonl'), sessionBytes(EXPECTED_ID));
        symlinkSync(target, join(root, 'pi-sessions'));
      } else {
        writeSession(root, conversationId);
        symlinkSync(target, join(root, kind === 'stateParent' ? 'pi-project-switch' : 'pi-session-archives'));
      }
      await expect(
        archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: EXPECTED_ID }),
      ).rejects.toBeInstanceOf(PiProjectSwitchStateError);
    },
  );

  it.each(['active', 'intent', 'prepared', 'retired', 'archiveClaim', 'slotClaim'])(
    'rejects an unexplained hard link on %s durable evidence',
    async (artifact) => {
      writeSession(root, conversationId);
      let evidencePath: string;
      if (artifact === 'active' || artifact === 'intent') {
        const crashed = await runChild(root, conversationId, EXPECTED_ID, 'intentDurable');
        expect(crashed.code).toBe(73);
        const stateRoot = join(root, 'pi-project-switch', conversationId);
        evidencePath = artifact === 'active'
          ? join(stateRoot, 'active.claim.json')
          : join(stateRoot, readdirSync(stateRoot).find((name) => name.endsWith('.intent.json'))!);
      } else {
        const result = await archivePiProjectSwitchPersistence({
          conversationId,
          expectedRuntimeSessionId: EXPECTED_ID,
        });
        if (result.status !== 'archived') throw new Error('unexpected result');
        const stateRoot = join(root, 'pi-project-switch', conversationId);
        const archiveRoot = join(root, 'pi-session-archives', conversationId);
        if (artifact === 'prepared') {
          evidencePath = join(stateRoot, readdirSync(stateRoot).find((name) => name.endsWith('.prepared.json'))!);
        } else if (artifact === 'retired') {
          evidencePath = join(stateRoot, readdirSync(stateRoot).find((name) => name.endsWith('.retired-claim.json'))!);
        } else if (artifact === 'archiveClaim') {
          evidencePath = join(archiveRoot, `.${result.receipt.rotationId}.archive-claim.json`);
        } else {
          evidencePath = join(archiveRoot, result.receipt.rotationId, '.archive-slot-claim.json');
        }
      }
      const foreignLink = join(root, `foreign-${artifact}-link`);
      linkSync(evidencePath, foreignLink);
      await expect(
        archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: EXPECTED_ID }),
      ).rejects.toBeInstanceOf(PiProjectSwitchStateError);
      expect(readFileSync(foreignLink)).toEqual(readFileSync(evidencePath));
    },
  );

  it('rejects a transient lock final with an unexplained hard link', async () => {
    writeSession(root, conversationId);
    const crashed = await runChild(root, conversationId, EXPECTED_ID, 'activeClaimDurable');
    expect(crashed.code).toBe(73);
    const final = join(root, 'pi-project-switch-locks', conversationId, 'publication.lock.json');
    const foreignLink = join(root, 'foreign-process-lock-link');
    linkSync(final, foreignLink);
    await expect(
      archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: EXPECTED_ID }),
    ).rejects.toBeInstanceOf(PiProjectSwitchStateError);
    expect(existsSync(foreignLink)).toBe(true);
  });

  it.each(['bothPresent', 'bothAbsent', 'payloadSymlink'])(
    'fails closed when recovery observes %s',
    async (kind) => {
      const source = writeSession(root, conversationId);
      const crashed = await runChild(root, conversationId, EXPECTED_ID, 'archiveClaimContainerDurable');
      expect(crashed.code).toBe(73);
      const archiveRoot = join(root, 'pi-session-archives', conversationId);
      const rotation = readdirSync(archiveRoot).find((name) => !name.startsWith('.'))!;
      const payload = join(archiveRoot, rotation, 'payload');
      if (kind === 'bothPresent') {
        mkdirSync(payload);
        writeFileSync(join(payload, 'foreign.jsonl'), 'foreign\n');
      } else if (kind === 'payloadSymlink') {
        symlinkSync(source.dir, payload);
      } else {
        renameSync(source.dir, join(root, 'displaced-source'));
      }
      await expect(
        archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: EXPECTED_ID }),
      ).rejects.toBeInstanceOf(PiProjectSwitchStateError);
      expect(lstatSync(kind === 'bothAbsent' ? join(root, 'displaced-source') : payload)).toBeDefined();
    },
  );

  it.each([
    'activeClaimTempFlushed',
    'activeClaimLinkedBeforeTempUnlink',
    'intentTempFlushed',
    'intentLinkedBeforeTempUnlink',
    'archiveClaimTempFlushed',
    'archiveClaimLinkedBeforeTempUnlink',
    'preparedTempFlushed',
    'preparedLinkedBeforeTempUnlink',
    'archiveContainerCreatedBeforeSlotClaim',
    'archiveSlotLinkedBeforeDirectoryFsync',
    'activeClaimDurable',
    'intentDurable',
    'archiveClaimContainerDurable',
    'sourceFinallyAttested',
    'cacheManagerDisposed',
    'renameAttempt',
    'renameCompletedBeforeParentFsync',
    'archiveVerified',
    'preparedDurable',
    'retiredClaimLinkedBeforeDirectoryFsync',
    'retiredClaimLinked',
    'activeClaimRemoved',
  ])('recovers after child-process death at %s', async (stage) => {
    writeSession(root, conversationId);
    const crashed = await runChild(root, conversationId, EXPECTED_ID, stage);
    expect(crashed.code).toBe(73);

    const recovered = await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });
    expect(['archived', 'adopted']).toContain(recovered.status);
  });

  it('rejects source byte mutation after awaited cache and manager disposal', async () => {
    const source = writeSession(root, conversationId);
    await expect(archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
      onStage(stage) {
        if (stage === 'cacheManagerDisposed') {
          writeFileSync(source.path, Buffer.concat([source.bytes, Buffer.from('{}\n')]));
        }
      },
    })).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_RACE' });
    expect(existsSync(source.dir)).toBe(true);
  });

  it('maps EXDEV without copying or removing the source', async () => {
    const source = writeSession(root, conversationId);
    await expect(archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
      onStage(stage) {
        if (stage === 'renameAttempt') {
          throw Object.assign(new Error('cross-device test boundary'), { code: 'EXDEV' });
        }
      },
    })).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_CROSS_DEVICE' });
    expect(readFileSync(source.path)).toEqual(source.bytes);
  });

  it('rejects replacement of the pi-sessions parent before rename', async () => {
    const source = writeSession(root, conversationId);
    const parent = join(root, 'pi-sessions');
    const displaced = join(root, 'pi-sessions-displaced');
    await expect(archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
      onStage(stage) {
        if (stage === 'cacheManagerDisposed') {
          renameSync(parent, displaced);
          mkdirSync(parent);
        }
      },
    })).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_RACE' });
    expect(readFileSync(join(displaced, conversationId, source.path.split('/').at(-1)!))).toEqual(source.bytes);
  });

  it('rejects an inventory entry added after disposal', async () => {
    const source = writeSession(root, conversationId);
    await expect(archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
      onStage(stage) {
        if (stage === 'cacheManagerDisposed') {
          writeFileSync(join(source.dir, 'foreign.jsonl'), sessionBytes(EXPECTED_ID));
        }
      },
    })).rejects.toBeInstanceOf(PiProjectSwitchStateError);
    expect(existsSync(join(source.dir, 'foreign.jsonl'))).toBe(true);
  });

  it.each(['directory', 'entry', 'removedEntry'])(
    'rejects a same-byte %s identity replacement after disposal',
    async (kind) => {
      const source = writeSession(root, conversationId);
      const displaced = `${source.dir}-displaced`;
      await expect(archivePiProjectSwitchPersistence({
        conversationId,
        expectedRuntimeSessionId: EXPECTED_ID,
        onStage(stage) {
          if (stage !== 'cacheManagerDisposed') return;
          if (kind === 'directory') {
            renameSync(source.dir, displaced);
            mkdirSync(source.dir);
            writeFileSync(join(source.dir, source.path.split('/').at(-1)!), source.bytes);
          } else if (kind === 'entry') {
            renameSync(source.path, `${source.path}.displaced`);
            writeFileSync(source.path, source.bytes);
            const seconds = 1_750_000_000;
            utimesSync(source.path, seconds, seconds);
          } else {
            renameSync(source.path, `${source.path}.displaced`);
          }
        },
      })).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_RACE' });
      expect(existsSync(kind === 'directory' ? displaced : `${source.path}.displaced`)).toBe(true);
    },
  );

  it('rejects replacement of the owned archive rotation before rename', async () => {
    writeSession(root, conversationId);
    let displaced = '';
    await expect(archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
      onStage(stage, details) {
        if (stage !== 'cacheManagerDisposed') return;
        const archiveRoot = join(root, 'pi-session-archives', conversationId);
        const rotation = join(archiveRoot, details.rotationId);
        displaced = `${rotation}-displaced`;
        renameSync(rotation, displaced);
        mkdirSync(rotation);
      },
    })).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_RACE' });
    expect(existsSync(displaced)).toBe(true);
  });

  it('revalidates the completed archive after the active claim is removed', async () => {
    writeSession(root, conversationId);
    await expect(archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
      onStage(stage) {
        if (stage !== 'activeClaimRemoved') return;
        const archiveRoot = join(root, 'pi-session-archives', conversationId);
        const rotation = readdirSync(archiveRoot).find((name) => !name.startsWith('.'))!;
        const payload = join(archiveRoot, rotation, 'payload');
        const jsonl = readdirSync(payload).find((name) => name.endsWith('.jsonl'))!;
        const bytes = readFileSync(join(payload, jsonl));
        writeFileSync(join(payload, jsonl), Buffer.concat([bytes, Buffer.from('{}\n')]));
      },
    })).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_STATE_CORRUPT' });
  });

  it.each([
    ['archiveVerified', { preparedExists: false, retiredExists: false, activeExists: true, activeNlink: 1n }],
    ['archiveSnapshotCompleted', { preparedExists: false, retiredExists: false, activeExists: true, activeNlink: 1n }],
    ['preparedDurable', { preparedExists: true, retiredExists: false, activeExists: true, activeNlink: 1n }],
    ['retiredClaimLinked', { preparedExists: true, retiredExists: true, activeExists: true, activeNlink: 2n }],
    ['activeClaimRemoved', { preparedExists: true, retiredExists: true, activeExists: false, activeNlink: null }],
    ['finalSnapshotCompleted', { preparedExists: true, retiredExists: true, activeExists: false, activeNlink: null }],
  ] as const)('rejects source recreation at %s before later durable transitions', async (stageToRecreate, expectedState) => {
    const source = writeSession(root, conversationId);
    const recreatedDir = join(root, 'pi-sessions', conversationId);
    const recreatedPath = join(recreatedDir, source.path.split('/').at(-1)!);

    await expect(archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
      onStage(stage) {
        if (stage !== stageToRecreate) return;
        mkdirSync(recreatedDir, { recursive: true });
        writeFileSync(recreatedPath, source.bytes);
      },
    })).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_RACE' });

    expect(readFileSync(recreatedPath)).toEqual(source.bytes);
    const currentState = readProjectSwitchState(root, conversationId);
    expect(currentState.preparedExists).toBe(expectedState.preparedExists);
    expect(currentState.retiredExists).toBe(expectedState.retiredExists);
    expect(currentState.activeExists).toBe(expectedState.activeExists);
    expect(currentState.activeStat?.nlink ?? null).toBe(expectedState.activeNlink);
  });

  it('fails closed when the pi-sessions parent is replaced inside final source-absence reads', async () => {
    writeSession(root, conversationId);
    const parent = join(root, 'pi-sessions');
    const displaced = join(root, 'pi-sessions-displaced-during-absence-check');
    let seamTriggered = false;
    globalThis.__orionProjectSwitchSourceAbsentSeam = () => {
      if (seamTriggered) return;
      seamTriggered = true;
      renameSync(parent, displaced);
      mkdirSync(parent);
    };
    await expect(archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
      onStage(stage) {
        if (stage !== 'archiveVerified') return;
      },
    })).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_RACE' });
    delete globalThis.__orionProjectSwitchSourceAbsentSeam;

    const currentState = readProjectSwitchState(root, conversationId);
    expect(currentState.preparedExists).toBe(false);
    expect(currentState.retiredExists).toBe(false);
    expect(currentState.activeExists).toBe(true);
    expect(currentState.activeStat?.nlink ?? null).toBe(1n);
    expect(existsSync(displaced)).toBe(true);
  });

  it('rejects source recreation after the adopted-path snapshot recheck', async () => {
    const source = writeSession(root, conversationId);
    const archived = await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });
    expect(['archived', 'adopted']).toContain(archived.status);

    const recreatedDir = join(root, 'pi-sessions', conversationId);
    const recreatedPath = join(recreatedDir, source.path.split('/').at(-1)!);
    await expect(archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
      onStage(stage) {
        if (stage !== 'adoptedSnapshotCompleted') return;
        mkdirSync(recreatedDir, { recursive: true });
        writeFileSync(recreatedPath, source.bytes);
      },
    })).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_RACE' });
    expect(readFileSync(recreatedPath)).toEqual(source.bytes);
  });

  it.each([
    ['archiveVerified', 'payload'],
    ['preparedDurable', 'archiveClaim'],
    ['preparedDurable', 'slotClaim'],
    ['preparedDurable', 'prepared'],
    ['retiredClaimLinked', 'retired'],
  ] as const)('rejects %s-stage mutation of %s evidence', async (stageToMutate, artifact) => {
    writeSession(root, conversationId);
    let mutatedPath = '';
    await expect(archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
      onStage(stage) {
        if (stage !== stageToMutate) return;
        const archiveRoot = join(root, 'pi-session-archives', conversationId);
        const rotation = readdirSync(archiveRoot).find((name) => !name.startsWith('.'))!;
        const stateRoot = join(root, 'pi-project-switch', conversationId);
        if (artifact === 'payload') {
          const payload = join(archiveRoot, rotation, 'payload');
          mutatedPath = join(payload, readdirSync(payload).find((name) => name.endsWith('.jsonl'))!);
        } else if (artifact === 'archiveClaim') {
          mutatedPath = join(archiveRoot, `.${rotation}.archive-claim.json`);
        } else if (artifact === 'slotClaim') {
          mutatedPath = join(archiveRoot, rotation, '.archive-slot-claim.json');
        } else if (artifact === 'prepared') {
          mutatedPath = join(stateRoot, readdirSync(stateRoot).find((name) => name.endsWith('.prepared.json'))!);
        } else {
          mutatedPath = join(stateRoot, readdirSync(stateRoot).find((name) => name.endsWith('.retired-claim.json'))!);
        }
        writeFileSync(mutatedPath, '{}\n');
      },
    })).rejects.toBeInstanceOf(PiProjectSwitchStateError);
    expect(readFileSync(mutatedPath, 'utf8')).toBe('{}\n');
  });

  it.each(['preparedDurable', 'retiredClaimLinked'] as const)(
    'fails closed when prepared receipt disappears at %s and recovers on retry',
    async (stageToDelete) => {
      writeSession(root, conversationId);
      await expect(archivePiProjectSwitchPersistence({
        conversationId,
        expectedRuntimeSessionId: EXPECTED_ID,
        onStage(stage) {
          if (stage !== stageToDelete) return;
          const stateRoot = join(root, 'pi-project-switch', conversationId);
          const preparedPath = join(
            stateRoot,
            readdirSync(stateRoot).find((name) => name.endsWith('.prepared.json'))!,
          );
          rmSync(preparedPath);
        },
      })).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_STATE_CORRUPT' });

      const recovered = await archivePiProjectSwitchPersistence({
        conversationId,
        expectedRuntimeSessionId: EXPECTED_ID,
      });
      expect(['archived', 'adopted']).toContain(recovered.status);
    },
  );

  it('keeps multiple completed rotations and adopts the latest exact operation', async () => {
    writeSession(root, conversationId);
    const first = await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });
    expect(first.status).toBe('archived');

    clearContext(conversationId);
    writeSession(root, conversationId, NEXT_ID);
    recordPiCompletedTurn({
      conversationId,
      requestId: 'request_2',
      runtimeSessionId: NEXT_ID,
      userContent: 'next project',
      assistantContent: 'ready',
    });
    await flushAll();
    const second = await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: NEXT_ID,
    });
    expect(second.status).toBe('archived');
    if (first.status !== 'archived' || second.status !== 'archived') throw new Error('unexpected result');
    expect(second.receipt.rotationId).not.toBe(first.receipt.rotationId);

    const stateNames = readdirSync(join(root, 'pi-project-switch', conversationId));
    const archiveNames = readdirSync(join(root, 'pi-session-archives', conversationId));
    expect(stateNames.filter((name) => name.endsWith('.prepared.json'))).toHaveLength(2);
    expect(archiveNames.filter((name) => !name.startsWith('.'))).toHaveLength(2);
    await expect(archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: NEXT_ID,
    })).resolves.toEqual({ status: 'adopted', receipt: second.receipt });
  });

  it('contains no forbidden deletion, copy fallback, or direct live-cache ownership', () => {
    const source = readFileSync(join(
      process.cwd(),
      'src-tauri/sidecar/engine/pi-project-switch-state.mjs',
    ), 'utf8');
    expect(source).not.toMatch(/\bdeleteSession\b|\bclearContext\b|\brmSync\b|\bcopyFile\w*\b|\btruncate\w*\b/);
    expect(source).not.toContain('pi-live-session-cache.mjs');
    expect(source).not.toMatch(/\bhasSessionFiles\b|\bprobePiSession\b|\blocatePiSession\b/);
  });

  it('converges two identical separate processes onto one immutable archive', async () => {
    writeSession(root, conversationId);
    const [left, right] = await Promise.all([
      runChild(root, conversationId, EXPECTED_ID),
      runChild(root, conversationId, EXPECTED_ID),
    ]);
    expect([left.code, right.code], `${left.stderr}\n${right.stderr}`).toEqual([0, 0]);
    const results = [left, right].map(({ stdout }) =>
      JSON.parse(stdout.trim().split('\n').find((line) => line.startsWith('RESULT:'))!.slice(7)),
    );
    expect(results.map((result) => result.status).sort()).toEqual(['adopted', 'archived']);
    expect(results[0].receipt).toEqual(results[1].receipt);
  });

  it('converges simultaneous child recovery from a stale final-only process lock', async () => {
    writeSession(root, conversationId);
    const crashed = await runChild(root, conversationId, EXPECTED_ID, 'activeClaimDurable');
    expect(crashed.code).toBe(73);

    const seamDir = join(root, 'lock-seam-final-only');
    const leftPromise = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage: 'acquireProcessLockBeforeStaleClaimRename',
        dir: seamDir,
      }),
    });
    const rightPromise = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage: 'acquireProcessLockBeforeStaleClaimRename',
        dir: seamDir,
      }),
    });
    await releaseStageBarrier(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 2);
    const [left, right] = await Promise.all([leftPromise, rightPromise]);

    expect([left.code, right.code], `${left.stderr}\n${right.stderr}`).toEqual([0, 0]);
    expect(`${left.stderr}\n${right.stderr}`).not.toContain('ENOENT');
    const results = [parseChildResult(left), parseChildResult(right)];
    expect(results.map((result) => result.status).sort()).toEqual(['adopted', 'archived']);
    expect(results[0].receipt).toEqual(results[1].receipt);
  });

  it('converges when a contender wins after the stale final is renamed for recovery', async () => {
    writeSession(root, conversationId);
    const crashed = await runChild(root, conversationId, EXPECTED_ID, 'activeClaimDurable');
    expect(crashed.code).toBe(73);

    const contenderSeamDir = join(root, 'lock-seam-contender-before-existing-read');
    const contenderPromise = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage: 'acquireProcessLockBeforeExistingFinalRead',
        dir: contenderSeamDir,
      }),
    });
    await waitForStageBarrierReady(
      contenderSeamDir,
      'acquireProcessLockBeforeExistingFinalRead',
      1,
    );

    const claimantSeamDir = join(root, 'lock-seam-after-stale-final-rename');
    const claimantPromise = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage: 'claimStaleProcessLockAfterStaleFinalRename',
        dir: claimantSeamDir,
      }),
    });
    await waitForStageBarrierReady(
      claimantSeamDir,
      'claimStaleProcessLockAfterStaleFinalRename',
      1,
    );

    writeFileSync(join(contenderSeamDir, 'acquireProcessLockBeforeExistingFinalRead.go'), 'go\n');
    const winner = await contenderPromise;
    expect(winner.code, winner.stderr).toBe(0);
    writeFileSync(join(claimantSeamDir, 'claimStaleProcessLockAfterStaleFinalRename.go'), 'go\n');
    const claimant = await claimantPromise;

    expect(claimant.code, claimant.stderr).toBe(0);
    const results = [parseChildResult(claimant), parseChildResult(winner)];
    expect(results.map((result) => result.status).sort()).toEqual(['adopted', 'archived']);
    expect(results[0].receipt).toEqual(results[1].receipt);
  });

  it.each([
    'pinLiveContenderProcessLockBeforeRead',
    'pinLiveContenderProcessLockBeforePin',
  ] as const)('converges when a contender advances at %s', async (stage) => {
    writeSession(root, conversationId);
    writeStaleProcessLock(root, conversationId);
    const createdBarrierDir = join(root, 'pin-bystander-created');
    const actionBarrierDir = join(root, 'pin-bystander-action');
    const bystander = spawnTempOwnerChild(root, conversationId, {
      token: 'pin-bystander-remove-token',
      action: 'remove_temp',
      createdBarrierDir,
      actionBarrierDir,
    });
    await releaseBarrier(createdBarrierDir, 1);
    await waitForPath(join(actionBarrierDir, `${bystander.child.pid}.ready`));

    const claimantSeamDir = join(root, 'lock-seam-before-contender-validation-pin');
    const claimantPromise = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage,
        dir: claimantSeamDir,
      }),
    });
    await waitForStageBarrierReady(claimantSeamDir, stage, 1);

    writeFileSync(join(actionBarrierDir, 'go'), 'go\n');
    const bystanderResult = await bystander.completed;
    expect(bystanderResult.code, bystanderResult.stderr).toBe(0);
    expect(existsSync(bystander.paths.temp)).toBe(false);
    writeFileSync(join(claimantSeamDir, `${stage}.go`), 'go\n');
    const claimant = await claimantPromise;

    expect(claimant.code, claimant.stderr).toBe(0);
    expect(parseChildResult(claimant).status).toBe('archived');
  });

  it('converges while a live contender is publishing its canonical temp', async () => {
    writeSession(root, conversationId);
    writeStaleProcessLock(root, conversationId);

    const publisherSeamDir = join(root, 'lock-seam-live-temp-publisher');
    const publisherPromise = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage: 'acquireProcessLockAfterTempOpened',
        dir: publisherSeamDir,
      }),
    });
    await waitForStageBarrierReady(publisherSeamDir, 'acquireProcessLockAfterTempOpened', 1);

    const claimantSignalDir = join(root, 'lock-signal-live-temp-observed');
    const claimantPromise = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        waitStages: [
          'acquireProcessLockBeforeExistingFinalRead',
          'claimStaleProcessLockBeforeInventoryPin',
          'pinLiveContenderProcessLockBeforeRead',
        ],
        signalStage: 'pinLiveContenderProcessLockObservedPublishing',
        dir: claimantSignalDir,
      }),
    });
    await waitForStageBarrierReady(
      claimantSignalDir,
      'acquireProcessLockBeforeExistingFinalRead',
      1,
    );
    writeFileSync(join(claimantSignalDir, 'acquireProcessLockBeforeExistingFinalRead.go'), 'go\n');
    await waitForStageBarrierReady(
      claimantSignalDir,
      'claimStaleProcessLockBeforeInventoryPin',
      1,
    );
    const publishingTemps = readdirSync(join(root, 'pi-project-switch-locks', conversationId))
      .filter((name) => name.endsWith('.tmp'))
      .map((name) => lstatSync(join(root, 'pi-project-switch-locks', conversationId, name), {
        bigint: true,
      }));
    expect(publishingTemps.some((stat) => stat.size === 0n)).toBe(true);
    writeFileSync(join(claimantSignalDir, 'claimStaleProcessLockBeforeInventoryPin.go'), 'go\n');
    await Promise.race([
      waitForStageBarrierReady(
        claimantSignalDir,
        'pinLiveContenderProcessLockBeforeRead',
        1,
      ),
      claimantPromise.then((output) => {
        writeFileSync(join(publisherSeamDir, 'acquireProcessLockAfterTempOpened.go'), 'go\n');
        throw new Error(`claimant exited before contender validation:\n${output.stderr}`);
      }),
    ]);
    writeFileSync(join(claimantSignalDir, 'pinLiveContenderProcessLockBeforeRead.go'), 'go\n');
    await Promise.race([
      waitForStageBarrierReady(
        claimantSignalDir,
        'pinLiveContenderProcessLockObservedPublishing',
        1,
      ),
      claimantPromise.then((output) => {
        writeFileSync(join(publisherSeamDir, 'acquireProcessLockAfterTempOpened.go'), 'go\n');
        throw new Error(`claimant exited before observing live publication:\n${output.stderr}`);
      }),
    ]);

    writeFileSync(join(publisherSeamDir, 'acquireProcessLockAfterTempOpened.go'), 'go\n');
    const [publisher, claimant] = await Promise.all([publisherPromise, claimantPromise]);
    expect([publisher.code, claimant.code], `${publisher.stderr}\n${claimant.stderr}`).toEqual([
      0,
      0,
    ]);
    const results = [parseChildResult(publisher), parseChildResult(claimant)];
    expect(results.map((result) => result.status).sort()).toEqual(['adopted', 'archived']);
    expect(results[0].receipt).toEqual(results[1].receipt);
  });

  it('cleans a valid contender temp after its owner exits during stale-lock recovery', async () => {
    writeSession(root, conversationId);
    writeStaleProcessLock(root, conversationId);

    const createdBarrierDir = join(root, 'lock-dead-contender-created');
    const actionBarrierDir = join(root, 'lock-dead-contender-action');
    const bystander = spawnTempOwnerChild(root, conversationId, {
      token: 'dead-during-stale-recovery',
      action: 'hold',
      createdBarrierDir,
      actionBarrierDir,
    });
    await releaseBarrier(createdBarrierDir, 1);
    await waitForPath(join(actionBarrierDir, `${bystander.child.pid}.ready`));

    const claimantSeamDir = join(root, 'lock-dead-contender-claimant');
    const claimantPromise = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage: 'claimStaleProcessLockBeforeInventoryPin',
        dir: claimantSeamDir,
      }),
    });
    await waitForStageBarrierReady(
      claimantSeamDir,
      'claimStaleProcessLockBeforeInventoryPin',
      1,
    );

    writeFileSync(join(actionBarrierDir, 'go'), 'go\n');
    const bystanderResult = await bystander.completed;
    expect(bystanderResult.code, bystanderResult.stderr).toBe(0);
    expect(existsSync(bystander.paths.temp)).toBe(true);
    writeFileSync(
      join(claimantSeamDir, 'claimStaleProcessLockBeforeInventoryPin.go'),
      'go\n',
    );

    const claimant = await claimantPromise;
    expect(claimant.code, claimant.stderr).toBe(0);
    expect(parseChildResult(claimant).status).toBe('archived');
    expect(existsSync(bystander.paths.temp)).toBe(false);
  });

  it('converges when a live contender completes its canonical temp after validation fails', async () => {
    writeSession(root, conversationId);
    writeStaleProcessLock(root, conversationId);

    const publisherSeamDir = join(root, 'lock-seam-live-temp-completer');
    const publisherPromise = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        waitStages: [
          'acquireProcessLockAfterTempOpened',
          'acquireProcessLockAfterTempFlushed',
        ],
        dir: publisherSeamDir,
      }),
    });
    await waitForStageBarrierReady(publisherSeamDir, 'acquireProcessLockAfterTempOpened', 1);

    const claimantSeamDir = join(root, 'lock-seam-live-temp-validation-transition');
    const claimantPromise = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        waitStages: ['pinLiveContenderProcessLockAfterReadFailure'],
        signalStage: 'pinLiveContenderProcessLockObservedPublishing',
        dir: claimantSeamDir,
      }),
    });
    await waitForStageBarrierReady(
      claimantSeamDir,
      'pinLiveContenderProcessLockAfterReadFailure',
      1,
    );

    writeFileSync(join(publisherSeamDir, 'acquireProcessLockAfterTempOpened.go'), 'go\n');
    await waitForStageBarrierReady(publisherSeamDir, 'acquireProcessLockAfterTempFlushed', 1);
    writeFileSync(
      join(claimantSeamDir, 'pinLiveContenderProcessLockAfterReadFailure.go'),
      'go\n',
    );
    await Promise.race([
      waitForStageBarrierReady(
        claimantSeamDir,
        'pinLiveContenderProcessLockObservedPublishing',
        1,
      ),
      claimantPromise.then((output) => {
        writeFileSync(join(publisherSeamDir, 'acquireProcessLockAfterTempFlushed.go'), 'go\n');
        throw new Error(`claimant exited before observing completed publication:\n${output.stderr}`);
      }),
    ]);

    writeFileSync(join(publisherSeamDir, 'acquireProcessLockAfterTempFlushed.go'), 'go\n');
    const [publisher, claimant] = await Promise.all([publisherPromise, claimantPromise]);
    expect([publisher.code, claimant.code], `${publisher.stderr}\n${claimant.stderr}`).toEqual([
      0,
      0,
    ]);
    const results = [parseChildResult(publisher), parseChildResult(claimant)];
    expect(results.map((result) => result.status).sort()).toEqual(['adopted', 'archived']);
    expect(results[0].receipt).toEqual(results[1].receipt);
  });

  it('keeps a persistent malformed live contender temp fail-closed', async () => {
    writeSession(root, conversationId);
    const stale = writeStaleProcessLock(root, conversationId);
    const contender = processLockPaths(
      root,
      conversationId,
      process.pid,
      'malformed-live-contender',
    );
    writeFileSync(contender.temp, '{not-json\n');
    const finalBefore = snapshotFileIdentity(stale.final);
    const contenderBefore = snapshotFileIdentity(contender.temp);

    const failed = await runChild(root, conversationId, EXPECTED_ID);

    expect(failed.code, failed.stderr).toBe(2);
    expect(lastStderrLine(failed)).toContain('PI_PROJECT_SWITCH_STATE_CORRUPT');
    expectFileIdentityUnchanged(stale.final, finalBefore);
    expectFileIdentityUnchanged(contender.temp, contenderBefore);
  });

  it('keeps an externally hard-linked live contender temp fail-closed', async () => {
    writeSession(root, conversationId);
    const stale = writeStaleProcessLock(root, conversationId);
    const contenderToken = 'externally-linked-live-contender';
    const contender = processLockPaths(root, conversationId, process.pid, contenderToken);
    writeFileSync(contender.temp, processLockBytes(process.pid, contenderToken));
    const foreignLink = join(root, 'foreign-live-contender-link');
    linkSync(contender.temp, foreignLink);
    const finalBefore = snapshotFileIdentity(stale.final);
    const contenderBefore = snapshotFileIdentity(contender.temp);
    const foreignBefore = snapshotFileIdentity(foreignLink);

    const failed = await runChild(root, conversationId, EXPECTED_ID);

    expect(failed.code, failed.stderr).toBe(2);
    expect(lastStderrLine(failed)).toContain('PI_PROJECT_SWITCH_STATE_CORRUPT');
    expectFileIdentityUnchanged(stale.final, finalBefore);
    expectFileIdentityUnchanged(contender.temp, contenderBefore);
    expectFileIdentityUnchanged(foreignLink, foreignBefore);
  });

  it('keeps an externally hard-linked dead contender temp fail-closed before acquisition', async () => {
    writeSession(root, conversationId);
    const seamDir = join(root, 'lock-seam-dead-externally-linked-contender');
    const operation = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage: 'acquireProcessLockAfterTempFlushed',
        dir: seamDir,
      }),
    });
    await waitForStageBarrierReady(seamDir, 'acquireProcessLockAfterTempFlushed', 1);

    const contenderPid = 999_999;
    const contenderToken = 'externally-linked-dead-contender';
    const contender = processLockPaths(
      root,
      conversationId,
      contenderPid,
      contenderToken,
    );
    writeFileSync(contender.temp, processLockBytes(contenderPid, contenderToken));
    const foreignLink = join(root, 'foreign-dead-contender-link');
    linkSync(contender.temp, foreignLink);
    const contenderBefore = snapshotFileIdentity(contender.temp);
    const foreignBefore = snapshotFileIdentity(foreignLink);
    writeFileSync(join(seamDir, 'acquireProcessLockAfterTempFlushed.go'), 'go\n');

    const failed = await operation;
    expect(failed.code, failed.stderr).toBe(2);
    expect(lastStderrLine(failed)).toContain('PI_PROJECT_SWITCH_STATE_CORRUPT');
    expect(existsSync(contender.final)).toBe(false);
    expectFileIdentityUnchanged(contender.temp, contenderBefore);
    expectFileIdentityUnchanged(foreignLink, foreignBefore);
  });

  it('rolls back its proven final when an unknown sibling appears after link', async () => {
    writeSession(root, conversationId);
    const seamDir = join(root, 'lock-seam-unknown-sibling-after-link');
    const operation = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage: 'acquireProcessLockAfterFinalLinked',
        dir: seamDir,
      }),
    });
    await waitForStageBarrierReady(seamDir, 'acquireProcessLockAfterFinalLinked', 1);

    const lockDir = join(root, 'pi-project-switch-locks', conversationId);
    const unexpected = join(lockDir, 'unexpected-sibling');
    writeFileSync(unexpected, 'preserve\n');
    const unexpectedBefore = snapshotFileIdentity(unexpected);
    writeFileSync(join(seamDir, 'acquireProcessLockAfterFinalLinked.go'), 'go\n');
    const failed = await operation;

    expect(failed.code, failed.stderr).toBe(2);
    expect(lastStderrLine(failed)).toContain('PI_PROJECT_SWITCH_STATE_CORRUPT');
    expect(existsSync(join(lockDir, 'publication.lock.json'))).toBe(false);
    expectFileIdentityUnchanged(unexpected, unexpectedBefore);
  });

  it.each(['unknown', 'malformedTemp'] as const)(
    'fails closed when a winner disappears with a concurrent %s sibling',
    async (kind) => {
      writeSession(root, conversationId);
      const stale = writeStaleProcessLock(root, conversationId);
      const loserSeamDir = join(root, `lock-seam-mixed-sibling-${kind}`);
      const loserPromise = runChild(root, conversationId, EXPECTED_ID, null, {
        ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
          stage: 'claimStaleProcessLockBeforeInventoryPin',
          dir: loserSeamDir,
        }),
      });
      await waitForStageBarrierReady(
        loserSeamDir,
        'claimStaleProcessLockBeforeInventoryPin',
        1,
      );

      const winner = await runChild(root, conversationId, EXPECTED_ID);
      expect(winner.code, winner.stderr).toBe(0);
      const sibling = kind === 'unknown'
        ? join(stale.lockDir, 'unexpected-sibling')
        : processLockPaths(
            root,
            conversationId,
            process.pid,
            'malformed-mixed-sibling',
          ).temp;
      writeFileSync(sibling, kind === 'unknown' ? 'preserve\n' : '{not-json\n');
      const siblingBefore = snapshotFileIdentity(sibling);
      writeFileSync(
        join(loserSeamDir, 'claimStaleProcessLockBeforeInventoryPin.go'),
        'go\n',
      );
      const loser = await loserPromise;

      expect(loser.code, loser.stderr).toBe(2);
      expect(lastStderrLine(loser)).toContain('PI_PROJECT_SWITCH_STATE_CORRUPT');
      expect(existsSync(stale.final)).toBe(false);
      expectFileIdentityUnchanged(sibling, siblingBefore);
    },
  );

  it('does not let a stale final-only loser steal the winner replacement live lock', async () => {
    writeSession(root, conversationId);
    const crashed = await runChild(root, conversationId, EXPECTED_ID, 'activeClaimDurable');
    expect(crashed.code).toBe(73);
    const stale = processLockPaths(root, conversationId);
    const staleBytes = readFileSync(stale.final);

    const loserStartDir = join(root, 'lock-start-directed-loser-final-only');
    const loserSeamDir = join(root, 'lock-seam-directed-loser-final-only');
    const loserPromise = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_START_BARRIER_DIR: loserStartDir,
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        dir: loserSeamDir,
        waitStages: ['acquireProcessLockObservedLiveReplacement'],
      }),
    });

    const winnerSeamDir = join(root, 'lock-seam-directed-winner-final-only');
    const winnerPromise = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage: 'releaseProcessLockBeforeFinalUnlink',
        dir: winnerSeamDir,
      }),
    });
    await waitForStageBarrierReady(winnerSeamDir, 'releaseProcessLockBeforeFinalUnlink', 1);
    await releaseBarrier(loserStartDir, 1);
    await Promise.race([
      waitForStageBarrierReady(
        loserSeamDir,
        'acquireProcessLockObservedLiveReplacement',
        1,
      ),
      loserPromise.then((output) => {
        throw new Error(
          `loser exited before observing the live replacement lock:\ncode=${output.code}\n${output.stderr}`,
        );
      }),
    ]);

    const liveBeforeRelease = readFileSync(stale.final);
    const liveStatBeforeRelease = lstatSync(stale.final, { bigint: true });
    expect(liveBeforeRelease).not.toEqual(staleBytes);
    expect(liveStatBeforeRelease.nlink).toBe(1n);

    const liveSecondRead = readFileSync(stale.final);
    const liveSecondStat = lstatSync(stale.final, { bigint: true });
    expect(liveSecondRead).toEqual(liveBeforeRelease);
    expect(liveSecondStat.dev).toBe(liveStatBeforeRelease.dev);
    expect(liveSecondStat.ino).toBe(liveStatBeforeRelease.ino);

    writeFileSync(join(loserSeamDir, 'acquireProcessLockObservedLiveReplacement.go'), 'go\n');
    writeFileSync(join(winnerSeamDir, 'releaseProcessLockBeforeFinalUnlink.go'), 'go\n');

    const [loser, winner] = await Promise.all([loserPromise, winnerPromise]);
    expect([loser.code, winner.code], `${loser.stderr}\n${winner.stderr}`).toEqual([0, 0]);
    expect(`${loser.stderr}\n${winner.stderr}`).not.toContain('PI_PROJECT_SWITCH_RACE');
    const results = [parseChildResult(loser), parseChildResult(winner)];
    expect(results.map((result) => result.status).sort()).toEqual(['adopted', 'archived']);
    expect(results[0].receipt).toEqual(results[1].receipt);
  });

  it('converges simultaneous child recovery from a stale temp/final hard-link process lock', async () => {
    writeSession(root, conversationId);
    writeStaleProcessLock(root, conversationId, { withTempLink: true });

    const seamDir = join(root, 'lock-seam-temp-final');
    const leftPromise = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage: 'acquireProcessLockBeforeStaleClaimRename',
        dir: seamDir,
      }),
    });
    const rightPromise = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage: 'acquireProcessLockBeforeStaleClaimRename',
        dir: seamDir,
      }),
    });
    await releaseStageBarrier(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 2);
    const [left, right] = await Promise.all([leftPromise, rightPromise]);

    expect([left.code, right.code], `${left.stderr}\n${right.stderr}`).toEqual([0, 0]);
    expect(`${left.stderr}\n${right.stderr}`).not.toContain('ENOENT');
    const results = [parseChildResult(left), parseChildResult(right)];
    expect(results.map((result) => result.status).sort()).toEqual(['adopted', 'archived']);
    expect(results[0].receipt).toEqual(results[1].receipt);
  });

  it('restarts simultaneous stale hard-link recovery after the pinned directory baseline changes', async () => {
    writeSession(root, conversationId);
    const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });

    const seamDir = join(root, 'lock-seam-temp-final-directory-rebaseline');
    const childEnv = {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage: 'acquireProcessLockBeforeStaleClaimRename',
        dir: seamDir,
      }),
    };
    const leftPromise = runChild(root, conversationId, EXPECTED_ID, null, childEnv);
    const rightPromise = runChild(root, conversationId, EXPECTED_ID, null, childEnv);

    await waitForStageBarrierReady(
      seamDir,
      'acquireProcessLockBeforeStaleClaimRename',
      2,
    );
    utimesSync(stale.lockDir, new Date(1_000), new Date(1_000));
    writeFileSync(
      join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'),
      'go\n',
    );

    const [left, right] = await Promise.all([leftPromise, rightPromise]);
    expect([left.code, right.code], `${left.stderr}\n${right.stderr}`).toEqual([0, 0]);
    const results = [parseChildResult(left), parseChildResult(right)];
    expect(results.map((result) => result.status).sort()).toEqual(['adopted', 'archived']);
    expect(results[0].receipt).toEqual(results[1].receipt);
  });

  it('restarts simultaneous stale final-only recovery after the pinned directory baseline changes', async () => {
    writeSession(root, conversationId);
    const stale = writeStaleProcessLock(root, conversationId);

    const seamDir = join(root, 'lock-seam-final-only-directory-rebaseline');
    const childEnv = {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage: 'acquireProcessLockBeforeStaleClaimRename',
        dir: seamDir,
      }),
    };
    const leftPromise = runChild(root, conversationId, EXPECTED_ID, null, childEnv);
    const rightPromise = runChild(root, conversationId, EXPECTED_ID, null, childEnv);

    await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 2);
    const contenderPid = process.pid;
    const contenderToken = 'live-final-only-rebaseline-contender';
    const contender = processLockPaths(root, conversationId, contenderPid, contenderToken);
    writeFileSync(contender.temp, processLockBytes(contenderPid, contenderToken));
    const contenderBefore = snapshotFileIdentity(contender.temp);
    writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');

    const [left, right] = await Promise.all([leftPromise, rightPromise]);
    expect([left.code, right.code], `${left.stderr}\n${right.stderr}`).toEqual([0, 0]);
    const results = [parseChildResult(left), parseChildResult(right)];
    expect(results.map((result) => result.status).sort()).toEqual(['adopted', 'archived']);
    expect(results[0].receipt).toEqual(results[1].receipt);
    expectFileIdentityUnchanged(contender.temp, contenderBefore);
  });

  it('restarts final-only rebaseline when a winner removes the stale final before reread', async () => {
    writeSession(root, conversationId);
    writeStaleProcessLock(root, conversationId);

    const loserSeamDir = join(root, 'lock-seam-final-only-rebaseline-reread-loser');
    const loserPromise = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        waitStages: [
          'acquireProcessLockBeforeStaleClaimRename',
          'canRebaselineRetainedFinalOnlyBeforeFinalRead',
        ],
        dir: loserSeamDir,
      }),
    });
    const winnerSeamDir = join(root, 'lock-seam-final-only-rebaseline-reread-winner');
    const winnerPromise = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        waitStages: [
          'acquireProcessLockBeforeStaleClaimRename',
          'claimStaleProcessLockAfterStaleFinalRename',
        ],
        dir: winnerSeamDir,
      }),
    });
    await waitForStageBarrierReady(
      loserSeamDir,
      'acquireProcessLockBeforeStaleClaimRename',
      1,
    );
    await waitForStageBarrierReady(
      winnerSeamDir,
      'acquireProcessLockBeforeStaleClaimRename',
      1,
    );

    const contenderToken = 'live-final-only-reread-contender';
    const contender = processLockPaths(root, conversationId, process.pid, contenderToken);
    writeFileSync(contender.temp, processLockBytes(process.pid, contenderToken));
    const contenderBefore = snapshotFileIdentity(contender.temp);
    writeFileSync(join(loserSeamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
    writeFileSync(join(winnerSeamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');

    await waitForStageBarrierReady(
      loserSeamDir,
      'canRebaselineRetainedFinalOnlyBeforeFinalRead',
      1,
    );
    await waitForStageBarrierReady(
      winnerSeamDir,
      'claimStaleProcessLockAfterStaleFinalRename',
      1,
    );
    writeFileSync(
      join(loserSeamDir, 'canRebaselineRetainedFinalOnlyBeforeFinalRead.go'),
      'go\n',
    );
    writeFileSync(
      join(winnerSeamDir, 'claimStaleProcessLockAfterStaleFinalRename.go'),
      'go\n',
    );

    const [loser, winner] = await Promise.all([loserPromise, winnerPromise]);
    expect([loser.code, winner.code], `${loser.stderr}\n${winner.stderr}`).toEqual([0, 0]);
    const results = [parseChildResult(loser), parseChildResult(winner)];
    expect(results.map((result) => result.status).sort()).toEqual(['adopted', 'archived']);
    expect(results[0].receipt).toEqual(results[1].receipt);
    expectFileIdentityUnchanged(contender.temp, contenderBefore);
  });

  it('restarts final-only rebaseline when a linked contender temp collapses after read', async () => {
    writeSession(root, conversationId);
    writeStaleProcessLock(root, conversationId);

    const loserSeamDir = join(root, 'lock-seam-linked-contender-collapse-loser');
    const loserPromise = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        waitStages: [
          'acquireProcessLockBeforeStaleClaimRename',
          'pinLiveContenderProcessLockBeforeRead',
          'pinLiveContenderProcessLockAfterLinkedRead',
        ],
        dir: loserSeamDir,
      }),
    });
    await waitForStageBarrierReady(
      loserSeamDir,
      'acquireProcessLockBeforeStaleClaimRename',
      1,
    );

    const winnerSeamDir = join(root, 'lock-seam-linked-contender-collapse-winner');
    const winnerPromise = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        waitStages: [
          'acquireProcessLockBeforeStaleClaimRename',
          'acquireProcessLockAfterFinalLinked',
        ],
        dir: winnerSeamDir,
      }),
    });
    await waitForStageBarrierReady(
      winnerSeamDir,
      'acquireProcessLockBeforeStaleClaimRename',
      1,
    );

    writeFileSync(join(loserSeamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
    await waitForStageBarrierReady(
      loserSeamDir,
      'pinLiveContenderProcessLockBeforeRead',
      1,
    );
    writeFileSync(join(winnerSeamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
    await waitForStageBarrierReady(winnerSeamDir, 'acquireProcessLockAfterFinalLinked', 1);

    writeFileSync(join(loserSeamDir, 'pinLiveContenderProcessLockBeforeRead.go'), 'go\n');
    await waitForStageBarrierReady(
      loserSeamDir,
      'pinLiveContenderProcessLockAfterLinkedRead',
      1,
    );
    writeFileSync(join(winnerSeamDir, 'acquireProcessLockAfterFinalLinked.go'), 'go\n');
    const winner = await winnerPromise;
    expect(winner.code, winner.stderr).toBe(0);
    writeFileSync(join(loserSeamDir, 'pinLiveContenderProcessLockAfterLinkedRead.go'), 'go\n');
    const loser = await loserPromise;

    expect(loser.code, loser.stderr).toBe(0);
    const results = [parseChildResult(loser), parseChildResult(winner)];
    expect(results.map((result) => result.status).sort()).toEqual(['adopted', 'archived']);
    expect(results[0].receipt).toEqual(results[1].receipt);
  });

  it('keeps metadata-only final-only directory drift fail-closed', async () => {
    writeSession(root, conversationId);
    const stale = writeStaleProcessLock(root, conversationId);
    const finalBefore = snapshotFileIdentity(stale.final);
    const seamDir = join(root, 'lock-seam-final-only-metadata-drift');
    const operation = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage: 'acquireProcessLockBeforeStaleClaimRename',
        dir: seamDir,
      }),
    });

    await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
    utimesSync(stale.lockDir, new Date(1_000), new Date(1_000));
    writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');

    const failed = await operation;
    expect(failed.code, failed.stderr).toBe(2);
    expect(lastStderrLine(failed)).toContain('PI_PROJECT_SWITCH_RACE');
    expectFileIdentityUnchanged(stale.final, finalBefore);
  });

  it('fails closed when a pinned contender temp is replaced before stale-claim rename', async () => {
    writeSession(root, conversationId);
    const stale = writeStaleProcessLock(root, conversationId);
    const finalBefore = snapshotFileIdentity(stale.final);
    const contender = processLockPaths(
      root,
      conversationId,
      process.pid,
      'pinned-contender-replacement',
    );
    writeFileSync(contender.temp, processLockBytes(process.pid, 'pinned-contender-replacement'));

    const seamDir = join(root, 'lock-seam-pinned-contender-replacement');
    const operation = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        dir: seamDir,
        waitStages: [
          'acquireProcessLockBeforeStaleClaimRename',
          'claimStaleProcessLockAfterContenderTempsPinned',
        ],
      }),
    });
    await waitForStageBarrierReady(seamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
    writeFileSync(join(seamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
    await waitForStageBarrierReady(seamDir, 'claimStaleProcessLockAfterContenderTempsPinned', 1);

    rmSync(contender.temp);
    writeFileSync(contender.temp, 'not-json\n');
    const replacement = snapshotFileIdentity(contender.temp);
    writeFileSync(join(seamDir, 'claimStaleProcessLockAfterContenderTempsPinned.go'), 'go\n');

    const failed = await operation;
    expect(failed.code, failed.stderr).toBe(2);
    expect(lastStderrLine(failed)).toContain('PI_PROJECT_SWITCH_RACE');
    expectFileIdentityUnchanged(stale.final, finalBefore);
    expectFileIdentityUnchanged(contender.temp, replacement);
  });

  it('restarts stale final-only recovery when a live contender appears after pinning', async () => {
    writeSession(root, conversationId);
    writeStaleProcessLock(root, conversationId);

    const seamDir = join(root, 'lock-seam-contender-after-pinning');
    const operation = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage: 'claimStaleProcessLockAfterContenderTempsPinned',
        dir: seamDir,
      }),
    });
    await waitForStageBarrierReady(
      seamDir,
      'claimStaleProcessLockAfterContenderTempsPinned',
      1,
    );

    const contenderToken = 'live-contender-after-pinning';
    const contender = processLockPaths(root, conversationId, process.pid, contenderToken);
    writeFileSync(contender.temp, processLockBytes(process.pid, contenderToken));
    const contenderBefore = snapshotFileIdentity(contender.temp);
    writeFileSync(join(seamDir, 'claimStaleProcessLockAfterContenderTempsPinned.go'), 'go\n');

    const result = await operation;
    expect(result.code, result.stderr).toBe(0);
    expect(parseChildResult(result).status).toBe('archived');
    expectFileIdentityUnchanged(contender.temp, contenderBefore);
  });

  it('restarts stale final-only recovery after a winner fully releases before inventory pin', async () => {
    writeSession(root, conversationId);
    writeStaleProcessLock(root, conversationId);

    const loserSeamDir = join(root, 'lock-seam-winner-released-before-inventory-pin');
    const loserPromise = runChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage: 'claimStaleProcessLockBeforeInventoryPin',
        dir: loserSeamDir,
      }),
    });
    await waitForStageBarrierReady(
      loserSeamDir,
      'claimStaleProcessLockBeforeInventoryPin',
      1,
    );

    const winner = await runChild(root, conversationId, EXPECTED_ID);
    expect(winner.code, winner.stderr).toBe(0);
    writeFileSync(
      join(loserSeamDir, 'claimStaleProcessLockBeforeInventoryPin.go'),
      'go\n',
    );
    const loser = await loserPromise;

    expect(loser.code, loser.stderr).toBe(0);
    const results = [parseChildResult(loser), parseChildResult(winner)];
    expect(results.map((result) => result.status).sort()).toEqual(['adopted', 'archived']);
    expect(results[0].receipt).toEqual(results[1].receipt);
  });

  it('converges stale-final acquisition read observation when a winner replaces the family before the outer existing-final read', async () => {
    writeSession(root, conversationId);
    const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });

    const loserSeamDir = join(root, 'lock-acquire-read-loser');
    const loser = spawnChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        dir: loserSeamDir,
        waitStages: ['acquireProcessLockAfterLinkedExistingObserved'],
      }),
    });

    await waitForStageBarrierReady(loserSeamDir, 'acquireProcessLockAfterLinkedExistingObserved', 1);

    const winnerSeamDir = join(root, 'lock-acquire-read-winner');
    const winner = spawnChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage: 'releaseProcessLockBeforeFinalUnlink',
        dir: winnerSeamDir,
      }),
    });
    await waitForStageBarrierReady(winnerSeamDir, 'releaseProcessLockBeforeFinalUnlink', 1);

    expect(existsSync(stale.temp)).toBe(false);
    expect(existsSync(processLockPaths(root, conversationId, stale.pid, stale.ownerToken).tombstone)).toBe(false);
    expect(readFileSync(stale.final)).not.toEqual(stale.bytes);

    writeFileSync(join(loserSeamDir, 'acquireProcessLockAfterLinkedExistingObserved.go'), 'go\n');
    writeFileSync(join(winnerSeamDir, 'releaseProcessLockBeforeFinalUnlink.go'), 'go\n');

    const [winnerDone, loserDone] = await Promise.all([winner.completed, loser.completed]);
    expect(winnerDone.code, winnerDone.stderr).toBe(0);
    expect(loserDone.code, loserDone.stderr).toBe(0);
    const statuses = [parseChildResult(winnerDone).status, parseChildResult(loserDone).status].sort();
    expect(statuses).toEqual(['adopted', 'archived']);
  });

  it('converges stale-final acquisition observation when the linked final collapses to a safe singleton before the replacement final read', async () => {
    writeSession(root, conversationId);
    await expectAcquireReadSameInodeSingletonFinalConverges(root, conversationId, EXPECTED_ID);
  });

  it('fails closed on a same-inode singleton final with mutated bytes before the replacement final read and preserves its bytes/inode', async () => {
    writeSession(root, conversationId);
    await expectAcquireReadSameInodeReject(
      root,
      conversationId,
      EXPECTED_ID,
      'process-lock replacement topology is invalid',
      ({ stale }) => {
        writeFileSync(stale.final, processLockBytes(process.pid, 'mutated-same-inode-singleton-final-token'));
        return [{
          path: stale.final,
          bytes: readFileSync(stale.final),
          stat: lstatSync(stale.final, { bigint: true }),
        }];
      },
    );
  });

  it('fails closed on a same-inode retained claim after the linked final collapses and preserves both final and claim evidence', async () => {
    writeSession(root, conversationId);
    await expectAcquireReadSameInodeReject(
      root,
      conversationId,
      EXPECTED_ID,
      'process-lock replacement topology is invalid',
      ({ stale, claim }) => {
        linkSync(stale.final, claim.tombstone);
        return [
          {
            path: stale.final,
            bytes: readFileSync(stale.final),
            stat: lstatSync(stale.final, { bigint: true }),
          },
          {
            path: claim.tombstone,
            bytes: readFileSync(claim.tombstone),
            stat: lstatSync(claim.tombstone, { bigint: true }),
          },
        ];
      },
    );
  });

  it('fails closed on a malformed replacement final before the outer existing-final read and preserves its bytes/inode', async () => {
    writeSession(root, conversationId);
    await expectAcquireReadObservedReplacementReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
        rmSync(stale.temp);
        rmSync(stale.final);
        writeFileSync(stale.final, Buffer.from('not-json\n'));
        return [{
          path: stale.final,
          bytes: readFileSync(stale.final),
          stat: lstatSync(stale.final, { bigint: true }),
        }];
      },
    );
  });

  it('fails closed on a dead replacement final before the outer existing-final read and preserves its bytes/inode', async () => {
    writeSession(root, conversationId);
    await expectAcquireReadObservedReplacementReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
        rmSync(stale.temp);
        rmSync(stale.final);
        writeFileSync(stale.final, processLockBytes(999_996, 'dead-acquire-read-replacement-token'));
        return [{
          path: stale.final,
          bytes: readFileSync(stale.final),
          stat: lstatSync(stale.final, { bigint: true }),
        }];
      },
    );
  });

  it('fails closed on a same-owner live replacement before the outer existing-final read and preserves its bytes/inode', async () => {
    writeSession(root, conversationId);
    await expectAcquireReadObservedReplacementReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
        rmSync(stale.temp);
        rmSync(stale.final);
        writeFileSync(stale.final, processLockBytes(process.pid, stale.ownerToken));
        return [{
          path: stale.final,
          bytes: readFileSync(stale.final),
          stat: lstatSync(stale.final, { bigint: true }),
        }];
      },
    );
  });

  it('converges stale-final acquisition topology validation when a winner replaces the family before the outer linked-temp topology read', async () => {
    writeSession(root, conversationId);
    const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });

    const loserSeamDir = join(root, 'lock-acquire-topology-loser');
    const loser = spawnChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        dir: loserSeamDir,
        waitStages: ['acquireProcessLockBeforeExistingFinalTopologyValidation'],
      }),
    });

    await waitForStageBarrierReady(loserSeamDir, 'acquireProcessLockBeforeExistingFinalTopologyValidation', 1);

    const winnerSeamDir = join(root, 'lock-acquire-topology-winner');
    const winner = spawnChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage: 'releaseProcessLockBeforeFinalUnlink',
        dir: winnerSeamDir,
      }),
    });
    await waitForStageBarrierReady(winnerSeamDir, 'releaseProcessLockBeforeFinalUnlink', 1);

    expect(existsSync(stale.temp)).toBe(false);
    expect(existsSync(processLockPaths(root, conversationId, stale.pid, stale.ownerToken).tombstone)).toBe(false);
    expect(readFileSync(stale.final)).not.toEqual(stale.bytes);

    writeFileSync(join(loserSeamDir, 'acquireProcessLockBeforeExistingFinalTopologyValidation.go'), 'go\n');
    writeFileSync(join(winnerSeamDir, 'releaseProcessLockBeforeFinalUnlink.go'), 'go\n');

    const [winnerDone, loserDone] = await Promise.all([winner.completed, loser.completed]);
    expect(winnerDone.code, winnerDone.stderr).toBe(0);
    expect(loserDone.code, loserDone.stderr).toBe(0);
    const statuses = [parseChildResult(winnerDone).status, parseChildResult(loserDone).status].sort();
    expect(statuses).toEqual(['adopted', 'archived']);
  });

  it('fails closed on a malformed replacement final before the outer linked-temp topology read and preserves its bytes/inode', async () => {
    writeSession(root, conversationId);
    await expectAcquireTopologyObservedReplacementReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
        rmSync(stale.temp);
        rmSync(stale.final);
        writeFileSync(stale.final, Buffer.from('not-json\n'));
        return [{
          path: stale.final,
          bytes: readFileSync(stale.final),
          stat: lstatSync(stale.final, { bigint: true }),
        }];
      },
    );
  });

  it('fails closed when the old temp remains beside a foreign live replacement before the outer linked-temp topology read and preserves both bytes/inodes', async () => {
    writeSession(root, conversationId);
    await expectAcquireTopologyObservedReplacementReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
        rmSync(stale.final);
        writeFileSync(stale.final, processLockBytes(process.pid, 'foreign-live-acquire-topology-token'));
        return [
          {
            path: stale.temp,
            bytes: readFileSync(stale.temp),
            stat: lstatSync(stale.temp, { bigint: true }),
          },
          {
            path: stale.final,
            bytes: readFileSync(stale.final),
            stat: lstatSync(stale.final, { bigint: true }),
          },
        ];
      },
    );
  });

  it('converges hard-link stale-final claim observation when a winner replaces the family before the stale-final read', async () => {
    writeSession(root, conversationId);
    const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });

    const loserSeamDir = join(root, 'lock-claim-final-observed-loser');
    const loser = spawnChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        dir: loserSeamDir,
        waitStages: [
          'acquireProcessLockBeforeStaleClaimRename',
          'claimStaleProcessLockAfterExactFinalObserved',
        ],
        signalStages: ['acquireProcessLockObservedMissingOrReplacement'],
      }),
    });

    await waitForStageBarrierReady(loserSeamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
    writeFileSync(join(loserSeamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
    await waitForStageBarrierReady(loserSeamDir, 'claimStaleProcessLockAfterExactFinalObserved', 1);

    const winnerSeamDir = join(root, 'lock-claim-final-observed-winner');
    const winner = spawnChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage: 'releaseProcessLockBeforeFinalUnlink',
        dir: winnerSeamDir,
      }),
    });
    await waitForStageBarrierReady(winnerSeamDir, 'releaseProcessLockBeforeFinalUnlink', 1);

    expect(existsSync(stale.temp)).toBe(false);
    expect(existsSync(processLockPaths(root, conversationId, stale.pid, stale.ownerToken).tombstone)).toBe(false);
    expect(readFileSync(stale.final)).not.toEqual(stale.bytes);

    writeFileSync(join(loserSeamDir, 'claimStaleProcessLockAfterExactFinalObserved.go'), 'go\n');
    await waitForStageBarrierReady(loserSeamDir, 'acquireProcessLockObservedMissingOrReplacement', 1);
    writeFileSync(join(winnerSeamDir, 'releaseProcessLockBeforeFinalUnlink.go'), 'go\n');

    const [winnerDone, loserDone] = await Promise.all([winner.completed, loser.completed]);
    expect(winnerDone.code, winnerDone.stderr).toBe(0);
    expect(loserDone.code, loserDone.stderr).toBe(0);
    const statuses = [parseChildResult(winnerDone).status, parseChildResult(loserDone).status].sort();
    expect(statuses).toEqual(['adopted', 'archived']);
  });

  it('converges hard-link stale-final topology validation when a winner replaces the family before final topology validation', async () => {
    writeSession(root, conversationId);
    const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });

    const loserSeamDir = join(root, 'lock-claim-topology-loser');
    const loser = spawnChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        dir: loserSeamDir,
        waitStages: [
          'acquireProcessLockBeforeStaleClaimRename',
          'claimStaleProcessLockBeforeFinalTopologyValidation',
        ],
        signalStages: ['acquireProcessLockObservedMissingOrReplacement'],
      }),
    });

    await waitForStageBarrierReady(loserSeamDir, 'acquireProcessLockBeforeStaleClaimRename', 1);
    writeFileSync(join(loserSeamDir, 'acquireProcessLockBeforeStaleClaimRename.go'), 'go\n');
    await waitForStageBarrierReady(loserSeamDir, 'claimStaleProcessLockBeforeFinalTopologyValidation', 1);

    const winnerSeamDir = join(root, 'lock-claim-topology-winner');
    const winner = spawnChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage: 'releaseProcessLockBeforeFinalUnlink',
        dir: winnerSeamDir,
      }),
    });
    await waitForStageBarrierReady(winnerSeamDir, 'releaseProcessLockBeforeFinalUnlink', 1);

    expect(existsSync(stale.temp)).toBe(false);
    expect(existsSync(processLockPaths(root, conversationId, stale.pid, stale.ownerToken).tombstone)).toBe(false);
    expect(readFileSync(stale.final)).not.toEqual(stale.bytes);

    writeFileSync(join(loserSeamDir, 'claimStaleProcessLockBeforeFinalTopologyValidation.go'), 'go\n');
    await waitForStageBarrierReady(loserSeamDir, 'acquireProcessLockObservedMissingOrReplacement', 1);
    writeFileSync(join(winnerSeamDir, 'releaseProcessLockBeforeFinalUnlink.go'), 'go\n');

    const [winnerDone, loserDone] = await Promise.all([winner.completed, loser.completed]);
    expect(winnerDone.code, winnerDone.stderr).toBe(0);
    expect(loserDone.code, loserDone.stderr).toBe(0);
    const statuses = [parseChildResult(winnerDone).status, parseChildResult(loserDone).status].sort();
    expect(statuses).toEqual(['adopted', 'archived']);
  });

  it('fails closed on a malformed replacement final before hard-link stale-final topology validation and preserves its bytes/inode', async () => {
    writeSession(root, conversationId);
    await expectClaimTopologyObservedReplacementReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
        rmSync(stale.temp);
        rmSync(stale.final);
        writeFileSync(stale.final, Buffer.from('not-json\n'));
        return [{
          path: stale.final,
          bytes: readFileSync(stale.final),
          stat: lstatSync(stale.final, { bigint: true }),
        }];
      },
    );
  });

  it('fails closed on a structurally valid but dead replacement final before hard-link stale-final topology validation and preserves its bytes/inode', async () => {
    writeSession(root, conversationId);
    await expectClaimTopologyObservedReplacementReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
        rmSync(stale.temp);
        rmSync(stale.final);
        writeFileSync(stale.final, processLockBytes(999_997, 'dead-claim-topology-token'));
        return [{
          path: stale.final,
          bytes: readFileSync(stale.final),
          stat: lstatSync(stale.final, { bigint: true }),
        }];
      },
    );
  });

  it('fails closed on a same-inode contradiction before hard-link stale-final topology validation and preserves the final bytes/inode', async () => {
    writeSession(root, conversationId);
    await expectClaimTopologyObservedReplacementReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
        rmSync(stale.temp);
        writeFileSync(stale.final, processLockBytes(process.pid, 'same-inode-claim-topology-token'));
        return [{
          path: stale.final,
          bytes: readFileSync(stale.final),
          stat: lstatSync(stale.final, { bigint: true }),
        }];
      },
    );
  });

  it('fails closed when the old temp remains beside a foreign live replacement before hard-link stale-final topology validation and preserves both bytes/inodes', async () => {
    writeSession(root, conversationId);
    await expectClaimTopologyObservedReplacementReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
        rmSync(stale.final);
        writeFileSync(stale.final, processLockBytes(process.pid, 'foreign-live-claim-topology-token'));
        return [
          {
            path: stale.temp,
            bytes: readFileSync(stale.temp),
            stat: lstatSync(stale.temp, { bigint: true }),
          },
          {
            path: stale.final,
            bytes: readFileSync(stale.final),
            stat: lstatSync(stale.final, { bigint: true }),
          },
        ];
      },
    );
  });

  it('fails closed on a malformed replacement final during hard-link stale-final claim observation and preserves its bytes/inode', async () => {
    writeSession(root, conversationId);
    await expectClaimReadObservedReplacementReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
        rmSync(stale.temp);
        rmSync(stale.final);
        writeFileSync(stale.final, Buffer.from('not-json\n'));
        return [{
          path: stale.final,
          bytes: readFileSync(stale.final),
          stat: lstatSync(stale.final, { bigint: true }),
        }];
      },
    );
  });

  it('fails closed on a structurally valid but dead replacement final during hard-link stale-final claim observation and preserves its bytes/inode', async () => {
    writeSession(root, conversationId);
    await expectClaimReadObservedReplacementReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
        rmSync(stale.temp);
        rmSync(stale.final);
        writeFileSync(stale.final, processLockBytes(999_998, 'dead-claim-read-replacement-token'));
        return [{
          path: stale.final,
          bytes: readFileSync(stale.final),
          stat: lstatSync(stale.final, { bigint: true }),
        }];
      },
    );
  });

  it('fails closed on a same-inode contradiction during hard-link stale-final claim observation and preserves the final bytes/inode', async () => {
    writeSession(root, conversationId);
    await expectClaimReadObservedReplacementReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
        rmSync(stale.temp);
        writeFileSync(stale.final, processLockBytes(process.pid, 'same-inode-claim-read-token'));
        return [{
          path: stale.final,
          bytes: readFileSync(stale.final),
          stat: lstatSync(stale.final, { bigint: true }),
        }];
      },
    );
  });

  it('fails closed when the old temp remains beside a foreign live replacement during hard-link stale-final claim observation and preserves both bytes/inodes', async () => {
    writeSession(root, conversationId);
    await expectClaimReadObservedReplacementReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
        rmSync(stale.final);
        writeFileSync(stale.final, processLockBytes(process.pid, 'foreign-live-claim-read-replacement-token'));
        return [
          {
            path: stale.temp,
            bytes: readFileSync(stale.temp),
            stat: lstatSync(stale.temp, { bigint: true }),
          },
          {
            path: stale.final,
            bytes: readFileSync(stale.final),
            stat: lstatSync(stale.final, { bigint: true }),
          },
        ];
      },
    );
  });

  it('surfaces typed race on hard-link stale-final claim observation loop exhaustion', async () => {
    writeSession(root, conversationId);
    await expectClaimReadLoopExhaustionRace(root, conversationId, EXPECTED_ID);
  });

  it('converges linked stale temp cleanup when a winner replaces the family during the final-read seam', async () => {
    writeSession(root, conversationId);
    const stale = writeStaleProcessLock(root, conversationId, { withTempLink: true });

    const loserSeamDir = join(root, 'lock-cleanup-linked-topology-loser');
    const loser = spawnChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage: 'cleanupProcessLockTempsAfterLinkedTopologyObserved',
        dir: loserSeamDir,
      }),
    });
    await Promise.race([
      waitForStageBarrierReady(
        loserSeamDir,
        'cleanupProcessLockTempsAfterLinkedTopologyObserved',
        1,
      ),
      loser.completed.then((output) => {
        throw new Error(
          `loser exited before cleanup linked-topology seam:\ncode=${output.code}\n${output.stderr}`,
        );
      }),
    ]);

    const winnerSeamDir = join(root, 'lock-cleanup-linked-topology-winner');
    const winner = spawnChild(root, conversationId, EXPECTED_ID, null, {
      ORION_TEST_PROCESS_LOCK_SEAM_JSON: JSON.stringify({
        stage: 'releaseProcessLockBeforeFinalUnlink',
        dir: winnerSeamDir,
      }),
    });
    await Promise.race([
      waitForStageBarrierReady(winnerSeamDir, 'releaseProcessLockBeforeFinalUnlink', 1),
      winner.completed.then((output) => {
        throw new Error(
          `winner exited before holding the live replacement lock:\ncode=${output.code}\n${output.stderr}`,
        );
      }),
    ]);

    expect(existsSync(stale.temp)).toBe(false);
    expect(existsSync(processLockPaths(root, conversationId, stale.pid, stale.ownerToken).tombstone)).toBe(false);
    expect(readFileSync(stale.final)).not.toEqual(stale.bytes);

    writeFileSync(join(loserSeamDir, 'cleanupProcessLockTempsAfterLinkedTopologyObserved.go'), 'go\n');
    writeFileSync(join(winnerSeamDir, 'releaseProcessLockBeforeFinalUnlink.go'), 'go\n');
    const failed = await loser.completed;
    const winnerDone = await winner.completed;
    expect([failed.code, winnerDone.code], `${failed.stderr}\n${winnerDone.stderr}`).toEqual([0, 0]);
  });

  it('fails closed on a malformed replacement final during linked stale temp cleanup and preserves its bytes/inode', async () => {
    writeSession(root, conversationId);
    await expectCleanupLinkedTopologyReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
      rmSync(stale.temp);
      rmSync(stale.final);
      writeFileSync(stale.final, Buffer.from('not-json\n'));
      return [{
        path: stale.final,
        bytes: readFileSync(stale.final),
        stat: lstatSync(stale.final, { bigint: true }),
      }];
      },
    );
  });

  it('fails closed on a dead replacement final during linked stale temp cleanup and preserves its bytes/inode', async () => {
    writeSession(root, conversationId);
    await expectCleanupLinkedTopologyReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
      rmSync(stale.temp);
      rmSync(stale.final);
      writeFileSync(stale.final, processLockBytes(999_998, 'dead-replacement-token'));
      return [{
        path: stale.final,
        bytes: readFileSync(stale.final),
        stat: lstatSync(stale.final, { bigint: true }),
      }];
      },
    );
  });

  it('fails closed when the old linked temp remains beside a foreign live final and preserves both bytes/inodes', async () => {
    writeSession(root, conversationId);
    await expectCleanupLinkedTopologyReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      ({ stale }) => {
      rmSync(stale.final);
      writeFileSync(stale.final, processLockBytes(process.pid, 'foreign-live-replacement-token'));
      return [
        {
          path: stale.temp,
          bytes: readFileSync(stale.temp),
          stat: lstatSync(stale.temp, { bigint: true }),
        },
        {
          path: stale.final,
          bytes: readFileSync(stale.final),
          stat: lstatSync(stale.final, { bigint: true }),
        },
      ];
      },
    );
  });

  it('fails closed on a same-inode replacement contradiction during linked stale temp cleanup and preserves the final bytes/inode', async () => {
    writeSession(root, conversationId);
    await expectCleanupLinkedTopologyReject(
      root,
      conversationId,
      EXPECTED_ID,
      'PI_PROJECT_SWITCH_STATE_COLLISION',
      ({ stale }) => {
      rmSync(stale.temp);
      return [{
        path: stale.final,
        bytes: readFileSync(stale.final),
        stat: lstatSync(stale.final, { bigint: true }),
      }];
      },
    );
  });

  it.each(['staleProcessLockClaimRenamed', 'staleProcessLockClaimDurable'] as const)(
    'recovers after child death at %s',
    async (stage) => {
      writeSession(root, conversationId);
      const crashed = await runChild(root, conversationId, EXPECTED_ID, 'activeClaimDurable');
      expect(crashed.code).toBe(73);

      const failed = await runChild(root, conversationId, EXPECTED_ID, stage);
      expect(failed.code).toBe(73);

      const lockDir = join(root, 'pi-project-switch-locks', conversationId);
      const tombstoneName = readdirSync(lockDir).find((name) => name.endsWith('.stale'));
      expect(tombstoneName).toBeTruthy();
      expect(existsSync(join(lockDir, 'publication.lock.json'))).toBe(false);

      const recovered = await archivePiProjectSwitchPersistence({
        conversationId,
        expectedRuntimeSessionId: EXPECTED_ID,
      });
      expect(['archived', 'adopted']).toContain(recovered.status);
      expect(readdirSync(lockDir).some((name) => name.endsWith('.stale'))).toBe(false);
    },
  );

  it.each([
    ['staleProcessLockClaimed', false],
    ['staleProcessLockTempRemoved', true],
    ['staleProcessLockClaimRemoved', false],
  ] as const)(
    'fails closed on injected fsync fault at %s and remains recoverable',
    async (label, withTempLink) => {
      writeSession(root, conversationId);
      if (withTempLink) {
        writeStaleProcessLock(root, conversationId, { withTempLink: true });
      } else {
        const crashed = await runChild(root, conversationId, EXPECTED_ID, 'activeClaimDurable');
        expect(crashed.code).toBe(73);
      }

      const failed = await runChild(
        root,
        conversationId,
        EXPECTED_ID,
        null,
        { ORION_TEST_FSYNC_FAULT_JSON: JSON.stringify({ label, ordinal: 1 }) },
      );
      expect(failed.code, failed.stderr).toBe(2);
      expect(lastStderrLine(failed)).toBe(
        'ERROR:PI_PROJECT_SWITCH_IO_FAILED:Pi project-switch persistence operation failed',
      );

      const recovered = await archivePiProjectSwitchPersistence({
        conversationId,
        expectedRuntimeSessionId: EXPECTED_ID,
      });
      expect(['archived', 'adopted']).toContain(recovered.status);
    },
  );

  it('converges two identical same-process calls onto one immutable archive', async () => {
    writeSession(root, conversationId);
    const [left, right] = await Promise.all([
      archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: EXPECTED_ID }),
      archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: EXPECTED_ID }),
    ]);
    expect([left.status, right.status].sort()).toEqual(['adopted', 'archived']);
    expect(left.receipt).toEqual(right.receipt);
  });

  it('does not let a conflicting separate process steal a fixed active claim', async () => {
    writeSession(root, conversationId);
    const crashed = await runChild(root, conversationId, EXPECTED_ID, 'activeClaimDurable');
    expect(crashed.code).toBe(73);
    const activePath = join(root, 'pi-project-switch', conversationId, 'active.claim.json');
    const activeBefore = readFileSync(activePath);

    const conflict = await runChild(
      root,
      conversationId,
      '019f9000-9999-7222-8333-444455556666',
    );
    expect(conflict.code).toBe(2);
    expect(conflict.stderr).toContain('PI_PROJECT_SWITCH_STATE_COLLISION');
    expect(readFileSync(activePath)).toEqual(activeBefore);

    await expect(
      archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: EXPECTED_ID }),
    ).resolves.toMatchObject({ status: expect.stringMatching(/archived|adopted/) });
  });

  it('fails closed when a committed publication temp has the same bytes but a different inode', async () => {
    writeSession(root, conversationId);
    const result = await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });
    if (result.status !== 'archived') throw new Error('unexpected result');

    const stateRoot = join(root, 'pi-project-switch', conversationId);
    const preparedName = readdirSync(stateRoot).find((name) => name.endsWith('.prepared.json'))!;
    const preparedPath = join(stateRoot, preparedName);
    const shadowTemp = join(
      stateRoot,
      `.${preparedName}.${process.pid}.shadow-copy.prepared.tmp`,
    );
    writeFileSync(shadowTemp, readFileSync(preparedPath));

    await expect(
      archivePiProjectSwitchPersistence({ conversationId, expectedRuntimeSessionId: EXPECTED_ID }),
    ).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_STATE_CORRUPT' });
    expect(readFileSync(shadowTemp)).toEqual(readFileSync(preparedPath));
  });

  it('fails closed on an injected fsync failure after rename', async () => {
    writeSession(root, conversationId);
    const failed = await runChild(
      root,
      conversationId,
      EXPECTED_ID,
      null,
      { ORION_TEST_FAIL_NEXT_FSYNC_STAGE: 'renameCompletedBeforeParentFsync' },
    );
    expect(failed.code).toBe(2);
    expect(lastStderrLine(failed)).toBe(
      'ERROR:PI_PROJECT_SWITCH_IO_FAILED:Pi project-switch persistence operation failed',
    );

    const recovered = await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });
    expect(['archived', 'adopted']).toContain(recovered.status);
  });

  it.each([
    'processLockTemp',
    'processLockLinked',
    'manifestLinked:activeClaim',
    'archiveSlotLinked',
    'postRenameSourceParent',
    'manifestLinked:prepared',
    'retiredClaimLinked',
    'processLockReleased',
  ] as const)('fails closed on labeled fsync fault at %s and remains recoverable', async (label) => {
    writeSession(root, conversationId);
    const failed = await runChild(
      root,
      conversationId,
      EXPECTED_ID,
      null,
      { ORION_TEST_FSYNC_FAULT_JSON: JSON.stringify({ label, ordinal: 1 }) },
    );
    expect(failed.code, failed.stderr).toBe(2);
    expect(lastStderrLine(failed)).toBe(
      'ERROR:PI_PROJECT_SWITCH_IO_FAILED:Pi project-switch persistence operation failed',
    );

    const recovered = await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });
    expect(['archived', 'adopted']).toContain(recovered.status);
  });

  it('tolerates unsupported Windows directory fsync after linking the prepared manifest', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    writeSession(root, conversationId);
    globalThis.__orionProjectSwitchFsyncFault = {
      label: 'manifestLinked:prepared',
      ordinal: 1,
      code: 'EPERM',
    };

    const result = await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });
    expect(['archived', 'adopted']).toContain(result.status);
  });

  it('tolerates unsupported Windows directory fsync while claiming a stale publication lock', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    writeSession(root, conversationId);
    const crashed = await runChild(root, conversationId, EXPECTED_ID, 'activeClaimDurable');
    expect(crashed.code).toBe(73);
    globalThis.__orionProjectSwitchFsyncFault = {
      label: 'staleProcessLockClaimed',
      ordinal: 1,
      code: 'EPERM',
    };

    const result = await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });
    expect(['archived', 'adopted']).toContain(result.status);
  });

  it('still fails closed on Windows when file fsync returns EPERM', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    writeSession(root, conversationId);
    globalThis.__orionProjectSwitchFsyncFault = {
      label: 'processLockTemp',
      ordinal: 1,
      code: 'EPERM',
    };

    await expect(
      archivePiProjectSwitchPersistence({
        conversationId,
        expectedRuntimeSessionId: EXPECTED_ID,
      }),
    ).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_IO_FAILED' });
  });

  it('still fails closed on Windows when an archive persistence file fsync returns EPERM', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const source = writeSession(root, conversationId);
    globalThis.__orionProjectSwitchFsyncFault = {
      label: `persistenceFile:${basename(source.path)}`,
      ordinal: 1,
      code: 'EPERM',
    };

    await expect(
      archivePiProjectSwitchPersistence({
        conversationId,
        expectedRuntimeSessionId: EXPECTED_ID,
      }),
    ).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_IO_FAILED' });
  });

  it('tolerates unsupported Windows archive persistence directory fsync', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    writeSession(root, conversationId);
    globalThis.__orionProjectSwitchFsyncFault = {
      label: 'persistenceDirectory',
      ordinal: 1,
      code: 'EPERM',
    };

    const result = await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });
    expect(['archived', 'adopted']).toContain(result.status);
  });

  it('preserves the primary archive failure when release also fails', async () => {
    writeSession(root, conversationId);
    globalThis.__orionProjectSwitchFsyncFault = { label: 'processLockReleased', ordinal: 1 };
    await expect(archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
      onStage(stage) {
        if (stage === 'archiveVerified') {
          throw new Error('crash:primary archive failure');
        }
      },
    })).rejects.toThrow('crash:primary archive failure');
    delete globalThis.__orionProjectSwitchFsyncFault;
  });

  it('returns none when no prepared project-switch receipt exists', async () => {
    const idleConversationId = 'conv_project_switch_idle';
    await writeCanonicalContext(root, idleConversationId);

    await expect(
      consumePiProjectSwitchPreparedReceipt({
        conversationId: idleConversationId,
        incomingRuntimeSessionId: null,
        effectiveCwd: '/tmp/orion-project',
      }),
    ).resolves.toEqual({ status: 'none' });
  });

  it('converges concurrent null-id child consumers to one live seed owner and one pending loser without duplicate adopted runtime retention', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const holdDir = join(root, 'consume-hold-concurrent-seed');
    const winner = spawnConsumeChild(root, conversationId, null, {
      ORION_TEST_HOLD_AFTER_RESULT_DIR: holdDir,
    });
    await waitForPath(join(holdDir, `${winner.child.pid}.ready`));

    const loser = await runConsumeChild(root, conversationId, null);
    expect(loser.code).toBe(2);
    expect(loser.stderr).toContain(PROJECT_SWITCH_PENDING);
    expect(loser.stderr).toContain('project-switch adoption is already claimed');

    await releaseBarrier(holdDir, 1);
    const winnerOutput = await winner.completed;
    expect(winnerOutput.code).toBe(0);
    const seeded = parseChildResult(winnerOutput);
    expect(seeded.status).toBe('seed');

    const families = readConsumeEntries(root, conversationId);
    expect(families.filter((entry) => entry.kind === 'attempt')).toHaveLength(1);
    expect(families.filter((entry) => entry.kind === 'claim')).toHaveLength(1);
    expect(families.filter((entry) => entry.kind === 'consumed')).toHaveLength(0);
    expect(families.filter((entry) => entry.kind === 'released')).toHaveLength(0);

    const adoptedFiles = readdirSync(sessionDir(root, conversationId));
    expect(adoptedFiles).toHaveLength(1);
    expect(adoptedFiles[0]).toContain(seeded.adoptedRuntimeSessionId);
  });

  it('keeps a live foreign consume owner pending and does not let a challenger steal its attempt or claim', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const holdDir = join(root, 'consume-hold-foreign-live-owner');
    const owner = spawnConsumeChild(root, conversationId, null, {
      ORION_TEST_HOLD_AFTER_RESULT_DIR: holdDir,
    });
    await waitForPath(join(holdDir, `${owner.child.pid}.ready`));

    const family = latestConsumeFamilyPaths(root, conversationId);
    expect(family.attempt).toBeTruthy();
    expect(family.claim).toBeTruthy();
    const attemptBefore = readFileSync(family.attempt!);
    const claimBefore = readFileSync(family.claim!);
    const attemptStatBefore = lstatSync(family.attempt!, { bigint: true });
    const claimStatBefore = lstatSync(family.claim!, { bigint: true });

    const challenger = await runConsumeChild(root, conversationId, null);
    expect(challenger.code).toBe(2);
    expect(challenger.stderr).toContain(PROJECT_SWITCH_PENDING);
    expect(challenger.stderr).toContain('project-switch adoption is already claimed');

    expect(readFileSync(family.attempt!)).toEqual(attemptBefore);
    expect(readFileSync(family.claim!)).toEqual(claimBefore);
    const attemptStatAfter = lstatSync(family.attempt!, { bigint: true });
    const claimStatAfter = lstatSync(family.claim!, { bigint: true });
    expect(attemptStatAfter.dev).toBe(attemptStatBefore.dev);
    expect(attemptStatAfter.ino).toBe(attemptStatBefore.ino);
    expect(claimStatAfter.dev).toBe(claimStatBefore.dev);
    expect(claimStatAfter.ino).toBe(claimStatBefore.ino);

    await releaseBarrier(holdDir, 1);
    expect((await owner.completed).code).toBe(0);
  });

  it('keeps a foreign-live non-header consume owner pending until exit, then resumes the original adopted runtime', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const holdDir = join(root, 'consume-hold-foreign-live-nonheader-owner');
    const owner = spawnConsumeChild(root, conversationId, null, {
      ORION_TEST_HOLD_AFTER_RESULT_DIR: holdDir,
    });
    await waitForPath(join(holdDir, `${owner.child.pid}.ready`));

    const family = latestConsumeFamilyPaths(root, conversationId);
    expect(family.attempt).toBeTruthy();
    expect(family.claim).toBeTruthy();

    const attempt = readJsonManifest(family.attempt!);
    const sessionFilePath = join(sessionDir(root, conversationId), attempt.sessionFilename);
    appendNonHeaderTurn(sessionFilePath, 'tail-foreign-live');

    const sessionBytesBefore = readFileSync(sessionFilePath);
    const sessionStatBefore = lstatSync(sessionFilePath, { bigint: true });
    const attemptBytesBefore = readFileSync(family.attempt!);
    const claimBytesBefore = readFileSync(family.claim!);
    const attemptStatBefore = lstatSync(family.attempt!, { bigint: true });
    const claimStatBefore = lstatSync(family.claim!, { bigint: true });

    const challenger = await runConsumeChild(root, conversationId, null);
    expect(challenger.code).toBe(2);
    expect(challenger.stderr).toContain(PROJECT_SWITCH_PENDING);
    expect(challenger.stderr).toContain('project-switch adoption is already claimed');

    expect(readFileSync(sessionFilePath)).toEqual(sessionBytesBefore);
    const sessionStatAfter = lstatSync(sessionFilePath, { bigint: true });
    expect(sessionStatAfter.dev).toBe(sessionStatBefore.dev);
    expect(sessionStatAfter.ino).toBe(sessionStatBefore.ino);
    expect(readFileSync(family.attempt!)).toEqual(attemptBytesBefore);
    expect(readFileSync(family.claim!)).toEqual(claimBytesBefore);
    const attemptStatAfter = lstatSync(family.attempt!, { bigint: true });
    const claimStatAfter = lstatSync(family.claim!, { bigint: true });
    expect(attemptStatAfter.dev).toBe(attemptStatBefore.dev);
    expect(attemptStatAfter.ino).toBe(attemptStatBefore.ino);
    expect(claimStatAfter.dev).toBe(claimStatBefore.dev);
    expect(claimStatAfter.ino).toBe(claimStatBefore.ino);
    expect(family.consumed).toBeNull();
    expect(family.released).toBeNull();
    expect(consumeFamilyKinds(root, conversationId, 1)).toEqual([
      'attempt',
      'claim',
    ]);
    expect(readConsumeEntries(root, conversationId)).toHaveLength(2);
    expect(latestConsumeFamilyPaths(root, conversationId).ordinal).toBe(1);

    await releaseBarrier(holdDir, 1);
    expect((await owner.completed).code).toBe(0);

    const resumed = await runConsumeChild(root, conversationId, null);
    expect(resumed.code).toBe(0);
    expect(parseChildResult(resumed)).toMatchObject({
      status: 'resume',
      adoptedRuntimeSessionId: attempt.adoptedRuntimeSessionId,
    });
    expect(consumeFamilyKinds(root, conversationId, 1)).toEqual([
      'attempt',
      'claim',
      'consumed',
    ]);
    expect(latestConsumeFamilyPaths(root, conversationId).released).toBeNull();
    expect(readConsumeEntries(root, conversationId)).toHaveLength(3);
    expect(latestConsumeFamilyPaths(root, conversationId).ordinal).toBe(1);
  });

  it('retries safely after a child leaves only a durable consume attempt and preserves bounded ordinals', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const first = await runConsumeChild(root, conversationId, null);
    expect(first.code).toBe(0);
    const seeded = parseChildResult(first);
    expect(seeded.status).toBe('seed');

    const firstFamily = latestConsumeFamilyPaths(root, conversationId);
    expect(firstFamily.ordinal).toBe(1);
    expect(firstFamily.attempt).toBeTruthy();
    expect(firstFamily.claim).toBeTruthy();
    rmSync(firstFamily.claim!);
    rmSync(seeded.sessionFilePath);

    const retried = await runConsumeChild(root, conversationId, null);
    expect(retried.code).toBe(0);
    const retriedSeed = parseChildResult(retried);
    expect(retriedSeed.status).toBe('seed');
    expect(retriedSeed.adoptedRuntimeSessionId).not.toBe(seeded.adoptedRuntimeSessionId);

    const releasedFirst = consumeFamilyPaths(root, conversationId, 1);
    const secondFamily = consumeFamilyPaths(root, conversationId, 2);
    expect(releasedFirst.attempt).toBeTruthy();
    expect(releasedFirst.released).toBeTruthy();
    expect(releasedFirst.claim).toBeNull();
    expect(secondFamily.attempt).toBeTruthy();
    expect(secondFamily.claim).toBeTruthy();
    expect(secondFamily.released).toBeNull();
    expect(readdirSync(sessionDir(root, conversationId))).toHaveLength(1);
    expect(readdirSync(sessionDir(root, conversationId))[0]).toContain(
      retriedSeed.adoptedRuntimeSessionId,
    );
  });

  it('recovers a temp-only attempt publication into the missing final before bounded retry release and reseed', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const seededOutput = await runConsumeChild(root, conversationId, null);
    expect(seededOutput.code).toBe(0);
    const seeded = parseChildResult(seededOutput);
    expect(seeded.status).toBe('seed');

    const firstFamily = latestConsumeFamilyPaths(root, conversationId);
    expect(firstFamily.attempt).toBeTruthy();
    expect(firstFamily.claim).toBeTruthy();
    rmSync(firstFamily.claim!);
    rmSync(seeded.sessionFilePath);

    const tempPath = consumeTempPath(firstFamily.attempt!, 'attempt');
    renameSync(firstFamily.attempt!, tempPath);
    const tempBefore = readFileSync(tempPath);
    const tempStatBefore = lstatSync(tempPath, { bigint: true });
    expect(existsSync(firstFamily.attempt!)).toBe(false);

    const retried = await runConsumeChild(root, conversationId, null);
    expect(retried.code).toBe(0);
    const retriedSeed = parseChildResult(retried);
    expect(retriedSeed.status).toBe('seed');
    expect(retriedSeed.adoptedRuntimeSessionId).not.toBe(seeded.adoptedRuntimeSessionId);

    const releasedFirst = consumeFamilyPaths(root, conversationId, 1);
    expect(releasedFirst.attempt).toBeTruthy();
    expect(releasedFirst.released).toBeTruthy();
    expect(existsSync(tempPath)).toBe(false);
    expect(readFileSync(releasedFirst.attempt!)).toEqual(tempBefore);
    const recoveredAttemptStat = lstatSync(releasedFirst.attempt!, { bigint: true });
    expect(recoveredAttemptStat.dev).toBe(tempStatBefore.dev);
    expect(recoveredAttemptStat.ino).toBe(tempStatBefore.ino);
  });

  it('recovers a genuine child-owned temp-only claim publication into the missing final before bounded stale-claim release and reseed', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const tempOnly = await crashChildIntoTempOnlyConsumeFamily(root, conversationId, 'claim');
    expect(existsSync(tempOnly.finalPath)).toBe(false);

    const retried = await runConsumeChild(root, conversationId, null);
    expect(retried.code).toBe(0);
    const retriedSeed = parseChildResult(retried);
    expect(retriedSeed.status).toBe('seed');
    expect(retriedSeed.adoptedRuntimeSessionId).not.toBe(tempOnly.adoptedRuntimeSessionId);

    const releasedFirst = consumeFamilyPaths(root, conversationId, 1);
    expect(releasedFirst.claim).toBeTruthy();
    expect(releasedFirst.released).toBeTruthy();
    expect(existsSync(tempOnly.tempPath)).toBe(false);
    expect(readFileSync(releasedFirst.claim!)).toEqual(tempOnly.bytes);
    const recoveredClaimStat = lstatSync(releasedFirst.claim!, { bigint: true });
    expect(recoveredClaimStat.dev).toBe(tempOnly.stat.dev);
    expect(recoveredClaimStat.ino).toBe(tempOnly.stat.ino);
  });

  it('recovers a genuine child-owned temp-only consumed publication into the missing final and resumes the exact adopted runtime without widening the inode', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const tempOnly = await crashChildIntoTempOnlyConsumeFamily(root, conversationId, 'consumed');
    expect(existsSync(tempOnly.finalPath)).toBe(false);

    const resumed = await runConsumeChild(
      root,
      conversationId,
      tempOnly.adoptedRuntimeSessionId,
    );
    expect(resumed.code).toBe(0);
    expect(parseChildResult(resumed)).toMatchObject({
      status: 'resume',
      adoptedRuntimeSessionId: tempOnly.adoptedRuntimeSessionId,
    });
    expect(existsSync(tempOnly.tempPath)).toBe(false);
    expect(readFileSync(tempOnly.finalPath)).toEqual(tempOnly.bytes);
    const recoveredConsumedStat = lstatSync(tempOnly.finalPath, { bigint: true });
    expect(recoveredConsumedStat.dev).toBe(tempOnly.stat.dev);
    expect(recoveredConsumedStat.ino).toBe(tempOnly.stat.ino);
  });

  it('recovers a genuine child-owned temp-only attempt after the child exits after durable temp fsync before final link', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const crashed = await runConsumeChild(root, conversationId, null, {
      ORION_TEST_CONSUME_PUBLICATION_SEAM_JSON: JSON.stringify({
        stage: 'attemptTempFlushedBeforeFinalLink',
        action: 'exit',
        exitCode: 73,
      }),
    });
    expect(crashed.code).toBe(73);

    const entries = readConsumeEntries(root, conversationId);
    const attemptTempEntry = readdirSync(consumeDir(root, conversationId)).find((name) =>
      name.endsWith('.attempt.tmp'),
    );
    expect(attemptTempEntry).toBeTruthy();
    const tempPath = join(consumeDir(root, conversationId), attemptTempEntry!);
    const tempBytesBefore = readFileSync(tempPath);
    const tempStatBefore = lstatSync(tempPath, { bigint: true });
    expect(entries.filter((entry) => entry.kind === 'attempt')).toHaveLength(0);

    const retried = await runConsumeChild(root, conversationId, null);
    expect(retried.code).toBe(0);
    const retriedSeed = parseChildResult(retried);
    expect(retriedSeed.status).toBe('seed');

    const releasedFirst = consumeFamilyPaths(root, conversationId, 1);
    expect(releasedFirst.attempt).toBeTruthy();
    expect(releasedFirst.released).toBeTruthy();
    expect(existsSync(tempPath)).toBe(false);
    expect(readFileSync(releasedFirst.attempt!)).toEqual(tempBytesBefore);
    const recoveredAttemptStat = lstatSync(releasedFirst.attempt!, { bigint: true });
    expect(recoveredAttemptStat.dev).toBe(tempStatBefore.dev);
    expect(recoveredAttemptStat.ino).toBe(tempStatBefore.ino);
  });

  it('recovers ordinal 2 temp-only attempt inventory when ordinal 1 is already an exact released family and converges on retry', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const first = await runConsumeChild(root, conversationId, null, {
      ORION_TEST_CONSUME_PREFLIGHT: 'cancel',
    });
    expect(first.code).toBe(0);
    expect(parseChildResult(first)).toMatchObject({
      status: 'seed',
      preflightAccepted: false,
    });
    expect(consumeFamilyKinds(root, conversationId, 1)).toEqual([
      'attempt',
      'claim',
      'released',
    ]);

    const crashed = await runConsumeChild(root, conversationId, null, {
      ORION_TEST_CONSUME_PUBLICATION_SEAM_JSON: JSON.stringify({
        stage: 'attemptTempFlushedBeforeFinalLink',
        action: 'exit',
        exitCode: 73,
      }),
    });
    expect(crashed.code).toBe(73);
    const ordinal2TempPath = findOnlyConsumeTempPath(
      root,
      conversationId,
      '.attempt.tmp',
    );
    const ordinal2TempBytes = readFileSync(ordinal2TempPath);
    const ordinal2TempStat = lstatSync(ordinal2TempPath, { bigint: true });

    const retried = await runConsumeChild(root, conversationId, null);
    expect(retried.code).toBe(0);
    expect(parseChildResult(retried).status).toBe('seed');
    expect(consumeFamilyKinds(root, conversationId, 1)).toEqual([
      'attempt',
      'claim',
      'released',
    ]);
    expect(consumeFamilyKinds(root, conversationId, 2)).toEqual([
      'attempt',
      'released',
    ]);
    expect(consumeFamilyKinds(root, conversationId, 3)).toEqual([
      'attempt',
      'claim',
    ]);
    expect(existsSync(ordinal2TempPath)).toBe(false);
    expect(readFileSync(consumeFamilyPaths(root, conversationId, 2).attempt!)).toEqual(
      ordinal2TempBytes,
    );
    const recoveredAttemptStat = lstatSync(
      consumeFamilyPaths(root, conversationId, 2).attempt!,
      { bigint: true },
    );
    expect(recoveredAttemptStat.dev).toBe(ordinal2TempStat.dev);
    expect(recoveredAttemptStat.ino).toBe(ordinal2TempStat.ino);
  });

  it('fails closed when consume history skips a released ordinal before the latest family', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const first = await runConsumeChild(root, conversationId, null, {
      ORION_TEST_CONSUME_PREFLIGHT: 'cancel',
    });
    expect(first.code).toBe(0);

    const second = await runConsumeChild(root, conversationId, null);
    expect(second.code).toBe(0);

    const family2 = consumeFamilyPaths(root, conversationId, 2);
    const attempt = readJsonManifest(family2.attempt!);
    const claim = readJsonManifest(family2.claim!);
    attempt.attemptOrdinal = 3;
    const updatedAttemptBytes = canonicalManifestBytes(attempt);
    claim.attemptOrdinal = 3;
    claim.attemptSha256 = sha256(updatedAttemptBytes);
    const operationMatch = /^([a-f0-9]{64})\./.exec(basename(family2.attempt!));
    if (!operationMatch) throw new Error('expected operation key');
    const operationKey = operationMatch[1];
    const ordinal3Attempt = consumeRecordPath(
      root,
      conversationId,
      operationKey,
      3,
      'attempt',
    );
    const ordinal3Claim = consumeRecordPath(
      root,
      conversationId,
      operationKey,
      3,
      'claim',
    );
    writeFileSync(ordinal3Attempt, updatedAttemptBytes);
    writeJsonManifest(ordinal3Claim, claim);
    rmSync(family2.attempt!);
    rmSync(family2.claim!);

    const failed = await runConsumeChild(root, conversationId, null);
    expect(failed.code).toBe(2);
    expect(failed.stderr).toContain(
      'project-switch consume history ordinals are not contiguous from 1',
    );
  });

  it.each([
    ['symlinkTemp', (tempPath: string) => {
      const target = join(root, 'foreign-consume-temp-target');
      writeFileSync(target, 'foreign\n');
      rmSync(tempPath);
      symlinkSync(target, tempPath);
      return { preservedPath: tempPath, preservedBytes: null, preservedStat: lstatSync(tempPath, { bigint: true }) };
    }],
    ['hardlinkTemp', (tempPath: string) => {
      const foreignLink = join(root, 'foreign-consume-temp-link');
      linkSync(tempPath, foreignLink);
      return { preservedPath: tempPath, preservedBytes: readFileSync(tempPath), preservedStat: lstatSync(tempPath, { bigint: true }), extraPath: foreignLink };
    }],
    ['wrongRoleField', (tempPath: string) => {
      const value = readJsonManifest(tempPath);
      value.schema = 'orion.pi-project-switch.consume-claim';
      writeJsonManifest(tempPath, value);
      return { preservedPath: tempPath, preservedBytes: readFileSync(tempPath), preservedStat: lstatSync(tempPath, { bigint: true }) };
    }],
    ['wrongOperationKeyField', (tempPath: string) => {
      const value = readJsonManifest(tempPath);
      value.operationKey = 'b'.repeat(64);
      writeJsonManifest(tempPath, value);
      return { preservedPath: tempPath, preservedBytes: readFileSync(tempPath), preservedStat: lstatSync(tempPath, { bigint: true }) };
    }],
    ['wrongAttemptOrdinalField', (tempPath: string) => {
      const value = readJsonManifest(tempPath);
      value.attemptOrdinal = 2;
      writeJsonManifest(tempPath, value);
      return { preservedPath: tempPath, preservedBytes: readFileSync(tempPath), preservedStat: lstatSync(tempPath, { bigint: true }) };
    }],
    ['wrongPreparedHash', (tempPath: string) => {
      const value = readJsonManifest(tempPath);
      value.preparedSha256 = 'b'.repeat(64);
      writeJsonManifest(tempPath, value);
      return { preservedPath: tempPath, preservedBytes: readFileSync(tempPath), preservedStat: lstatSync(tempPath, { bigint: true }) };
    }],
  ] as const)('fails closed and preserves bytes/inode for temp-only attempt %s', async (_label, mutate) => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const tempOnly = await createTempOnlyConsumeFamily(root, conversationId, 'attempt');
    const mutation = mutate(tempOnly.tempPath);

    const failed = await runConsumeChild(root, conversationId, null);
    expect(failed.code).toBe(2);
    expect(failed.stderr).toContain('PI_PROJECT_SWITCH_STATE_');
    expect(existsSync(tempOnly.finalPath)).toBe(false);
    expect(existsSync(mutation.preservedPath)).toBe(true);
    if (mutation.preservedBytes) {
      expect(readFileSync(mutation.preservedPath)).toEqual(mutation.preservedBytes);
    }
    const preservedStatAfter = lstatSync(mutation.preservedPath, { bigint: true });
    expect(preservedStatAfter.dev).toBe(mutation.preservedStat.dev);
    expect(preservedStatAfter.ino).toBe(mutation.preservedStat.ino);
    if ('extraPath' in mutation && mutation.extraPath) {
      expect(existsSync(mutation.extraPath)).toBe(true);
    }
  });

  it.each([
    ['missingAttemptPredecessor', async () => {
      const tempOnly = await createTempOnlyConsumeFamily(root, conversationId, 'claim');
      rmSync(consumeFamilyPaths(root, conversationId, 1).attempt!);
      return tempOnly;
    }],
    ['missingClaimPredecessor', async () => {
      const tempOnly = await createTempOnlyConsumeFamily(root, conversationId, 'consumed');
      rmSync(consumeFamilyPaths(root, conversationId, 1).claim!);
      return tempOnly;
    }],
    ['duplicateTempDifferentInode', async () => {
      const tempOnly = await createTempOnlyConsumeFamily(root, conversationId, 'attempt');
      const duplicate = join(
        consumeDir(root, conversationId),
        `.${basename(tempOnly.finalPath)}.999998.duplicate-owner.attempt.tmp`,
      );
      writeFileSync(duplicate, tempOnly.bytes);
      return { ...tempOnly, extraPath: duplicate };
    }],
    ['unexpectedSiblingFinal', async () => {
      const tempOnly = await createTempOnlyConsumeFamily(root, conversationId, 'attempt');
      const tempValue = readJsonManifest(tempOnly.tempPath);
      const siblingClaim = {
        ...tempValue,
        schema: 'orion.pi-project-switch.consume-claim',
        attemptSha256: sha256(canonicalManifestBytes(tempValue)),
        headerDevice: '1',
        headerInode: '2',
        headerSize: 1,
        headerNlink: 1,
        headerMtimeNs: '1',
        headerCtimeNs: '1',
        headerSha256: 'a'.repeat(64),
      };
      writeJsonManifest(
        consumeRecordPath(root, conversationId, tempOnly.operationKey, tempOnly.ordinal, 'claim'),
        siblingClaim,
      );
      return tempOnly;
    }],
    ['foreignSiblingInventory', async () => {
      const tempOnly = await createTempOnlyConsumeFamily(root, conversationId, 'attempt');
      const foreign = join(consumeDir(root, conversationId), 'foreign-sibling.txt');
      writeFileSync(foreign, 'foreign\n');
      return { ...tempOnly, extraPath: foreign };
    }],
  ] as const)('fails closed and preserves temp-only consume state for %s', async (_label, setupCase) => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const tempOnly = await setupCase();
    const tempBytesBefore = readFileSync(tempOnly.tempPath);
    const tempStatBefore = lstatSync(tempOnly.tempPath, { bigint: true });

    const failed = tempOnly.kind === 'consumed'
      ? await runConsumeChild(root, conversationId, tempOnly.adoptedRuntimeSessionId)
      : await runConsumeChild(root, conversationId, null);
    expect(failed.code).toBe(2);
    expect(failed.stderr).toContain('PI_PROJECT_SWITCH_STATE_');
    expect(existsSync(tempOnly.finalPath)).toBe(false);
    expect(readFileSync(tempOnly.tempPath)).toEqual(tempBytesBefore);
    const tempStatAfter = lstatSync(tempOnly.tempPath, { bigint: true });
    expect(tempStatAfter.dev).toBe(tempStatBefore.dev);
    expect(tempStatAfter.ino).toBe(tempStatBefore.ino);
    if ('extraPath' in tempOnly && tempOnly.extraPath) {
      expect(existsSync(tempOnly.extraPath)).toBe(true);
    }
  });

  it('fails closed and preserves bytes when the pinned consume parent directory is replaced during temp-only recovery', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const tempOnly = await createTempOnlyConsumeFamily(root, conversationId, 'attempt');
    const tempBytesBefore = readFileSync(tempOnly.tempPath);
    const tempStatBefore = lstatSync(tempOnly.tempPath, { bigint: true });
    let displacedDir: string | null = null;
    globalThis.__orionProjectSwitchConsumePublicationSeam = (stage, context) => {
      if (stage !== 'recoverTempOnlyConsumeBeforeFinalLink') return;
      displacedDir = `${context.dir}-replaced-parent`;
      renameSync(context.dir, displacedDir);
      mkdirSync(context.dir, { recursive: true });
    };

    try {
      await expect(
        consumePiProjectSwitchPreparedReceipt({
          conversationId,
          incomingRuntimeSessionId: null,
          effectiveCwd: '/tmp/orion-project',
        }),
      ).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_RACE' });
    } finally {
      delete globalThis.__orionProjectSwitchConsumePublicationSeam;
    }

    expect(existsSync(tempOnly.finalPath)).toBe(false);
    const displacedTempPath = displacedDir
      ? join(displacedDir, basename(tempOnly.tempPath))
      : tempOnly.tempPath;
    expect(readFileSync(displacedTempPath)).toEqual(tempBytesBefore);
    const tempStatAfter = lstatSync(displacedTempPath, { bigint: true });
    expect(tempStatAfter.dev).toBe(tempStatBefore.dev);
    expect(tempStatAfter.ino).toBe(tempStatBefore.ino);
  });

  it.each(['attempt', 'claim', 'consumed'] as const)(
    'recovers an exact dead-owner consume %s publication temp without widening the final inode',
    async (kind) => {
      writeSession(root, conversationId);
      await archivePiProjectSwitchPersistence({
        conversationId,
        expectedRuntimeSessionId: EXPECTED_ID,
      });

      let adoptedRuntimeSessionId: string | null = null;
      let finalPath: string | null = null;
      if (kind === 'consumed') {
        const consumed = await runConsumeChild(root, conversationId, null, {
          ORION_TEST_CONSUME_PREFLIGHT: 'accept',
        });
        expect(consumed.code).toBe(0);
        const consumedResult = parseChildResult(consumed);
        expect(consumedResult.status).toBe('seed');
        expect(consumedResult.preflightAccepted).toBe(true);
        adoptedRuntimeSessionId = consumedResult.adoptedRuntimeSessionId;
        finalPath = latestConsumeFamilyPaths(root, conversationId).consumed;
      } else {
        const seededOutput = await runConsumeChild(root, conversationId, null);
        expect(seededOutput.code).toBe(0);
        const seeded = parseChildResult(seededOutput);
        expect(seeded.status).toBe('seed');
        adoptedRuntimeSessionId = seeded.adoptedRuntimeSessionId;
        if (kind === 'attempt') {
          const firstFamily = latestConsumeFamilyPaths(root, conversationId);
          rmSync(firstFamily.claim!);
          rmSync(seeded.sessionFilePath);
          finalPath = firstFamily.attempt;
        } else {
          finalPath = latestConsumeFamilyPaths(root, conversationId).claim;
        }
      }

      expect(finalPath).toBeTruthy();
      const tempPath = consumeTempPath(finalPath!, kind);
      linkSync(finalPath!, tempPath);
      const finalBefore = readFileSync(finalPath!);
      const finalStatBefore = lstatSync(finalPath!, { bigint: true });

      const recovered = kind === 'consumed'
        ? await runConsumeChild(root, conversationId, adoptedRuntimeSessionId)
        : await runConsumeChild(root, conversationId, null);
      expect(recovered.code).toBe(0);
      if (kind === 'consumed') {
        expect(parseChildResult(recovered)).toMatchObject({
          status: 'resume',
          adoptedRuntimeSessionId,
        });
      } else {
        expect(parseChildResult(recovered).status).toBe('seed');
      }
      expect(existsSync(tempPath)).toBe(false);
      expect(readFileSync(finalPath!)).toEqual(finalBefore);
      const finalStatAfter = lstatSync(finalPath!, { bigint: true });
      expect(finalStatAfter.dev).toBe(finalStatBefore.dev);
      expect(finalStatAfter.ino).toBe(finalStatBefore.ino);
    },
  );

  it('marks a dead-owner non-header adopted JSONL as consumed, resumes the exact adopted runtime on null retry, and never unlinks the adopted bytes', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const seededOutput = await runConsumeChild(root, conversationId, null);
    expect(seededOutput.code).toBe(0);
    const seeded = parseChildResult(seededOutput);
    expect(seeded.status).toBe('seed');

    appendNonHeaderTurn(seeded.sessionFilePath);
    const adoptedBytesBeforeRetry = readFileSync(seeded.sessionFilePath);
    const adoptedStatBeforeRetry = lstatSync(seeded.sessionFilePath, { bigint: true });

    const retried = await runConsumeChild(root, conversationId, null);
    expect(retried.code).toBe(0);
    expect(parseChildResult(retried)).toMatchObject({
      status: 'resume',
      adoptedRuntimeSessionId: seeded.adoptedRuntimeSessionId,
    });

    const firstFamily = consumeFamilyPaths(root, conversationId, 1);
    expect(firstFamily.consumed).toBeTruthy();
    expect(readFileSync(seeded.sessionFilePath)).toEqual(adoptedBytesBeforeRetry);
    const adoptedStatAfterRetry = lstatSync(seeded.sessionFilePath, { bigint: true });
    expect(adoptedStatAfterRetry.dev).toBe(adoptedStatBeforeRetry.dev);
    expect(adoptedStatAfterRetry.ino).toBe(adoptedStatBeforeRetry.ino);

    const resumed = await runConsumeChild(root, conversationId, seeded.adoptedRuntimeSessionId);
    expect(resumed.code).toBe(0);
    expect(parseChildResult(resumed)).toMatchObject({
      status: 'resume',
      adoptedRuntimeSessionId: seeded.adoptedRuntimeSessionId,
    });
  });

  it.each(['shadowTempDifferentInode', 'foreignArtifact'] as const)(
    'fails closed on consume %s ambiguity and preserves immutable bytes',
    async (kind) => {
      writeSession(root, conversationId);
      await archivePiProjectSwitchPersistence({
        conversationId,
        expectedRuntimeSessionId: EXPECTED_ID,
      });

      const consumedOutput = await runConsumeChild(root, conversationId, null, {
        ORION_TEST_CONSUME_PREFLIGHT: 'accept',
      });
      expect(consumedOutput.code).toBe(0);
      const consumedResult = parseChildResult(consumedOutput);
      expect(consumedResult.preflightAccepted).toBe(true);

      const family = latestConsumeFamilyPaths(root, conversationId);
      expect(family.consumed).toBeTruthy();
      const finalBefore = readFileSync(family.consumed!);
      const finalStatBefore = lstatSync(family.consumed!, { bigint: true });

      let artifactPath: string;
      if (kind === 'shadowTempDifferentInode') {
        artifactPath = consumeTempPath(family.consumed!, 'consumed');
        writeFileSync(artifactPath, finalBefore);
      } else {
        artifactPath = join(consumeDir(root, conversationId), 'foreign-artifact.txt');
        writeFileSync(artifactPath, 'foreign\n');
      }
      const artifactBytesBefore = readFileSync(artifactPath);
      const artifactStatBefore = lstatSync(artifactPath, { bigint: true });

      const failed = await runConsumeChild(
        root,
        conversationId,
        consumedResult.adoptedRuntimeSessionId,
      );
      expect(failed.code).toBe(2);
      expect(failed.stderr).toContain('PI_PROJECT_SWITCH_STATE_CORRUPT');

      expect(readFileSync(family.consumed!)).toEqual(finalBefore);
      const finalStatAfter = lstatSync(family.consumed!, { bigint: true });
      expect(finalStatAfter.dev).toBe(finalStatBefore.dev);
      expect(finalStatAfter.ino).toBe(finalStatBefore.ino);
      expect(readFileSync(artifactPath)).toEqual(artifactBytesBefore);
      const artifactStatAfter = lstatSync(artifactPath, { bigint: true });
      expect(artifactStatAfter.dev).toBe(artifactStatBefore.dev);
      expect(artifactStatAfter.ino).toBe(artifactStatBefore.ino);
    },
  );

  it('fails closed on a standalone consumed terminal without its attempt or claim predecessors', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const consumedOutput = await runConsumeChild(root, conversationId, null, {
      ORION_TEST_CONSUME_PREFLIGHT: 'accept',
    });
    expect(consumedOutput.code).toBe(0);
    const consumedResult = parseChildResult(consumedOutput);
    expect(consumedResult.preflightAccepted).toBe(true);

    const family = latestConsumeFamilyPaths(root, conversationId);
    rmSync(family.attempt!);
    rmSync(family.claim!);

    const failed = await runConsumeChild(
      root,
      conversationId,
      consumedResult.adoptedRuntimeSessionId,
    );
    expect(failed.code).toBe(2);
    expect(failed.stderr).toContain('PI_PROJECT_SWITCH_STATE_CORRUPT');
  });

  it('fails closed when a consume record filename ordinal does not match its embedded attempt ordinal', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const seededOutput = await runConsumeChild(root, conversationId, null);
    expect(seededOutput.code).toBe(0);

    const family = latestConsumeFamilyPaths(root, conversationId);
    const attempt = readJsonManifest(family.attempt!);
    attempt.attemptOrdinal = 2;
    writeJsonManifest(family.attempt!, attempt);

    const failed = await runConsumeChild(root, conversationId, null);
    expect(failed.code).toBe(2);
    expect(failed.stderr).toContain('PI_PROJECT_SWITCH_STATE_CORRUPT');
  });

  it('fails closed when a consume attempt prepared hash does not match the exact prepared receipt bytes', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const seededOutput = await runConsumeChild(root, conversationId, null);
    expect(seededOutput.code).toBe(0);

    const family = latestConsumeFamilyPaths(root, conversationId);
    const attempt = readJsonManifest(family.attempt!);
    attempt.preparedSha256 = 'b'.repeat(64);
    writeJsonManifest(family.attempt!, attempt);

    const failed = await runConsumeChild(root, conversationId, null);
    expect(failed.code).toBe(2);
    expect(failed.stderr).toContain('PI_PROJECT_SWITCH_STATE_CORRUPT');
  });

  it('fails closed when a consume claim attempt hash does not match the exact attempt predecessor bytes', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const seededOutput = await runConsumeChild(root, conversationId, null);
    expect(seededOutput.code).toBe(0);

    const family = latestConsumeFamilyPaths(root, conversationId);
    const claim = readJsonManifest(family.claim!);
    claim.attemptSha256 = 'b'.repeat(64);
    writeJsonManifest(family.claim!, claim);

    const failed = await runConsumeChild(root, conversationId, null);
    expect(failed.code).toBe(2);
    expect(failed.stderr).toContain('PI_PROJECT_SWITCH_STATE_CORRUPT');
  });

  it('fails closed when a consume completion claim hash does not match the exact claim predecessor bytes', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const consumedOutput = await runConsumeChild(root, conversationId, null, {
      ORION_TEST_CONSUME_PREFLIGHT: 'accept',
    });
    expect(consumedOutput.code).toBe(0);
    const consumedResult = parseChildResult(consumedOutput);
    expect(consumedResult.preflightAccepted).toBe(true);

    const family = latestConsumeFamilyPaths(root, conversationId);
    const consumed = readJsonManifest(family.consumed!);
    consumed.claimSha256 = 'b'.repeat(64);
    writeJsonManifest(family.consumed!, consumed);

    const failed = await runConsumeChild(
      root,
      conversationId,
      consumedResult.adoptedRuntimeSessionId,
    );
    expect(failed.code).toBe(2);
    expect(failed.stderr).toContain('PI_PROJECT_SWITCH_STATE_CORRUPT');
  });

  it('fails closed when duplicated consume identity fields diverge between a claim and its attempt predecessor', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const seededOutput = await runConsumeChild(root, conversationId, null);
    expect(seededOutput.code).toBe(0);

    const family = latestConsumeFamilyPaths(root, conversationId);
    const claim = readJsonManifest(family.claim!);
    claim.owner.ownerToken = 'foreign-owner-token';
    writeJsonManifest(family.claim!, claim);

    const failed = await runConsumeChild(root, conversationId, null);
    expect(failed.code).toBe(2);
    expect(failed.stderr).toContain('PI_PROJECT_SWITCH_STATE_CORRUPT');
  });

  it('fails closed when a consume family contains both consumed and released terminal records', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const consumedOutput = await runConsumeChild(root, conversationId, null, {
      ORION_TEST_CONSUME_PREFLIGHT: 'accept',
    });
    expect(consumedOutput.code).toBe(0);
    const consumedResult = parseChildResult(consumedOutput);
    expect(consumedResult.preflightAccepted).toBe(true);

    const entries = readConsumeEntries(root, conversationId);
    const first = entries[0];
    if (!first) {
      throw new Error('expected consume entries');
    }
    const family = consumeFamilyPaths(root, conversationId, first.ordinal);
    const attempt = readJsonManifest(family.attempt!);
    const released = {
      ...attempt,
      schema: 'orion.pi-project-switch.consume-released',
      attemptSha256: sha256(readFileSync(family.attempt!)),
      claimSha256: sha256(readFileSync(family.claim!)),
      reason: 'tampered_extra_terminal',
    };
    writeJsonManifest(
      consumeRecordPath(root, conversationId, first.operationKey, first.ordinal, 'released'),
      released,
    );

    const failed = await runConsumeChild(
      root,
      conversationId,
      consumedResult.adoptedRuntimeSessionId,
    );
    expect(failed.code).toBe(2);
    expect(failed.stderr).toContain('PI_PROJECT_SWITCH_STATE_CORRUPT');
  });

  it('preserves the original manifestLinked:consumed fsync error while keeping the family consumed-only and resumable', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const seeded = await consumePiProjectSwitchPreparedReceipt({
      conversationId,
      incomingRuntimeSessionId: null,
      effectiveCwd: '/tmp/orion-project',
    });
    expect(seeded.status).toBe('seed');
    if (seeded.status !== 'seed') {
      throw new Error('expected seed status');
    }

    globalThis.__orionProjectSwitchFsyncFault = {
      label: 'manifestLinked:consumed',
      ordinal: 1,
    };

    let thrown: { code?: string; message?: string } | null = null;
    try {
      expect(seeded.preflightResult(true)).toBe(true);
      seeded.promptResolved();
    } catch (error) {
      thrown = error as { code?: string; message?: string };
    } finally {
      delete globalThis.__orionProjectSwitchFsyncFault;
    }

    expect(thrown).toMatchObject({
      code: 'EIO',
      message: 'injected fsync failure at manifestLinked:consumed',
    });

    const familyBeforeResume = latestConsumeFamilyPaths(root, conversationId);
    expect(familyBeforeResume.consumed).toBeTruthy();
    expect(familyBeforeResume.released).toBeNull();
    expect(consumeFamilyKinds(root, conversationId, 1)).toEqual([
      'attempt',
      'claim',
      'consumed',
    ]);
    const consumedBytesBeforeResume = readFileSync(familyBeforeResume.consumed!);
    const consumedStatBeforeResume = lstatSync(familyBeforeResume.consumed!, { bigint: true });
    expect(
      readdirSync(consumeDir(root, conversationId)).some((name) => name.endsWith('.consumed.tmp')),
    ).toBe(false);

    const resumed = await consumePiProjectSwitchPreparedReceipt({
      conversationId,
      incomingRuntimeSessionId: seeded.adoptedRuntimeSessionId,
      effectiveCwd: '/tmp/orion-project',
    });
    expect(resumed).toMatchObject({
      status: 'resume',
      adoptedRuntimeSessionId: seeded.adoptedRuntimeSessionId,
      seedPayload: null,
    });
    expect(consumeFamilyKinds(root, conversationId, 1)).toEqual([
      'attempt',
      'claim',
      'consumed',
    ]);
    expect(readConsumeEntries(root, conversationId)).toHaveLength(3);
    expect(readFileSync(familyBeforeResume.consumed!)).toEqual(consumedBytesBeforeResume);
    const consumedStatAfterResume = lstatSync(familyBeforeResume.consumed!, { bigint: true });
    expect(consumedStatAfterResume.dev).toBe(consumedStatBeforeResume.dev);
    expect(consumedStatAfterResume.ino).toBe(consumedStatBeforeResume.ino);
    expect(
      readdirSync(consumeDir(root, conversationId)).some((name) => name.endsWith('.consumed.tmp')),
    ).toBe(false);
  });

  it('preserves the original manifestTemp:consumed fsync error, never releases after prompt resolution, and resumes the exact adopted runtime on retry', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const failed = await runConsumeChild(root, conversationId, null, {
      ORION_TEST_CONSUME_PREFLIGHT: 'accept',
      ORION_TEST_APPEND_NON_HEADER_BEFORE_PROMPT_RESOLVED: '1',
      ORION_TEST_FSYNC_FAULT_JSON: JSON.stringify({
        label: 'manifestTemp:consumed',
        ordinal: 1,
      }),
    });
    expect(failed.code, failed.stderr).toBe(2);
    expect(lastStderrLine(failed)).toBe(
      'ERROR:EIO:injected fsync failure at manifestTemp:consumed',
    );

    const failedFamily = latestConsumeFamilyPaths(root, conversationId);
    expect(consumeFamilyKinds(root, conversationId, 1)).toEqual([
      'attempt',
      'claim',
    ]);
    expect(failedFamily.consumed).toBeNull();
    expect(failedFamily.released).toBeNull();
    expect(
      readdirSync(consumeDir(root, conversationId)).some((name) => name.endsWith('.consumed.tmp')),
    ).toBe(false);
    const attemptBeforeRetry = readFileSync(failedFamily.attempt!);
    const attemptStatBeforeRetry = lstatSync(failedFamily.attempt!, { bigint: true });
    const claimBeforeRetry = readFileSync(failedFamily.claim!);
    const claimStatBeforeRetry = lstatSync(failedFamily.claim!, { bigint: true });
    const failedAttempt = readJsonManifest(failedFamily.attempt!);

    const retried = await runConsumeChild(root, conversationId, null);
    expect(retried.code).toBe(0);
    expect(parseChildResult(retried)).toMatchObject({
      status: 'resume',
      adoptedRuntimeSessionId: failedAttempt.adoptedRuntimeSessionId,
    });

    expect(consumeFamilyKinds(root, conversationId, 1)).toEqual([
      'attempt',
      'claim',
      'consumed',
    ]);
    expect(readFileSync(failedFamily.attempt!)).toEqual(attemptBeforeRetry);
    expect(readFileSync(failedFamily.claim!)).toEqual(claimBeforeRetry);
    const attemptStatAfterRetry = lstatSync(failedFamily.attempt!, { bigint: true });
    expect(attemptStatAfterRetry.dev).toBe(attemptStatBeforeRetry.dev);
    expect(attemptStatAfterRetry.ino).toBe(attemptStatBeforeRetry.ino);
    const claimStatAfterRetry = lstatSync(failedFamily.claim!, { bigint: true });
    expect(claimStatAfterRetry.dev).toBe(claimStatBeforeRetry.dev);
    expect(claimStatAfterRetry.ino).toBe(claimStatBeforeRetry.ino);
    expect(readConsumeEntries(root, conversationId)).toHaveLength(3);
    expect(latestConsumeFamilyPaths(root, conversationId).ordinal).toBe(1);
  });

  it('same-process null consume resumes the exact adopted runtime after post-prompt manifestTemp:consumed failure with non-header evidence', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const seeded = await consumePiProjectSwitchPreparedReceipt({
      conversationId,
      incomingRuntimeSessionId: null,
      effectiveCwd: '/tmp/orion-project',
    });
    expect(seeded.status).toBe('seed');
    if (seeded.status !== 'seed') {
      throw new Error('expected seed status');
    }
    expect(seeded.preflightResult(true)).toBe(true);
    appendNonHeaderTurn(seeded.sessionFilePath, 'tail-same-process');

    globalThis.__orionProjectSwitchFsyncFault = {
      label: 'manifestTemp:consumed',
      ordinal: 1,
    };

    let thrown: { code?: string; message?: string } | null = null;
    try {
      seeded.promptResolved();
    } catch (error) {
      thrown = error as { code?: string; message?: string };
    } finally {
      delete globalThis.__orionProjectSwitchFsyncFault;
    }

    expect(thrown).toMatchObject({
      code: 'EIO',
      message: 'injected fsync failure at manifestTemp:consumed',
    });
    expect(consumeFamilyKinds(root, conversationId, 1)).toEqual([
      'attempt',
      'claim',
    ]);
    expect(latestConsumeFamilyPaths(root, conversationId).consumed).toBeNull();
    expect(latestConsumeFamilyPaths(root, conversationId).released).toBeNull();
    expect(seeded.releaseBeforeAcceptance('pi_session_error')).toBe(true);
    expect(consumeFamilyKinds(root, conversationId, 1)).toEqual([
      'attempt',
      'claim',
    ]);
    expect(latestConsumeFamilyPaths(root, conversationId).released).toBeNull();

    const resumed = await consumePiProjectSwitchPreparedReceipt({
      conversationId,
      incomingRuntimeSessionId: null,
      effectiveCwd: '/tmp/orion-project',
    });
    expect(resumed).toMatchObject({
      status: 'resume',
      adoptedRuntimeSessionId: seeded.adoptedRuntimeSessionId,
      seedPayload: null,
    });
    expect(consumeFamilyKinds(root, conversationId, 1)).toEqual([
      'attempt',
      'claim',
      'consumed',
    ]);
    expect(latestConsumeFamilyPaths(root, conversationId).released).toBeNull();
    expect(readConsumeEntries(root, conversationId)).toHaveLength(3);
    expect(latestConsumeFamilyPaths(root, conversationId).ordinal).toBe(1);
  });

  it('preserves the original manifestTempUnlinked:consumed fsync error while keeping the family consumed-only and resumable', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const seeded = await consumePiProjectSwitchPreparedReceipt({
      conversationId,
      incomingRuntimeSessionId: null,
      effectiveCwd: '/tmp/orion-project',
    });
    expect(seeded.status).toBe('seed');
    if (seeded.status !== 'seed') {
      throw new Error('expected seed status');
    }

    globalThis.__orionProjectSwitchFsyncFault = {
      label: 'manifestTempUnlinked:consumed',
      ordinal: 1,
    };

    let thrown: { code?: string; message?: string } | null = null;
    try {
      expect(seeded.preflightResult(true)).toBe(true);
      seeded.promptResolved();
    } catch (error) {
      thrown = error as { code?: string; message?: string };
    } finally {
      delete globalThis.__orionProjectSwitchFsyncFault;
    }

    expect(thrown).toMatchObject({
      code: 'EIO',
      message: 'injected fsync failure at manifestTempUnlinked:consumed',
    });

    const familyBeforeResume = latestConsumeFamilyPaths(root, conversationId);
    expect(familyBeforeResume.consumed).toBeTruthy();
    expect(familyBeforeResume.released).toBeNull();
    expect(consumeFamilyKinds(root, conversationId, 1)).toEqual([
      'attempt',
      'claim',
      'consumed',
    ]);
    const consumedBytesBeforeResume = readFileSync(familyBeforeResume.consumed!);
    const consumedStatBeforeResume = lstatSync(familyBeforeResume.consumed!, { bigint: true });
    expect(
      readdirSync(consumeDir(root, conversationId)).some((name) => name.endsWith('.consumed.tmp')),
    ).toBe(false);

    const resumed = await consumePiProjectSwitchPreparedReceipt({
      conversationId,
      incomingRuntimeSessionId: seeded.adoptedRuntimeSessionId,
      effectiveCwd: '/tmp/orion-project',
    });
    expect(resumed).toMatchObject({
      status: 'resume',
      adoptedRuntimeSessionId: seeded.adoptedRuntimeSessionId,
      seedPayload: null,
    });
    expect(consumeFamilyKinds(root, conversationId, 1)).toEqual([
      'attempt',
      'claim',
      'consumed',
    ]);
    expect(readConsumeEntries(root, conversationId)).toHaveLength(3);
    expect(readFileSync(familyBeforeResume.consumed!)).toEqual(consumedBytesBeforeResume);
    const consumedStatAfterResume = lstatSync(familyBeforeResume.consumed!, { bigint: true });
    expect(consumedStatAfterResume.dev).toBe(consumedStatBeforeResume.dev);
    expect(consumedStatAfterResume.ino).toBe(consumedStatBeforeResume.ino);
  });

  it('treats a recoverable consumed temp observed during unwind as consumed-only and never releases it', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const seeded = await consumePiProjectSwitchPreparedReceipt({
      conversationId,
      incomingRuntimeSessionId: null,
      effectiveCwd: '/tmp/orion-project',
    });
    expect(seeded.status).toBe('seed');
    if (seeded.status !== 'seed') {
      throw new Error('expected seed status');
    }

    const seamError = Object.assign(new Error('recoverable consumed temp during unwind'), {
      code: 'RECOVERABLE_CONSUMED_TEMP',
    });
    globalThis.__orionProjectSwitchConsumePublicationSeam = (stage) => {
      if (stage === 'consumedTempFlushedBeforeFinalLink') {
        throw seamError;
      }
    };

    let thrown: unknown = null;
    try {
      expect(seeded.preflightResult(true)).toBe(true);
      seeded.promptResolved();
    } catch (error) {
      thrown = error;
    } finally {
      delete globalThis.__orionProjectSwitchConsumePublicationSeam;
    }

    expect(thrown).toBe(seamError);

    const family = latestConsumeFamilyPaths(root, conversationId);
    expect(consumeFamilyKinds(root, conversationId, 1)).toEqual([
      'attempt',
      'claim',
      'consumed',
    ]);
    expect(family.released).toBeNull();
    expect(
      readdirSync(consumeDir(root, conversationId)).some((name) => name.endsWith('.consumed.tmp')),
    ).toBe(false);
    const consumedBytesBeforeReleaseAttempt = readFileSync(family.consumed!);
    const consumedStatBeforeReleaseAttempt = lstatSync(family.consumed!, { bigint: true });

    expect(seeded.releaseBeforeAcceptance('preflight_cancelled')).toBe(true);
    expect(consumeFamilyKinds(root, conversationId, 1)).toEqual([
      'attempt',
      'claim',
      'consumed',
    ]);
    expect(family.released).toBeNull();
    expect(readFileSync(family.consumed!)).toEqual(consumedBytesBeforeReleaseAttempt);
    const consumedStatAfterReleaseAttempt = lstatSync(family.consumed!, { bigint: true });
    expect(consumedStatAfterReleaseAttempt.dev).toBe(consumedStatBeforeReleaseAttempt.dev);
    expect(consumedStatAfterReleaseAttempt.ino).toBe(consumedStatBeforeReleaseAttempt.ino);

    const resumed = await consumePiProjectSwitchPreparedReceipt({
      conversationId,
      incomingRuntimeSessionId: seeded.adoptedRuntimeSessionId,
      effectiveCwd: '/tmp/orion-project',
    });
    expect(resumed).toMatchObject({
      status: 'resume',
      adoptedRuntimeSessionId: seeded.adoptedRuntimeSessionId,
    });
  });

  it('resumes the canonical consumed family through its adopted runtime when the caller retries with a null runtime id', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const consumedOutput = await runConsumeChild(root, conversationId, null, {
      ORION_TEST_CONSUME_PREFLIGHT: 'accept',
    });
    expect(consumedOutput.code).toBe(0);
    const consumedResult = parseChildResult(consumedOutput);
    expect(consumedResult.preflightAccepted).toBe(true);

    const family = latestConsumeFamilyPaths(root, conversationId);
    const consumedBytesBefore = readFileSync(family.consumed!);
    const consumedStatBefore = lstatSync(family.consumed!, { bigint: true });

    await expect(
      consumePiProjectSwitchPreparedReceipt({
        conversationId,
        incomingRuntimeSessionId: null,
        effectiveCwd: '/tmp/orion-project',
      }),
    ).resolves.toMatchObject({
      status: 'resume',
      adoptedRuntimeSessionId: consumedResult.adoptedRuntimeSessionId,
      seedPayload: null,
      canonicalTransition: expect.objectContaining({
        expectedRuntimeSessionId: EXPECTED_ID,
        adoptedRuntimeSessionId: consumedResult.adoptedRuntimeSessionId,
      }),
    });

    expect(consumeFamilyKinds(root, conversationId, 1)).toEqual([
      'attempt',
      'claim',
      'consumed',
    ]);
    expect(readConsumeEntries(root, conversationId)).toHaveLength(3);
    expect(family.released).toBeNull();
    expect(readFileSync(family.consumed!)).toEqual(consumedBytesBefore);
    const consumedStatAfter = lstatSync(family.consumed!, { bigint: true });
    expect(consumedStatAfter.dev).toBe(consumedStatBefore.dev);
    expect(consumedStatAfter.ino).toBe(consumedStatBefore.ino);
  });

  it('seeds once from a prepared receipt, then resumes only through the adopted runtime id', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const seeded = await consumePiProjectSwitchPreparedReceipt({
      conversationId,
      incomingRuntimeSessionId: null,
      effectiveCwd: '/tmp/orion-project',
    });
    expect(seeded.status).toBe('seed');
    if (seeded.status !== 'seed') {
      throw new Error('expected seed status');
    }
    expect(seeded.seedPayload).toContain('hello');

    await expect(
      consumePiProjectSwitchPreparedReceipt({
        conversationId,
        incomingRuntimeSessionId: EXPECTED_ID,
        effectiveCwd: '/tmp/orion-project',
      }),
    ).rejects.toMatchObject({ code: PROJECT_SWITCH_PENDING });

    expect(seeded.preflightResult(true)).toBe(true);
    expect(seeded.promptResolved()).toBe(true);

    const resumed = await consumePiProjectSwitchPreparedReceipt({
      conversationId,
      incomingRuntimeSessionId: seeded.adoptedRuntimeSessionId,
      effectiveCwd: '/tmp/orion-project',
    });
    expect(resumed).toMatchObject({
      status: 'resume',
      adoptedRuntimeSessionId: seeded.adoptedRuntimeSessionId,
      seedPayload: null,
    });

    await expect(
      consumePiProjectSwitchPreparedReceipt({
        conversationId,
        incomingRuntimeSessionId: EXPECTED_ID,
        effectiveCwd: '/tmp/orion-project',
      }),
    ).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_RUNTIME_MISMATCH' });
  });

  it('releases a cancelled preflight and allocates a fresh adopted runtime on retry', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const first = await consumePiProjectSwitchPreparedReceipt({
      conversationId,
      incomingRuntimeSessionId: null,
      effectiveCwd: '/tmp/orion-project',
    });
    expect(first.status).toBe('seed');
    if (first.status !== 'seed') {
      throw new Error('expected seed status');
    }
    expect(first.preflightResult(false)).toBe(false);

    const second = await consumePiProjectSwitchPreparedReceipt({
      conversationId,
      incomingRuntimeSessionId: null,
      effectiveCwd: '/tmp/orion-project',
    });
    expect(second.status).toBe('seed');
    if (second.status !== 'seed') {
      throw new Error('expected seed status');
    }
    expect(second.adoptedRuntimeSessionId).not.toBe(first.adoptedRuntimeSessionId);
  });

  it('resumes the exact consumed adopted family without reseeding once the canonical mirror has advanced onto the adopted runtime', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const seeded = await consumePiProjectSwitchPreparedReceipt({
      conversationId,
      incomingRuntimeSessionId: null,
      effectiveCwd: '/tmp/orion-project',
    });
    expect(seeded.status).toBe('seed');
    if (seeded.status !== 'seed') {
      throw new Error('expected seed status');
    }
    expect(seeded.preflightResult(true)).toBe(true);
    expect(seeded.promptResolved()).toBe(true);
    expect(seeded.promptResolved()).toBe(true);

    await writeCanonicalTransitionTurn(
      root,
      conversationId,
      seeded.adoptedRuntimeSessionId,
      seeded.canonicalTransition!,
    );

    await expect(
      consumePiProjectSwitchPreparedReceipt({
        conversationId,
        incomingRuntimeSessionId: seeded.adoptedRuntimeSessionId,
        effectiveCwd: '/tmp/orion-project',
      }),
    ).resolves.toMatchObject({
      status: 'resume',
      adoptedRuntimeSessionId: seeded.adoptedRuntimeSessionId,
      seedPayload: null,
      canonicalTransition: null,
    });

    await expect(
      consumePiProjectSwitchPreparedReceipt({
        conversationId,
        incomingRuntimeSessionId: null,
        effectiveCwd: '/tmp/orion-project',
      }),
    ).resolves.toMatchObject({
      status: 'resume',
      adoptedRuntimeSessionId: seeded.adoptedRuntimeSessionId,
      seedPayload: null,
      canonicalTransition: null,
    });
  });

  it('fails closed when the adopted runtime exists without a persisted project-switch proof', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const seeded = await consumePiProjectSwitchPreparedReceipt({
      conversationId,
      incomingRuntimeSessionId: null,
      effectiveCwd: '/tmp/orion-project',
    });
    expect(seeded.status).toBe('seed');
    if (seeded.status !== 'seed') {
      throw new Error('expected seed status');
    }
    expect(seeded.preflightResult(true)).toBe(true);
    expect(seeded.promptResolved()).toBe(true);

    clearContext(conversationId);
    recordPiCompletedTurn({
      conversationId,
      requestId: 'request_adopted_equal_count',
      runtimeSessionId: seeded.adoptedRuntimeSessionId,
      userContent: 'different prefix user',
      assistantContent: 'different prefix assistant',
    });
    await flushAll();

    await expect(
      consumePiProjectSwitchPreparedReceipt({
        conversationId,
        incomingRuntimeSessionId: seeded.adoptedRuntimeSessionId,
        effectiveCwd: '/tmp/orion-project',
      }),
    ).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_STATE_CORRUPT' });
  });

  it.each([
    ['wrong operation key', (proof: Record<string, unknown>) => {
      proof.operationKey = 'b'.repeat(64);
    }],
    ['wrong expected runtime id', (proof: Record<string, unknown>) => {
      proof.expectedRuntimeSessionId = NEXT_ID;
    }],
    ['wrong prepared turn count', (proof: Record<string, unknown>) => {
      proof.preparedTurnCount = 1;
    }],
    ['wrong prepared turns hash', (proof: Record<string, unknown>) => {
      proof.preparedTurnsSha256 = 'c'.repeat(64);
    }],
    ['wrong prepared seed payload hash', (proof: Record<string, unknown>) => {
      proof.preparedSeedPayloadSha256 = 'd'.repeat(64);
    }],
  ])('fails closed when the adopted runtime carries a persisted proof with %s', async (_label, mutateProof) => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const seeded = await consumePiProjectSwitchPreparedReceipt({
      conversationId,
      incomingRuntimeSessionId: null,
      effectiveCwd: '/tmp/orion-project',
    });
    expect(seeded.status).toBe('seed');
    if (seeded.status !== 'seed') {
      throw new Error('expected seed status');
    }
    expect(seeded.preflightResult(true)).toBe(true);
    expect(seeded.promptResolved()).toBe(true);

    await writeCanonicalTransitionTurn(
      root,
      conversationId,
      seeded.adoptedRuntimeSessionId,
      seeded.canonicalTransition!,
      'request_adopted_foreign_prefix_1',
      'foreign prefix user',
      'foreign prefix assistant',
    );
    mutateStoredTransitionProof(root, conversationId, mutateProof);
    resetContext();
    configureContext({ contextDir: join(root, 'context'), debounceMs: 60_000 });

    await expect(
      consumePiProjectSwitchPreparedReceipt({
        conversationId,
        incomingRuntimeSessionId: seeded.adoptedRuntimeSessionId,
        effectiveCwd: '/tmp/orion-project',
      }),
    ).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_STATE_CORRUPT' });
  });

  it('fails closed when the canonical transition has advanced but the consumed receipt is missing', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const seeded = await consumePiProjectSwitchPreparedReceipt({
      conversationId,
      incomingRuntimeSessionId: null,
      effectiveCwd: '/tmp/orion-project',
    });
    expect(seeded.status).toBe('seed');
    if (seeded.status !== 'seed') {
      throw new Error('expected seed status');
    }
    expect(seeded.preflightResult(true)).toBe(true);
    expect(seeded.promptResolved()).toBe(true);

    await writeCanonicalTransitionTurn(
      root,
      conversationId,
      seeded.adoptedRuntimeSessionId,
      seeded.canonicalTransition!,
    );

    const consumeDir = join(root, 'pi-project-switch-consume', conversationId);
    const consumedPath = join(
      consumeDir,
      readdirSync(consumeDir).find((name) => name.endsWith('.consumed.json'))!,
    );
    rmSync(consumedPath);

    await expect(
      consumePiProjectSwitchPreparedReceipt({
        conversationId,
        incomingRuntimeSessionId: seeded.adoptedRuntimeSessionId,
        effectiveCwd: '/tmp/orion-project',
      }),
    ).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_STATE_CORRUPT' });
  });

  it('treats the current pending prepared receipt as authoritative over an older consumed family', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const firstSwitch = await consumePiProjectSwitchPreparedReceipt({
      conversationId,
      incomingRuntimeSessionId: null,
      effectiveCwd: '/tmp/orion-project',
    });
    expect(firstSwitch.status).toBe('seed');
    if (firstSwitch.status !== 'seed') {
      throw new Error('expected seed status');
    }
    expect(firstSwitch.preflightResult(true)).toBe(true);
    expect(firstSwitch.promptResolved()).toBe(true);

    await writeCanonicalTransitionTurn(
      root,
      conversationId,
      firstSwitch.adoptedRuntimeSessionId,
      firstSwitch.canonicalTransition!,
    );
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: firstSwitch.adoptedRuntimeSessionId,
    });

    await expect(
      consumePiProjectSwitchPreparedReceipt({
        conversationId,
        incomingRuntimeSessionId: firstSwitch.adoptedRuntimeSessionId,
        effectiveCwd: '/tmp/orion-project',
      }),
    ).rejects.toMatchObject({ code: PROJECT_SWITCH_PENDING });

    const secondSwitch = await consumePiProjectSwitchPreparedReceipt({
      conversationId,
      incomingRuntimeSessionId: null,
      effectiveCwd: '/tmp/orion-project',
    });
    expect(secondSwitch.status).toBe('seed');
    if (secondSwitch.status !== 'seed') {
      throw new Error('expected second seed status');
    }
    const resumed = await consumePiProjectSwitchPreparedReceipt({
      conversationId,
      incomingRuntimeSessionId: secondSwitch.adoptedRuntimeSessionId,
      effectiveCwd: '/tmp/orion-project',
    });
    expect(resumed).toMatchObject({
      status: 'resume',
      adoptedRuntimeSessionId: secondSwitch.adoptedRuntimeSessionId,
    });

    await expect(
      consumePiProjectSwitchPreparedReceipt({
        conversationId,
        incomingRuntimeSessionId: firstSwitch.adoptedRuntimeSessionId,
        effectiveCwd: '/tmp/orion-project',
      }),
    ).rejects.toMatchObject({ code: PROJECT_SWITCH_PENDING });
  });

  it('recovers a switch-2 temp-only attempt while retaining a completed switch-1 family from a prior operation', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const firstSwitch = await completeProjectSwitchAndPrepareNext(
      root,
      conversationId,
      EXPECTED_ID,
      'request_switch_1',
    );
    const firstOperationKey = projectSwitchOperationKey(conversationId, EXPECTED_ID);
    const secondOperationKey = projectSwitchOperationKey(
      conversationId,
      firstSwitch.adoptedRuntimeSessionId,
    );
    const firstFamilySnapshot = snapshotConsumeOperationFamily(
      root,
      conversationId,
      firstOperationKey,
      1,
    );
    const crashed = await runConsumeChild(root, conversationId, null, {
      ORION_TEST_CONSUME_PUBLICATION_SEAM_JSON: JSON.stringify({
        stage: 'attemptTempFlushedBeforeFinalLink',
        action: 'exit',
        exitCode: 73,
      }),
    });
    expect(crashed.code).toBe(73);

    const secondAttemptTempEntry = readdirSync(consumeDir(root, conversationId)).find(
      (name) =>
        name.startsWith(`.${secondOperationKey}.1.attempt.json.`) &&
        name.endsWith('.attempt.tmp'),
    );
    expect(secondAttemptTempEntry).toBeTruthy();
    const secondAttemptTempPath = join(consumeDir(root, conversationId), secondAttemptTempEntry!);
    const secondAttemptTempBytes = readFileSync(secondAttemptTempPath);
    const secondAttemptTempStat = lstatSync(secondAttemptTempPath, { bigint: true });

    expect(consumeOperationFamilyKinds(root, conversationId, firstOperationKey, 1)).toEqual([
      'attempt',
      'claim',
      'consumed',
    ]);
    expect(consumeOperationFamilyPaths(root, conversationId, firstOperationKey, 1).released).toBeNull();
    expect(consumeOperationFamilyKinds(root, conversationId, secondOperationKey, 1)).toEqual([]);

    const retried = await consumePiProjectSwitchPreparedReceipt({
      conversationId,
      incomingRuntimeSessionId: null,
      effectiveCwd: '/tmp/orion-project',
    });
    expect(retried.status).toBe('seed');
    if (retried.status !== 'seed') {
      throw new Error('expected retry seed status');
    }

    expectConsumeOperationFamilySnapshotUnchanged(
      root,
      conversationId,
      firstOperationKey,
      1,
      firstFamilySnapshot,
    );
    expect(consumeOperationFamilyKinds(root, conversationId, firstOperationKey, 1)).toEqual([
      'attempt',
      'claim',
      'consumed',
    ]);
    expect(consumeOperationFamilyPaths(root, conversationId, firstOperationKey, 1).released).toBeNull();
    expect(consumeOperationFamilyKinds(root, conversationId, secondOperationKey, 1)).toEqual([
      'attempt',
      'released',
    ]);
    expect(consumeOperationFamilyKinds(root, conversationId, secondOperationKey, 2)).toEqual([
      'attempt',
      'claim',
    ]);
    expect(existsSync(secondAttemptTempPath)).toBe(false);

    const recoveredSecondAttempt = consumeOperationFamilyPaths(
      root,
      conversationId,
      secondOperationKey,
      1,
    ).attempt;
    expect(recoveredSecondAttempt).toBeTruthy();
    expect(readFileSync(recoveredSecondAttempt!)).toEqual(secondAttemptTempBytes);
    const recoveredSecondAttemptStat = lstatSync(recoveredSecondAttempt!, { bigint: true });
    expect(recoveredSecondAttemptStat.dev).toBe(secondAttemptTempStat.dev);
    expect(recoveredSecondAttemptStat.ino).toBe(secondAttemptTempStat.ino);

    const releasedAttemptRecord = readJsonManifest(recoveredSecondAttempt!);
    expect(releasedAttemptRecord.operationKey).toBe(secondOperationKey);
    expect(releasedAttemptRecord.attemptOrdinal).toBe(1);
    expect(releasedAttemptRecord.expectedRuntimeSessionId).toBe(
      firstSwitch.adoptedRuntimeSessionId,
    );

    const activeSecondAttempt = consumeOperationFamilyPaths(
      root,
      conversationId,
      secondOperationKey,
      2,
    ).attempt;
    expect(activeSecondAttempt).toBeTruthy();
    const activeSecondAttemptRecord = readJsonManifest(activeSecondAttempt!);
    expect(activeSecondAttemptRecord.operationKey).toBe(secondOperationKey);
    expect(activeSecondAttemptRecord.attemptOrdinal).toBe(2);
    expect(activeSecondAttemptRecord.adoptedRuntimeSessionId).toBe(retried.adoptedRuntimeSessionId);
  });

  it('fails closed when a disconnected completed foreign operation is retained alongside the recovering chain', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const firstSwitch = await consumePreparedProjectSwitchWithCanonicalTransition(
      root,
      conversationId,
      'request_disconnected_switch_1',
    );
    await resetCanonicalRuntimeContext(root, conversationId, DISCONNECTED_ID);
    resetSessionDirectoryToSingleRuntime(root, conversationId, DISCONNECTED_ID);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: DISCONNECTED_ID,
    });
    await consumePreparedProjectSwitchWithCanonicalTransition(
      root,
      conversationId,
      'request_disconnected_foreign',
    );
    await resetCanonicalRuntimeContext(
      root,
      conversationId,
      firstSwitch.adoptedRuntimeSessionId,
    );
    resetSessionDirectoryToSingleRuntime(
      root,
      conversationId,
      firstSwitch.adoptedRuntimeSessionId,
    );
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: firstSwitch.adoptedRuntimeSessionId,
    });

    const crashed = await runConsumeChild(root, conversationId, null, {
      ORION_TEST_CONSUME_PUBLICATION_SEAM_JSON: JSON.stringify({
        stage: 'attemptTempFlushedBeforeFinalLink',
        action: 'exit',
        exitCode: 73,
      }),
    });
    expect(crashed.code).toBe(73);

    await expect(
      consumePiProjectSwitchPreparedReceipt({
        conversationId,
        incomingRuntimeSessionId: null,
        effectiveCwd: '/tmp/orion-project',
      }),
    ).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_STATE_CORRUPT' });
  });

  it('fails closed when retained foreign operations introduce a duplicate feeder into the recovering expected runtime lineage', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const firstSwitch = await completeProjectSwitchAndPrepareNext(
      root,
      conversationId,
      EXPECTED_ID,
      'request_branch_switch_1',
    );
    const secondSwitch = await consumePreparedProjectSwitchWithCanonicalTransition(
      root,
      conversationId,
      'request_branch_switch_2',
    );
    await resetCanonicalRuntimeContext(root, conversationId, BRANCH_ID);
    resetSessionDirectoryToSingleRuntime(root, conversationId, BRANCH_ID);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: BRANCH_ID,
    });
    const branchSwitch = await consumePreparedProjectSwitchWithCanonicalTransition(
      root,
      conversationId,
      'request_branch_foreign',
    );
    const branchOperationKey = projectSwitchOperationKey(conversationId, BRANCH_ID);
    await resetCanonicalRuntimeContext(
      root,
      conversationId,
      secondSwitch.adoptedRuntimeSessionId,
    );
    resetSessionDirectoryToSingleRuntime(
      root,
      conversationId,
      secondSwitch.adoptedRuntimeSessionId,
    );
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: secondSwitch.adoptedRuntimeSessionId,
    });

    const crashed = await runConsumeChild(root, conversationId, null, {
      ORION_TEST_CONSUME_PUBLICATION_SEAM_JSON: JSON.stringify({
        stage: 'attemptTempFlushedBeforeFinalLink',
        action: 'exit',
        exitCode: 73,
      }),
    });
    expect(crashed.code).toBe(73);
    rewriteCompletedConsumeFamilyAdoptedRuntimeSessionId(
      root,
      conversationId,
      branchOperationKey,
      1,
      secondSwitch.adoptedRuntimeSessionId,
    );
    expect(branchSwitch.adoptedRuntimeSessionId).not.toBe(secondSwitch.adoptedRuntimeSessionId);

    await expect(
      consumePiProjectSwitchPreparedReceipt({
        conversationId,
        incomingRuntimeSessionId: null,
        effectiveCwd: '/tmp/orion-project',
      }),
    ).rejects.toMatchObject({ code: 'PI_PROJECT_SWITCH_STATE_CORRUPT' });

    expect(projectSwitchOperationKey(conversationId, firstSwitch.adoptedRuntimeSessionId)).not.toBe(
      branchOperationKey,
    );
  });

  it('admits one unambiguous completed foreign chain when switch 3 recovers a temp-only attempt', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const firstSwitch = await completeProjectSwitchAndPrepareNext(
      root,
      conversationId,
      EXPECTED_ID,
      'request_chain_switch_1',
    );
    const secondSwitch = await consumePreparedProjectSwitchWithCanonicalTransition(
      root,
      conversationId,
      'request_chain_switch_2',
    );
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: secondSwitch.adoptedRuntimeSessionId,
    });

    const firstOperationKey = projectSwitchOperationKey(conversationId, EXPECTED_ID);
    const secondOperationKey = projectSwitchOperationKey(
      conversationId,
      firstSwitch.adoptedRuntimeSessionId,
    );
    const thirdOperationKey = projectSwitchOperationKey(
      conversationId,
      secondSwitch.adoptedRuntimeSessionId,
    );
    const crashed = await runConsumeChild(root, conversationId, null, {
      ORION_TEST_CONSUME_PUBLICATION_SEAM_JSON: JSON.stringify({
        stage: 'attemptTempFlushedBeforeFinalLink',
        action: 'exit',
        exitCode: 73,
      }),
    });
    expect(crashed.code).toBe(73);

    const thirdAttemptTempEntry = readdirSync(consumeDir(root, conversationId)).find(
      (name) =>
        name.startsWith(`.${thirdOperationKey}.1.attempt.json.`) &&
        name.endsWith('.attempt.tmp'),
    );
    expect(thirdAttemptTempEntry).toBeTruthy();

    const retried = await consumePiProjectSwitchPreparedReceipt({
      conversationId,
      incomingRuntimeSessionId: null,
      effectiveCwd: '/tmp/orion-project',
    });
    expect(retried.status).toBe('seed');
    if (retried.status !== 'seed') {
      throw new Error('expected third seed status');
    }

    expect(consumeOperationFamilyKinds(root, conversationId, firstOperationKey, 1)).toEqual([
      'attempt',
      'claim',
      'consumed',
    ]);
    expect(consumeOperationFamilyKinds(root, conversationId, secondOperationKey, 1)).toEqual([
      'attempt',
      'claim',
      'consumed',
    ]);
    expect(consumeOperationFamilyKinds(root, conversationId, thirdOperationKey, 1)).toEqual([
      'attempt',
      'released',
    ]);
    expect(consumeOperationFamilyKinds(root, conversationId, thirdOperationKey, 2)).toEqual([
      'attempt',
      'claim',
    ]);
  });

  it('binds the consume attempt and adopted header to the caller effective cwd', async () => {
    writeSession(root, conversationId);
    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: EXPECTED_ID,
    });

    const seeded = await consumePiProjectSwitchPreparedReceipt({
      conversationId,
      incomingRuntimeSessionId: null,
      effectiveCwd: '/tmp/not-the-process-cwd',
    });
    expect(seeded.status).toBe('seed');
    if (seeded.status !== 'seed') {
      throw new Error('expected seed status');
    }

    const consumeDir = join(root, 'pi-project-switch-consume', conversationId);
    const attemptName = readdirSync(consumeDir).find((name) => name.endsWith('.attempt.json'));
    expect(attemptName).toBeTruthy();
    const attemptRecord = JSON.parse(
      readFileSync(join(consumeDir, attemptName!), 'utf8').trim(),
    );
    expect(attemptRecord.effectiveCwd).toBe('/tmp/not-the-process-cwd');

    const sessionHeader = readFileSync(seeded.sessionFilePath, 'utf8').split('\n')[0];
    expect(sessionHeader).toContain('"cwd":"/tmp/not-the-process-cwd"');
  });
});
