import { existsSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  _configure as configureContext,
} from '../../../../../src-tauri/sidecar/query/conversation-context.mjs';

const root = process.env.ORION_APP_DATA_DIR;
const conversationId = process.env.ORION_TEST_CONVERSATION_ID;
const mode = process.env.ORION_TEST_MODE || 'archive';
const expectedRuntimeSessionId = process.env.ORION_TEST_EXPECTED_RUNTIME_ID === '__NULL__'
  ? null
  : process.env.ORION_TEST_EXPECTED_RUNTIME_ID;
const incomingRuntimeSessionId = process.env.ORION_TEST_INCOMING_RUNTIME_ID === '__NULL__'
  ? null
  : process.env.ORION_TEST_INCOMING_RUNTIME_ID;
const effectiveCwd = process.env.ORION_TEST_EFFECTIVE_CWD || '/tmp/orion-project';
const crashStage = process.env.ORION_TEST_CRASH_STAGE || null;
const failNextFsyncStage = process.env.ORION_TEST_FAIL_NEXT_FSYNC_STAGE || null;
const fsyncFaultJson = process.env.ORION_TEST_FSYNC_FAULT_JSON || null;
const startBarrierDir = process.env.ORION_TEST_START_BARRIER_DIR || null;
const holdAfterResultDir = process.env.ORION_TEST_HOLD_AFTER_RESULT_DIR || null;
const consumePreflight = process.env.ORION_TEST_CONSUME_PREFLIGHT || 'none';
const consumeStageExit = process.env.ORION_TEST_CONSUME_STAGE_EXIT || null;
const consumeStageExitCode = Number.isSafeInteger(Number(process.env.ORION_TEST_CONSUME_EXIT_CODE))
  ? Number(process.env.ORION_TEST_CONSUME_EXIT_CODE)
  : 73;
const tempOwnerToken = process.env.ORION_TEST_TEMP_OWNER_TOKEN || 'temp-owner-token';
const tempOwnerAction = process.env.ORION_TEST_TEMP_OWNER_ACTION || 'hold';
const tempOwnerCreatedBarrierDir = process.env.ORION_TEST_TEMP_OWNER_CREATED_BARRIER_DIR || null;
const tempOwnerActionBarrierDir = process.env.ORION_TEST_TEMP_OWNER_ACTION_BARRIER_DIR || null;
const tempOwnerOutsideLinkPath = process.env.ORION_TEST_TEMP_OWNER_OUTSIDE_LINK_PATH || null;
const tempOwnerLinkFinal = process.env.ORION_TEST_TEMP_OWNER_LINK_FINAL === '1';
const emitErrorStack = process.env.ORION_TEST_ERROR_STACK === '1';
const processLockSeamJson = process.env.ORION_TEST_PROCESS_LOCK_SEAM_JSON || null;
const consumePublicationSeamJson = process.env.ORION_TEST_CONSUME_PUBLICATION_SEAM_JSON || null;
const appendNonHeaderBeforePromptResolved =
  process.env.ORION_TEST_APPEND_NON_HEADER_BEFORE_PROMPT_RESOLVED === '1';

if (fsyncFaultJson) {
  let parsed;
  try {
    parsed = JSON.parse(fsyncFaultJson);
  } catch (error) {
    process.stderr.write(
      `ERROR:INVALID_FSYNC_FAULT_JSON:${error?.message ?? 'invalid fsync fault json'}\n`,
    );
    process.exit(2);
  }
  globalThis.__orionProjectSwitchFsyncFault = {
    label: typeof parsed?.label === 'string' ? parsed.label : null,
    ordinal: Number.isSafeInteger(parsed?.ordinal) ? parsed.ordinal : 1,
  };
}

if (processLockSeamJson) {
  let parsed;
  try {
    parsed = JSON.parse(processLockSeamJson);
  } catch (error) {
    process.stderr.write(
      `ERROR:INVALID_PROCESS_LOCK_SEAM_JSON:${error?.message ?? 'invalid process lock seam json'}\n`,
    );
    process.exit(2);
  }
  globalThis.__orionProjectSwitchProcessLockSeam = {
    stage: typeof parsed?.stage === 'string' ? parsed.stage : null,
    dir: typeof parsed?.dir === 'string' ? parsed.dir : null,
    waitStages: Array.isArray(parsed?.waitStages)
      ? parsed.waitStages.filter((stage) => typeof stage === 'string')
      : null,
    signalStage: typeof parsed?.signalStage === 'string' ? parsed.signalStage : null,
    signalStages: Array.isArray(parsed?.signalStages)
      ? parsed.signalStages.filter((stage) => typeof stage === 'string')
      : null,
  };
}

if (consumeStageExit) {
  globalThis.__orionProjectSwitchConsumePublicationSeam = (stage) => {
    if (stage === consumeStageExit) {
      process.exit(consumeStageExitCode);
    }
  };
} else if (consumePublicationSeamJson) {
  let parsed;
  try {
    parsed = JSON.parse(consumePublicationSeamJson);
  } catch (error) {
    process.stderr.write(
      `ERROR:INVALID_CONSUME_PUBLICATION_SEAM_JSON:${error?.message ?? 'invalid consume publication seam json'}\n`,
    );
    process.exit(2);
  }
  globalThis.__orionProjectSwitchConsumePublicationSeam = (stage) => {
    if (stage === parsed?.stage && parsed?.action === 'exit') {
      process.exit(Number.isSafeInteger(parsed?.exitCode) ? parsed.exitCode : 73);
    }
  };
}

async function waitForStartBarrier() {
  if (!startBarrierDir) return;
  await waitForBarrier(startBarrierDir);
}

async function waitForBarrier(barrierDir) {
  if (!barrierDir) return;
  mkdirSync(barrierDir, { recursive: true });
  writeFileSync(join(barrierDir, `${process.pid}.ready`), `${process.pid}\n`);
  const goPath = join(barrierDir, 'go');
  while (!existsSync(goPath)) {
    await new Promise((resolveBarrier) => setTimeout(resolveBarrier, 10));
  }
}

function serializeResult(result) {
  const payload = {
    status: result?.status,
    adoptedRuntimeSessionId: result?.adoptedRuntimeSessionId ?? null,
    seedPayload: result?.seedPayload ?? null,
    sessionFilePath: result?.sessionFilePath ?? null,
    canonicalTransition: result?.canonicalTransition ?? null,
  };
  if (result?.status === 'seed') {
    if (consumePreflight === 'accept') {
      payload.preflightAccepted = result.preflightResult(true);
      if (
        payload.preflightAccepted === true &&
        appendNonHeaderBeforePromptResolved &&
        typeof result.sessionFilePath === 'string' &&
        result.sessionFilePath.length > 0
      ) {
        appendNonHeaderTurn(result.sessionFilePath);
      }
      if (payload.preflightAccepted === true && typeof result.promptResolved === 'function') {
        payload.promptResolved = result.promptResolved();
      }
    } else if (consumePreflight === 'cancel') {
      payload.preflightAccepted = result.preflightResult(false);
    }
  }
  return payload;
}

function appendNonHeaderTurn(sessionFilePath) {
  const existing = readFileSync(sessionFilePath);
  const tail = Buffer.from(`${JSON.stringify({
    type: 'message',
    id: `tail-${process.pid}`,
    parentId: 'project-switch-tail',
    timestamp: '2026-07-23T00:00:02.000Z',
    message: {
      role: 'assistant',
      content: 'tail',
      timestamp: 2,
    },
  })}\n`);
  writeFileSync(sessionFilePath, Buffer.concat([existing, tail]));
}

function processLockBytes(pid, ownerToken) {
  return Buffer.from(`${JSON.stringify({
    schema: 'orion.pi-project-switch.publication-lock',
    version: 1,
    operationKey: 'a'.repeat(64),
    ownerToken,
    pid,
  })}\n`);
}

async function runTempOwnerFixture() {
  const lockDir = join(root, 'pi-project-switch-locks', conversationId);
  mkdirSync(lockDir, { recursive: true });
  const tempPath = join(
    lockDir,
    `.publication.lock.json.${process.pid}.${tempOwnerToken}.tmp`,
  );
  const finalPath = join(lockDir, 'publication.lock.json');
  writeFileSync(tempPath, processLockBytes(process.pid, tempOwnerToken));
  if (tempOwnerLinkFinal) {
    linkSync(tempPath, finalPath);
  }
  if (tempOwnerOutsideLinkPath) {
    writeFileSync(tempOwnerOutsideLinkPath, '');
    rmSync(tempOwnerOutsideLinkPath);
    linkSync(tempPath, tempOwnerOutsideLinkPath);
  }
  await waitForBarrier(tempOwnerCreatedBarrierDir);
  if (tempOwnerAction === 'remove_temp') {
    await waitForBarrier(tempOwnerActionBarrierDir);
    rmSync(tempPath);
    if (tempOwnerOutsideLinkPath && existsSync(tempOwnerOutsideLinkPath)) {
      rmSync(tempOwnerOutsideLinkPath);
    }
    if (tempOwnerLinkFinal && existsSync(finalPath)) {
      rmSync(finalPath);
    }
    return {
      status: 'temp-owner-removed',
      tempPath,
      finalPath: tempOwnerLinkFinal ? finalPath : null,
      outsideLinkPath: tempOwnerOutsideLinkPath,
    };
  }
  if (tempOwnerAction === 'unlink_final') {
    await waitForBarrier(tempOwnerActionBarrierDir);
    if (existsSync(finalPath)) {
      rmSync(finalPath);
    }
    return {
      status: 'temp-owner-final-unlinked',
      tempPath,
      finalPath,
      outsideLinkPath: tempOwnerOutsideLinkPath,
    };
  }
  await waitForBarrier(tempOwnerActionBarrierDir);
  return {
    status: 'temp-owner-held',
    tempPath,
    finalPath: tempOwnerLinkFinal ? finalPath : null,
    outsideLinkPath: tempOwnerOutsideLinkPath,
  };
}

configureContext({ contextDir: join(root, 'context'), debounceMs: 60_000 });

const {
  archivePiProjectSwitchPersistence,
  consumePiProjectSwitchPreparedReceipt,
} = await import('../../../../../src-tauri/sidecar/engine/pi-project-switch-state.mjs');

try {
  await waitForStartBarrier();
  const result = mode === 'consume'
    ? await consumePiProjectSwitchPreparedReceipt({
        conversationId,
        incomingRuntimeSessionId,
        effectiveCwd,
      })
    : mode === 'temp-owner'
      ? await runTempOwnerFixture()
      : await archivePiProjectSwitchPersistence({
          conversationId,
          expectedRuntimeSessionId,
          onStage(stage) {
            if (stage === crashStage) process.exit(73);
            if (stage === failNextFsyncStage) {
              globalThis.__orionProjectSwitchFsyncFault = { ordinal: 1 };
            }
          },
        });
  process.stdout.write(`RESULT:${JSON.stringify(mode === 'consume' ? serializeResult(result) : result)}\n`);
  await waitForBarrier(holdAfterResultDir);
} catch (error) {
  if (emitErrorStack && typeof error?.stack === 'string' && error.stack.length > 0) {
    process.stderr.write(`STACK:${error.stack}\n`);
    if (typeof error?.cause?.stack === 'string' && error.cause.stack.length > 0) {
      process.stderr.write(`CAUSE_STACK:${error.cause.stack}\n`);
    }
  }
  process.stderr.write(`ERROR:${error?.code ?? 'UNKNOWN'}:${error?.message ?? 'failed'}\n`);
  process.exitCode = 2;
}
