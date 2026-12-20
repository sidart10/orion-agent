/**
 * Crash-recoverable Pi persistence archive for project switching.
 *
 * Task 8C must hold the Rust fail-fast query lease while calling this module.
 * The JavaScript lock below serializes cooperative sidecar work, but it is not
 * an active-turn rejection mechanism. Node does not expose a portable
 * rename-no-replace primitive; the final pathname-check-to-rename interval is
 * therefore an explicit cooperative-writer P2, not adversarial exclusion.
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { TextDecoder } from 'node:util';

import {
  PI_CROSS_ENGINE_CONTEXT_CONTRACT,
  disposeSession,
  getSessionDir,
  locateSessionFileByRuntimeSessionId,
  materializeAdoptedSessionHeader,
} from './pi-session-manager.mjs';
import {
  evictPiSessionForProjectSwitchArchive,
  withPiConversationLocks,
} from './pi-session-host.mjs';
import {
  snapshotPiConversationContext,
  snapshotPiConversationContextSync,
} from '../query/conversation-context.mjs';

const VERSION = 1;
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SAFE_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\.jsonl$/;
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_RUNTIME_ID_BYTES = 256;
const MAX_HEADER_ID_BYTES = 256;
const MAX_HEADER_CWD_BYTES = 4096;
const MAX_JSONL_FILES = 32;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_LINE_BYTES = 16 * 1024 * 1024;
const MAX_LINES = 100_000;
const MAX_HEADER_BYTES = 4096;
const MAX_LINEAGE_RECEIPT_BYTES = 256 * 1024;
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_ROOT_ENTRIES = 4096;
const MAX_COMPLETED_ROTATIONS = 1024;
const MAX_TEMP_CANDIDATES = 32;
const MAX_STALE_TOMBSTONE_CANDIDATES = 32;
const PROCESS_LOCK_REPLACEMENT_OBSERVE_ATTEMPTS = 4;
const LOCK_WAIT_ATTEMPTS = 3000;
const LOCK_WAIT_MS = 10;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

const SCHEMAS = Object.freeze({
  active: 'orion.pi-project-switch.active-claim',
  intent: 'orion.pi-project-switch.intent',
  archive: 'orion.pi-project-switch.archive-claim',
  prepared: 'orion.pi-project-switch.prepared',
  lock: 'orion.pi-project-switch.publication-lock',
  consumeAttempt: 'orion.pi-project-switch.consume-attempt',
  consumeClaim: 'orion.pi-project-switch.consume-claim',
  consumeConsumed: 'orion.pi-project-switch.consume-consumed',
  consumeReleased: 'orion.pi-project-switch.consume-released',
});

export const PROJECT_SWITCH_PENDING = 'PROJECT_SWITCH_PENDING';
const MAX_CONSUME_RECORDS = 32;
const CONSUME_OWNER_TOKEN = randomUUID();
const CONSUME_OWNER_KEYS = ['pid', 'ownerToken', 'processGeneration'];
const CONSUME_ATTEMPT_KEYS = [
  'schema', 'version', 'operationKey', 'conversationId', 'expectedRuntimeSessionId',
  'adoptedRuntimeSessionId', 'attemptOrdinal', 'owner', 'sessionFilename',
  'effectiveCwd', 'effectiveCwdSha256', 'headerTimestamp', 'plannedHeaderSha256', 'preparedSha256',
];
const CONSUME_CLAIM_KEYS = [
  ...CONSUME_ATTEMPT_KEYS,
  'attemptSha256',
  'headerDevice',
  'headerInode',
  'headerSize',
  'headerNlink',
  'headerMtimeNs',
  'headerCtimeNs',
  'headerSha256',
];
const CONSUME_CONSUMED_KEYS = [...CONSUME_CLAIM_KEYS, 'claimSha256'];
const CONSUME_RELEASED_KEYS = [...CONSUME_ATTEMPT_KEYS, 'attemptSha256', 'claimSha256', 'reason'];

const ACTIVE_KEYS = [
  'schema', 'version', 'operationKey', 'rotationId', 'conversationId',
  'expectedRuntimeSessionId',
];
const CONTEXT_KEYS = [
  'contextMirrorSchemaVersion', 'contextMirrorOwner', 'turnCount',
  'turnsSha256', 'seedPayloadSha256', 'seedRendererContract',
];
const CANONICAL_TRANSITION_INPUT_SCHEMA = 'orion.pi-project-switch.canonical-transition-input';
const CANONICAL_TRANSITION_RECEIPT_SCHEMA = 'orion.pi-project-switch.canonical-transition-receipt';
const CANONICAL_TRANSITION_VERSION = 1;
const CANONICAL_TRANSITION_RECEIPT_KEYS = [
  'schema',
  'version',
  'operationKey',
  'expectedRuntimeSessionId',
  'adoptedRuntimeSessionId',
  'preparedTurnCount',
  'preparedTurnsSha256',
  'preparedSeedPayloadSha256',
  'transitionRequestId',
  'transitionPairSha256',
  'resultingRuntimeSessionId',
  'resultingCommittedRequest',
  'receiptSha256',
];
const CANONICAL_TRANSITION_RESULTING_REQUEST_KEYS = ['requestId', 'pairSha256'];
const INTENT_KEYS = [
  'schema', 'version', 'operationKey', 'rotationId', 'conversationId',
  'expectedRuntimeSessionId', ...CONTEXT_KEYS, 'archiveRelativePath',
  'sourceIdentity', 'activeClaimSha256',
];
const ARCHIVE_KEYS = [
  'schema', 'version', 'operationKey', 'rotationId', 'conversationId',
  'expectedRuntimeSessionId', 'archiveRelativePath', 'sourceIdentity',
  'activeClaimSha256', 'intentSha256',
];
const PREPARED_KEYS = [
  'schema', 'version', 'operationKey', 'rotationId', 'conversationId',
  'expectedRuntimeSessionId', ...CONTEXT_KEYS, 'archiveRelativePath',
  'archivedSourceIdentity', 'activeClaimSha256', 'intentSha256',
  'archiveClaimSha256',
];

export class PiProjectSwitchStateError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = 'PiProjectSwitchStateError';
    this.code = code;
  }
}

function fail(code, message, cause) {
  return new PiProjectSwitchStateError(code, message, cause ? { cause } : undefined);
}

function retryAcquireRace(message, cause) {
  const error = fail('PI_PROJECT_SWITCH_RACE', message, cause);
  error.retryAcquire = true;
  return error;
}

function retryAcquireAfterExitedProcessLockTemp(path, read, message, cause) {
  const error = retryAcquireRace(message, cause);
  error.exitedProcessLockTemp = { path, read };
  return error;
}

function wrapIo(error, message = 'Pi project-switch persistence operation failed') {
  if (error instanceof PiProjectSwitchStateError) return error;
  return fail('PI_PROJECT_SWITCH_IO_FAILED', message, error);
}

function wrapProcessLockIo(error) {
  return wrapIo(error);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function canonicalBytes(value) {
  return Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
}

function exactKeys(value, keys) {
  return Boolean(
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join('\0') === [...keys].sort().join('\0'),
  );
}

function statIdentity(stat) {
  return { device: String(stat.dev), inode: String(stat.ino) };
}

function sameInode(left, right) {
  return left.dev === right.dev && left.ino === right.ino;
}

function sameFileState(left, right) {
  return (
    sameInode(left, right) &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs &&
    left.nlink === right.nlink
  );
}

function sameDirectoryState(left, right) {
  return (
    sameInode(left, right) &&
    left.isDirectory() && right.isDirectory() &&
    !left.isSymbolicLink() && !right.isSymbolicLink() &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs &&
    left.nlink === right.nlink
  );
}

function sameSafeDirectoryIdentity(left, right) {
  return (
    sameInode(left, right) &&
    left.isDirectory() && right.isDirectory() &&
    !left.isSymbolicLink() && !right.isSymbolicLink()
  );
}

function processLockTopologyError(message, detail = null) {
  if (!detail || process.env.ORION_TEST_ERROR_STACK !== '1') {
    return fail('PI_PROJECT_SWITCH_STATE_CORRUPT', message);
  }
  return fail('PI_PROJECT_SWITCH_STATE_CORRUPT', `${message} (${detail})`);
}

function lstatOrNull(path) {
  try {
    return lstatSync(path, { bigint: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function assertRealDirectory(path, label) {
  const stat = lstatOrNull(path);
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) {
    throw fail('PI_PROJECT_SWITCH_PERSISTENCE_UNSAFE', `${label} is not a safe directory`);
  }
  return stat;
}

function maybeInjectFsyncFault(label) {
  const fault = globalThis.__orionProjectSwitchFsyncFault;
  if (!fault || typeof fault !== 'object') return;
  fault.globalCount = (fault.globalCount ?? 0) + 1;
  const labelMatches = fault.label == null || fault.label === label;
  if (!labelMatches) return;
  fault.matchCount = (fault.matchCount ?? 0) + 1;
  const ordinal = Number.isSafeInteger(fault.ordinal) && fault.ordinal > 0 ? fault.ordinal : 1;
  if (fault.matchCount !== ordinal) return;
  const error = new Error(`injected fsync failure at ${label}`);
  error.code = typeof fault.code === 'string' && fault.code.length > 0 ? fault.code : 'EIO';
  throw error;
}

function isUnsupportedWindowsDirectoryFsync(error) {
  return process.platform === 'win32' && error?.code === 'EPERM';
}

function fsyncChecked(fd, label, { allowDirectoryUnsupported = false } = {}) {
  try {
    maybeInjectFsyncFault(label);
    fsyncSync(fd);
    return true;
  } catch (error) {
    if (allowDirectoryUnsupported && isUnsupportedWindowsDirectoryFsync(error)) {
      return false;
    }
    throw error;
  }
}

function fsyncDirectory(path, label = 'directory') {
  const pathBefore = assertRealDirectory(path, 'fsync directory');
  let fd;
  try {
    fd = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
    const openedBefore = fstatSync(fd, { bigint: true });
    if (!sameSafeDirectoryIdentity(pathBefore, openedBefore)) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'directory identity changed before fsync');
    }
    fsyncChecked(fd, label, { allowDirectoryUnsupported: true });
    const openedAfter = fstatSync(fd, { bigint: true });
    const pathAfter = lstatSync(path, { bigint: true });
    if (
      !sameSafeDirectoryIdentity(openedBefore, openedAfter) ||
      !sameSafeDirectoryIdentity(openedAfter, pathAfter)
    ) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'directory identity changed during fsync');
    }
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function openPinnedDirectory(path, label = 'directory') {
  const pathBefore = assertRealDirectory(path, label);
  const fd = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
  try {
    const openedBefore = fstatSync(fd, { bigint: true });
    if (!sameSafeDirectoryIdentity(pathBefore, openedBefore)) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'directory identity changed before pinned operation');
    }
    return { fd, stat: openedBefore };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function fsyncPinnedDirectory(fd, path, stat, label = 'directory') {
  fsyncChecked(fd, label, { allowDirectoryUnsupported: true });
  const openedAfter = fstatSync(fd, { bigint: true });
  const pathAfter = lstatSync(path, { bigint: true });
  if (
    !sameSafeDirectoryIdentity(stat, openedAfter) ||
    !sameSafeDirectoryIdentity(openedAfter, pathAfter)
  ) {
    throw fail('PI_PROJECT_SWITCH_RACE', 'directory identity changed during fsync');
  }
}

function assertPinnedDirectoryLive(fd, path, stat, label = 'directory') {
  const openedCurrent = fstatSync(fd, { bigint: true });
  const pathCurrent = assertRealDirectory(path, label);
  if (
    !sameSafeDirectoryIdentity(stat, openedCurrent) ||
    !sameSafeDirectoryIdentity(openedCurrent, pathCurrent)
  ) {
    throw fail('PI_PROJECT_SWITCH_RACE', 'directory identity changed before mutation');
  }
}

function assertPinnedDirectoryEntriesStable(fd, path, stat, names, label = 'directory') {
  const openedCurrent = fstatSync(fd, { bigint: true });
  const pathCurrent = assertRealDirectory(path, label);
  const currentNames = readdirSync(path).sort();
  if (
    !sameDirectoryState(stat, openedCurrent) ||
    !sameDirectoryState(openedCurrent, pathCurrent) ||
    currentNames.join('\0') !== names.join('\0')
  ) {
    throw fail('PI_PROJECT_SWITCH_RACE', 'directory state changed before mutation');
  }
}

function ensureChildDirectory(parent, name) {
  const parentBefore = assertRealDirectory(parent, 'managed parent');
  const path = join(parent, name);
  let stat = lstatOrNull(path);
  if (!stat) {
    try {
      mkdirSync(path, { mode: 0o700 });
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
    fsyncDirectory(parent, 'managedParentCreate');
    stat = lstatOrNull(path);
  }
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) {
    throw fail('PI_PROJECT_SWITCH_PERSISTENCE_UNSAFE', 'managed path is not a safe directory');
  }
  const parentAfter = assertRealDirectory(parent, 'managed parent');
  if (!sameInode(parentBefore, parentAfter)) {
    throw fail('PI_PROJECT_SWITCH_RACE', 'managed parent changed during creation');
  }
  return { path, stat };
}

function assertPinnedSourceAbsent(sourcePath, sourceParentPath, sourceParentIdentity) {
  const sourceParentBefore = assertRealDirectory(sourceParentPath, 'Pi sessions parent');
  if (!sameSafeDirectoryIdentity(sourceParentBefore, sourceParentIdentity)) {
    throw fail('PI_PROJECT_SWITCH_RACE', 'Pi sessions parent identity changed');
  }
  const namesBefore = readdirSync(sourceParentPath).sort();
  const sourceBefore = lstatOrNull(sourcePath);
  const sourceParentAfter = assertRealDirectory(sourceParentPath, 'Pi sessions parent');
  globalThis.__orionProjectSwitchSourceAbsentSeam?.();
  const namesAfter = readdirSync(sourceParentPath).sort();
  const sourceAfter = lstatOrNull(sourcePath);
  const sourceParentFinal = assertRealDirectory(sourceParentPath, 'Pi sessions parent');
  if (
    !sameDirectoryState(sourceParentBefore, sourceParentAfter) ||
    !sameSafeDirectoryIdentity(sourceParentAfter, sourceParentIdentity) ||
    !sameDirectoryState(sourceParentAfter, sourceParentFinal) ||
    !sameSafeDirectoryIdentity(sourceParentFinal, sourceParentIdentity) ||
    namesBefore.join('\0') !== namesAfter.join('\0') ||
    namesAfter.includes(basename(sourcePath)) ||
    sourceBefore ||
    sourceAfter
  ) {
    throw fail('PI_PROJECT_SWITCH_RACE', 'Pi persistence source reappeared');
  }
}

function waitForProcessLockTestSeam(stage) {
  const seam = globalThis.__orionProjectSwitchProcessLockSeam;
  const matches = seam && (
    seam.stage === stage ||
    (Array.isArray(seam.waitStages) && seam.waitStages.includes(stage))
  );
  if (!matches || typeof seam.dir !== 'string' || seam.dir.length === 0) return;
  mkdirSync(seam.dir, { recursive: true });
  writeFileSync(join(seam.dir, `${process.pid}.${stage}.ready`), `${process.pid}\n`);
  const goPath = join(seam.dir, `${stage}.go`);
  const waiter = new Int32Array(new SharedArrayBuffer(4));
  while (!lstatOrNull(goPath)) {
    Atomics.wait(waiter, 0, 0, 10);
  }
}

function waitForProcessLockObservationRetry(ms = LOCK_WAIT_MS) {
  const waiter = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(waiter, 0, 0, ms);
}

function signalProcessLockTestStage(stage) {
  const seam = globalThis.__orionProjectSwitchProcessLockSeam;
  if (!seam || typeof seam.dir !== 'string' || seam.dir.length === 0) return;
  const matches = seam.signalStage === stage || (
    Array.isArray(seam.signalStages) &&
    seam.signalStages.includes(stage)
  );
  if (!matches) return;
  mkdirSync(seam.dir, { recursive: true });
  writeFileSync(join(seam.dir, `${process.pid}.${stage}.ready`), `${process.pid}\n`);
}

function processLockClaimPath(dir, pid, ownerToken) {
  return join(dir, `.publication.lock.json.${pid}.${ownerToken}.stale`);
}

function processLockTempName(pid, ownerToken) {
  return `.publication.lock.json.${pid}.${ownerToken}.tmp`;
}

function parseProcessLockTempName(name) {
  const match = /^\.publication\.lock\.json\.([1-9]\d*)\.([A-Za-z0-9-]+)\.tmp$/.exec(name);
  if (!match) return null;
  return { pid: Number(match[1]), ownerToken: match[2] };
}

function parseProcessLockTombstoneName(name) {
  const match = /^\.publication\.lock\.json\.([1-9]\d*)\.([A-Za-z0-9-]+)\.stale$/.exec(name);
  if (!match) return null;
  return { pid: Number(match[1]), ownerToken: match[2] };
}

function validateProcessLockRead(read, { pid = null, ownerToken = null } = {}) {
  if (
    !exactKeys(read.value, ['schema', 'version', 'operationKey', 'ownerToken', 'pid']) ||
    read.value.schema !== SCHEMAS.lock ||
    read.value.version !== VERSION ||
    !SHA256.test(read.value.operationKey ?? '') ||
    !SAFE_ID.test(read.value.ownerToken ?? '') ||
    !Number.isSafeInteger(read.value.pid) ||
    read.value.pid <= 0 ||
    (pid !== null && read.value.pid !== pid) ||
    (ownerToken !== null && read.value.ownerToken !== ownerToken)
  ) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'process lock is invalid');
  }
  return read;
}

function readValidatedProcessLock(path, options = {}, testStage = null) {
  return validateProcessLockRead(parseJsonFile(path, MAX_MANIFEST_BYTES, testStage), options);
}

function openPinnedValidatedProcessLock(path, expected, testStage = null) {
  const pinned = openPinnedFile(
    path,
    MAX_MANIFEST_BYTES,
    'PI_PROJECT_SWITCH_STATE_CORRUPT',
    testStage,
  );
  try {
    let value;
    try {
      value = JSON.parse(UTF8.decode(pinned.bytes));
    } catch (error) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'project-switch manifest is malformed', error);
    }
    const validated = validateProcessLockRead({ ...pinned, value });
    if (
      !sameFileState(validated.stat, expected.stat) ||
      !validated.bytes.equals(expected.bytes) ||
      validated.value.pid !== expected.value.pid ||
      validated.value.ownerToken !== expected.value.ownerToken
    ) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'process lock changed before pin');
    }
    return validated;
  } catch (error) {
    closeSync(pinned.fd);
    throw error;
  }
}

function attestPinnedProcessLock(pinned, expected) {
  const before = fstatSync(pinned.fd, { bigint: true });
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    !sameInode(before, expected.stat) ||
    before.size !== expected.stat.size ||
    before.size <= 0n ||
    before.size > BigInt(MAX_MANIFEST_BYTES)
  ) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'pinned process lock is invalid');
  }
  const bytes = Buffer.alloc(Number(before.size));
  let offset = 0;
  while (offset < bytes.length) {
    const count = readSync(pinned.fd, bytes, offset, bytes.length - offset, offset);
    if (count === 0) break;
    offset += count;
  }
  const after = fstatSync(pinned.fd, { bigint: true });
  if (
    offset !== bytes.length ||
    !sameInode(before, after) ||
    before.size !== after.size ||
    before.mtimeNs !== after.mtimeNs ||
    !bytes.equals(expected.bytes)
  ) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'pinned process lock changed');
  }
  let value;
  try {
    value = JSON.parse(UTF8.decode(bytes));
  } catch (error) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'pinned process lock is malformed', error);
  }
  validateProcessLockRead({ bytes, stat: after, value }, {
    pid: expected.value.pid,
    ownerToken: expected.value.ownerToken,
  });
}

function inspectAcquireProcessLockLinkedExisting(dir, finalPath, finalStat) {
  if (!finalStat || finalStat.nlink !== 2n) return null;
  const namesBefore = readdirSync(dir).sort();
  const pattern = /^\.publication\.lock\.json\.([1-9]\d*)\.([A-Za-z0-9-]+)\.tmp$/;
  let linked = null;
  for (const name of namesBefore) {
    const match = pattern.exec(name);
    if (!match) continue;
    const tempPath = join(dir, name);
    const tempStat = lstatOrNull(tempPath);
    if (!tempStat || !sameInode(tempStat, finalStat)) continue;
    const pid = Number(match[1]);
    const ownerToken = match[2];
    let existing;
    try {
      existing = readValidatedProcessLock(tempPath, { pid, ownerToken });
    } catch (error) {
      if (!lstatOrNull(tempPath) || !lstatOrNull(finalPath) || error?.code === 'PI_PROJECT_SWITCH_RACE') {
        return null;
      }
      throw error;
    }
    if (existing.stat.nlink !== 2n || !sameFileState(existing.stat, finalStat)) {
      const currentFinal = lstatOrNull(finalPath);
      const currentTemp = lstatOrNull(tempPath);
      if (
        !currentFinal ||
        !currentTemp ||
        !sameFileState(currentFinal, finalStat) ||
        !sameFileState(currentTemp, existing.stat)
      ) {
        return null;
      }
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'process-lock link topology is invalid');
    }
    if (linked) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'process-lock link topology is invalid');
    }
    linked = {
      claimPath: processLockClaimPath(dir, pid, ownerToken),
      existing,
      namesBefore,
    };
  }
  return linked;
}

function observeAcquireProcessLockExistingReadTransition(dir, finalPath) {
  for (let attempt = 0; attempt < PROCESS_LOCK_REPLACEMENT_OBSERVE_ATTEMPTS; attempt += 1) {
    const finalBefore = lstatOrNull(finalPath);
    if (!finalBefore) {
      return { status: 'winnerAdvanced', existing: null };
    }
    const linkedExisting = inspectAcquireProcessLockLinkedExisting(dir, finalPath, finalBefore);
    waitForProcessLockTestSeam('acquireProcessLockAfterLinkedExistingObserved');
    let existing;
    try {
      existing = readValidatedProcessLock(finalPath);
    } catch (error) {
      if (!lstatOrNull(finalPath)) {
        if (
          linkedExisting &&
          observedStaleProcessLockReplacement(
            dir,
            finalPath,
            linkedExisting.claimPath,
            linkedExisting.existing,
            linkedExisting.namesBefore,
          )
        ) {
          return { status: 'winnerAdvanced', existing: null };
        }
        return { status: 'winnerAdvanced', existing: null };
      }
      if (
        linkedExisting &&
        error?.code === 'PI_PROJECT_SWITCH_RACE' &&
        observedStaleProcessLockReplacement(
          dir,
          finalPath,
          linkedExisting.claimPath,
          linkedExisting.existing,
          linkedExisting.namesBefore,
        )
      ) {
        return { status: 'winnerAdvanced', existing: null };
      }
      if (error?.code !== 'PI_PROJECT_SWITCH_RACE') {
        throw error;
      }
      waitForProcessLockObservationRetry();
      continue;
    }
    const currentAfterRead = lstatOrNull(finalPath);
    if (!currentAfterRead) {
      if (
        linkedExisting &&
        observedStaleProcessLockReplacement(
          dir,
          finalPath,
          linkedExisting.claimPath,
          linkedExisting.existing,
          linkedExisting.namesBefore,
        )
      ) {
        return { status: 'winnerAdvanced', existing: null };
      }
      return { status: 'winnerAdvanced', existing: null };
    }
    if (!sameFileState(currentAfterRead, existing.stat)) {
      if (
        linkedExisting &&
        observedStaleProcessLockReplacement(
          dir,
          finalPath,
          linkedExisting.claimPath,
          linkedExisting.existing,
          linkedExisting.namesBefore,
        )
      ) {
        return { status: 'winnerAdvanced', existing: null };
      }
      waitForProcessLockObservationRetry();
      continue;
    }
    if (
      linkedExisting &&
      (
        !sameFileState(existing.stat, linkedExisting.existing.stat) ||
        !existing.bytes.equals(linkedExisting.existing.bytes)
      )
    ) {
      if (
        observedStaleProcessLockReplacement(
          dir,
          finalPath,
          linkedExisting.claimPath,
          linkedExisting.existing,
          linkedExisting.namesBefore,
        )
      ) {
        return { status: 'winnerAdvanced', existing: null };
      }
      waitForProcessLockObservationRetry();
      continue;
    }
    waitForProcessLockTestSeam('acquireProcessLockBeforeExistingFinalTopologyValidation');
    let topologyOk;
    try {
      topologyOk = assertProcessLockFinalTopology(dir, finalPath, existing);
    } catch (error) {
      const retryable =
        error?.code === 'PI_PROJECT_SWITCH_RACE' ||
        error?.code === 'PI_PROJECT_SWITCH_STATE_CORRUPT';
      if (
        retryable &&
        linkedExisting &&
        observedStaleProcessLockReplacement(
          dir,
          finalPath,
          linkedExisting.claimPath,
          linkedExisting.existing,
          linkedExisting.namesBefore,
        )
      ) {
        return { status: 'winnerAdvanced', existing: null };
      }
      if (error?.code === 'PI_PROJECT_SWITCH_RACE') {
        waitForProcessLockObservationRetry();
        continue;
      }
      throw error;
    }
    if (!topologyOk) {
      if (
        linkedExisting &&
        observedStaleProcessLockReplacement(
          dir,
          finalPath,
          linkedExisting.claimPath,
          linkedExisting.existing,
          linkedExisting.namesBefore,
        )
      ) {
        return { status: 'winnerAdvanced', existing: null };
      }
      waitForProcessLockObservationRetry();
      continue;
    }
    return { status: 'stableRead', existing };
  }
  throw fail('PI_PROJECT_SWITCH_RACE', 'process lock changed during acquisition read observation');
}

function ensureProcessLockPathAbsent(path, message) {
  if (lstatOrNull(path)) {
    throw fail('PI_PROJECT_SWITCH_RACE', message);
  }
}

function unlinkProcessLockPath(path, message) {
  try {
    unlinkSync(path);
    return true;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    ensureProcessLockPathAbsent(path, message);
    return false;
  }
}

function observeLinkedProcessLockCleanupTransition(dir, finalPath, tempPath, temp) {
  for (let attempt = 0; attempt < PROCESS_LOCK_REPLACEMENT_OBSERVE_ATTEMPTS; attempt += 1) {
    const currentTemp = lstatOrNull(tempPath);
    const currentFinal = lstatOrNull(finalPath);

    if (currentTemp) {
      if (
        !sameInode(currentTemp, temp.stat) ||
        !currentTemp.isFile() ||
        currentTemp.isSymbolicLink()
      ) {
        throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'process-lock temp changed during cleanup');
      }
      if (!currentFinal) {
        waitForProcessLockObservationRetry();
        continue;
      }
      if (!sameInode(currentFinal, currentTemp)) {
        throw fail(
          'PI_PROJECT_SWITCH_STATE_CORRUPT',
          'process-lock linked cleanup observed conflicting replacement while stale temp remained',
        );
      }
      let currentTempRead;
      let currentFinalRead;
      try {
        currentTempRead = readValidatedProcessLock(tempPath, {
          pid: temp.value.pid,
          ownerToken: temp.value.ownerToken,
        });
        currentFinalRead = readValidatedProcessLock(finalPath, {
          pid: temp.value.pid,
          ownerToken: temp.value.ownerToken,
        });
      } catch (error) {
        if (!lstatOrNull(tempPath) || !lstatOrNull(finalPath)) {
          waitForProcessLockObservationRetry();
          continue;
        }
        throw error;
      }
      if (
        currentTempRead.stat.nlink === 2n &&
        currentFinalRead.stat.nlink === 2n &&
        sameInode(currentTempRead.stat, temp.stat) &&
        sameInode(currentFinalRead.stat, temp.stat) &&
        currentTempRead.bytes.equals(temp.bytes) &&
        currentFinalRead.bytes.equals(temp.bytes)
      ) {
        return { status: 'continueCleanup', finalRead: currentFinalRead };
      }
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'process-lock linked cleanup topology is invalid');
    }

    if (!currentFinal) {
      return { status: 'winnerAdvanced' };
    }

    let replacement;
    try {
      replacement = readValidatedProcessLock(finalPath);
    } catch (error) {
      if (!lstatOrNull(finalPath)) return { status: 'winnerAdvanced' };
      throw error;
    }
    const currentFinalAfterRead = lstatOrNull(finalPath);
    if (!currentFinalAfterRead) {
      return { status: 'winnerAdvanced' };
    }
    if (!sameFileState(currentFinalAfterRead, replacement.stat)) {
      waitForProcessLockObservationRetry();
      continue;
    }
    if (sameInode(replacement.stat, temp.stat)) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'process-lock linked cleanup topology is invalid');
    }
    if (
      replacement.bytes.equals(temp.bytes) ||
      replacement.value.pid === temp.value.pid ||
      replacement.value.ownerToken === temp.value.ownerToken
    ) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'process-lock replacement topology is invalid');
    }
    if (!processAlive(replacement.value.pid)) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'replacement process lock is not live');
    }
    if (!assertProcessLockFinalTopology(dir, finalPath, replacement)) {
      if (!lstatOrNull(finalPath)) return { status: 'winnerAdvanced' };
      waitForProcessLockObservationRetry();
      continue;
    }
    return { status: 'winnerAdvanced' };
  }
  throw fail('PI_PROJECT_SWITCH_RACE', 'linked stale process-lock cleanup changed during observation');
}

function closePinnedProcessLockReads(reads) {
  for (const { pinned } of reads) closeSync(pinned.fd);
}

function observeIncompleteLiveProcessLockTemp(path, parsed) {
  const current = lstatOrNull(path);
  if (
    !current ||
    !current.isFile() ||
    current.isSymbolicLink() ||
    current.nlink !== 1n ||
    parsed.pid === process.pid ||
    !processAlive(parsed.pid)
  ) {
    return false;
  }
  if (current.size !== 0n) {
    let completed;
    try {
      completed = readValidatedProcessLock(path, parsed);
    } catch (_error) {
      return false;
    }
    const currentAfterRead = lstatOrNull(path);
    if (
      completed.stat.nlink !== 1n ||
      !sameFileState(current, completed.stat) ||
      !currentAfterRead ||
      !sameFileState(currentAfterRead, completed.stat)
    ) {
      return false;
    }
  }
  signalProcessLockTestStage('pinLiveContenderProcessLockObservedPublishing');
  return true;
}

function observeLinkedLiveProcessLockTemp(finalPath, parsed, read, existing) {
  if (
    read.stat.nlink !== 2n ||
    sameInode(read.stat, existing.stat) ||
    parsed.pid === process.pid ||
    !processAlive(parsed.pid)
  ) {
    return false;
  }
  const final = lstatOrNull(finalPath);
  if (!final || !sameFileState(final, read.stat)) return false;
  signalProcessLockTestStage('pinLiveContenderProcessLockObservedLinkedPublication');
  return true;
}

function pinLiveContenderProcessLockTemps(dir, finalPath, existing, names) {
  const finalName = basename(finalPath);
  const staleTempName = processLockTempName(existing.value.pid, existing.value.ownerToken);
  if (
    names.length > MAX_TEMP_CANDIDATES + 1 ||
    names.filter((name) => name === finalName).length !== 1
  ) {
    throw processLockTopologyError('process-lock claim inventory is invalid');
  }

  const pinnedReads = [];
  let sawStaleTemp = false;
  try {
    for (const name of names) {
      if (name === finalName) continue;
      const parsed = parseProcessLockTempName(name);
      if (!parsed) {
        throw processLockTopologyError('process-lock claim inventory is invalid');
      }
      const tempPath = join(dir, name);
      let read;
      try {
        if (parsed.pid !== process.pid) {
          waitForProcessLockTestSeam('pinLiveContenderProcessLockBeforeRead');
        }
        read = readValidatedProcessLock(tempPath, parsed);
      } catch (error) {
        if (!lstatOrNull(tempPath)) {
          throw fail(
            'PI_PROJECT_SWITCH_RACE',
            'process-lock contender advanced during validation',
            error,
          );
        }
        waitForProcessLockTestSeam('pinLiveContenderProcessLockAfterReadFailure');
        if (observeIncompleteLiveProcessLockTemp(tempPath, parsed)) {
          throw retryAcquireRace(
            'live process-lock contender is still publishing',
            error,
          );
        }
        throw error;
      }
      if (name === staleTempName) {
        sawStaleTemp = true;
        if (
          existing.stat.nlink !== 2n ||
          !sameInode(read.stat, existing.stat) ||
          !read.bytes.equals(existing.bytes)
        ) {
          throw processLockTopologyError('process-lock stale temp topology is invalid');
        }
        if (!sameFileState(read.stat, existing.stat)) {
          throw fail('PI_PROJECT_SWITCH_RACE', 'process-lock stale temp changed during validation');
        }
        continue;
      }
      if (read.stat.nlink === 2n && parsed.pid !== process.pid) {
        waitForProcessLockTestSeam('pinLiveContenderProcessLockAfterLinkedRead');
      }
      if (read.stat.nlink !== 1n || sameInode(read.stat, existing.stat)) {
        if (
          observeLinkedLiveProcessLockTemp(
            finalPath,
            parsed,
            read,
            existing,
          )
        ) {
          throw retryAcquireRace(
            'live process-lock contender linked the canonical final during validation',
          );
        }
        const currentTemp = lstatOrNull(tempPath);
        if (!currentTemp || !sameFileState(currentTemp, read.stat)) {
          throw fail(
            'PI_PROJECT_SWITCH_RACE',
            'process-lock contender advanced after linked validation',
          );
        }
        throw processLockTopologyError('process-lock contender temp is invalid');
      }
      if (parsed.pid !== process.pid && !processAlive(parsed.pid)) {
        throw retryAcquireAfterExitedProcessLockTemp(
          tempPath,
          read,
          'process-lock contender exited during validation',
        );
      }
      let pinned;
      try {
        pinned = openPinnedValidatedProcessLock(
          tempPath,
          read,
          parsed.pid === process.pid ? null : 'pinLiveContenderProcessLockBeforePin',
        );
      } catch (error) {
        if (!lstatOrNull(tempPath)) {
          throw fail(
            'PI_PROJECT_SWITCH_RACE',
            'process-lock contender advanced before pin',
            error,
          );
        }
        throw error;
      }
      pinnedReads.push({ path: tempPath, read, pinned });
    }
    if ((existing.stat.nlink === 2n) !== sawStaleTemp) {
      throw processLockTopologyError('process-lock stale temp topology is invalid');
    }
    return pinnedReads;
  } catch (error) {
    closePinnedProcessLockReads(pinnedReads);
    throw error;
  }
}

function attestPinnedContenderProcessLocks(reads) {
  for (const item of reads) {
    attestPinnedProcessLock(item.pinned, item.read);
    const current = lstatOrNull(item.path);
    if (!current || !sameFileState(current, item.read.stat)) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'process-lock contender temp changed after validation');
    }
  }
}

function closePinnedProcessLockAcquisitionInventory(inventory) {
  if (!inventory) return;
  closePinnedProcessLockReads(inventory.pinnedReads);
  closeSync(inventory.pinnedDir.fd);
}

function pinProcessLockAcquisitionInventory(
  dir,
  finalPath,
  tempPath,
  value,
  bytes,
  tempStat,
) {
  assertProcessLockDirectoryInventory(dir);
  const names = readdirSync(dir).sort();
  const finalName = basename(finalPath);
  if (names.includes(finalName)) return null;

  const pinnedDir = openPinnedDirectory(dir, 'process-lock directory');
  const pinnedReads = [];
  let retained = false;
  try {
    assertPinnedDirectoryEntriesStable(
      pinnedDir.fd,
      dir,
      pinnedDir.stat,
      names,
      'process-lock directory',
    );
    const claimedTemps = new Map();
    for (const name of names) {
      if (!parseProcessLockTombstoneName(name)) continue;
      const claimPath = join(dir, name);
      const family = inspectClaimedProcessLockFamily(dir, finalPath, claimPath);
      if (!family) return null;
      let pinnedClaim;
      try {
        pinnedClaim = openPinnedValidatedProcessLock(claimPath, family.claim);
      } catch (error) {
        const currentClaim = lstatOrNull(claimPath);
        if (!currentClaim || !sameFileState(currentClaim, family.claim.stat)) {
          throw fail(
            'PI_PROJECT_SWITCH_RACE',
            'claimed process lock advanced before acquisition pin',
            error,
          );
        }
        throw error;
      }
      pinnedReads.push({ path: claimPath, read: family.claim, pinned: pinnedClaim });
      if (family.temp) claimedTemps.set(family.tempPath, family.temp);
    }
    let pinnedOwn = null;
    for (const name of names) {
      const parsed = parseProcessLockTempName(name);
      if (!parsed) continue;
      const candidatePath = join(dir, name);
      let read;
      try {
        read = readValidatedProcessLock(candidatePath, parsed);
      } catch (error) {
        if (!lstatOrNull(candidatePath)) {
          throw fail(
            'PI_PROJECT_SWITCH_RACE',
            'process-lock acquisition contender advanced during validation',
            error,
          );
        }
        if (observeIncompleteLiveProcessLockTemp(candidatePath, parsed)) return null;
        throw error;
      }

      if (candidatePath === tempPath) {
        if (
          parsed.pid !== value.pid ||
          parsed.ownerToken !== value.ownerToken ||
          read.stat.nlink !== 1n ||
          !sameFileState(read.stat, tempStat) ||
          !read.bytes.equals(bytes)
        ) {
          throw fail('PI_PROJECT_SWITCH_RACE', 'own process-lock temp changed before acquisition');
        }
      } else if (claimedTemps.has(candidatePath)) {
        const expected = claimedTemps.get(candidatePath);
        if (
          read.stat.nlink !== 2n ||
          !sameFileState(read.stat, expected.stat) ||
          !read.bytes.equals(expected.bytes)
        ) {
          throw fail('PI_PROJECT_SWITCH_RACE', 'claimed process-lock temp changed before acquisition');
        }
      } else {
        if (parsed.pid === process.pid) {
          throw processLockTopologyError('duplicate same-process lock temp is invalid');
        }
        if (read.stat.nlink !== 1n) {
          const final = lstatOrNull(finalPath);
          if (read.stat.nlink === 2n && final && sameFileState(final, read.stat)) return null;
          const current = lstatOrNull(candidatePath);
          if (!current || !sameFileState(current, read.stat)) {
            throw fail(
              'PI_PROJECT_SWITCH_RACE',
              'process-lock acquisition contender advanced after validation',
            );
          }
          throw processLockTopologyError('process-lock acquisition contender has an invalid link');
        }
        if (!processAlive(parsed.pid)) {
          throw retryAcquireAfterExitedProcessLockTemp(
            candidatePath,
            read,
            'process-lock acquisition contender exited during validation',
          );
        }
      }

      const pinned = openPinnedValidatedProcessLock(candidatePath, read);
      const item = { path: candidatePath, read, pinned };
      pinnedReads.push(item);
      if (candidatePath === tempPath) pinnedOwn = item;
    }
    if (!pinnedOwn) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'own process-lock temp disappeared before acquisition');
    }
    attestPinnedContenderProcessLocks(pinnedReads);
    if (lstatOrNull(finalPath)) return null;
    assertPinnedDirectoryEntriesStable(
      pinnedDir.fd,
      dir,
      pinnedDir.stat,
      names,
      'process-lock directory',
    );
    if (lstatOrNull(finalPath)) return null;
    retained = true;
    return { names, pinnedDir, pinnedReads, pinnedOwn, tempPath, finalPath };
  } finally {
    if (!retained) {
      closePinnedProcessLockReads(pinnedReads);
      closeSync(pinnedDir.fd);
    }
  }
}

function classifyProcessLockAcquisitionInventoryDelta(dir, finalPath, expectedNames) {
  assertProcessLockDirectoryInventory(dir);
  const currentNames = readdirSync(dir).sort();
  const added = currentNames.filter((name) => !expectedNames.includes(name));
  for (const name of added) {
    const parsedTemp = parseProcessLockTempName(name);
    if (parsedTemp) {
      const path = join(dir, name);
      try {
        const read = readValidatedProcessLock(path, parsedTemp);
        if (read.stat.nlink === 1n) {
          if (processAlive(parsedTemp.pid)) {
            throw fail('PI_PROJECT_SWITCH_RACE', 'live process-lock contender changed acquisition inventory');
          }
          throw retryAcquireAfterExitedProcessLockTemp(
            path,
            read,
            'exited process-lock contender changed acquisition inventory',
          );
        }
        const final = lstatOrNull(finalPath);
        if (
          read.stat.nlink === 2n &&
          final &&
          sameFileState(final, read.stat) &&
          processAlive(parsedTemp.pid)
        ) {
          throw fail('PI_PROJECT_SWITCH_RACE', 'linked process-lock contender changed acquisition inventory');
        }
        throw processLockTopologyError('process-lock acquisition inventory delta is invalid');
      } catch (error) {
        if (!lstatOrNull(path)) {
          throw fail('PI_PROJECT_SWITCH_RACE', 'process-lock acquisition inventory changed');
        }
        if (observeIncompleteLiveProcessLockTemp(path, parsedTemp)) {
          throw fail('PI_PROJECT_SWITCH_RACE', 'publishing process-lock contender changed acquisition inventory');
        }
        throw error;
      }
    }
    const parsedTombstone = parseProcessLockTombstoneName(name);
    if (parsedTombstone) {
      inspectClaimedProcessLockFamily(dir, finalPath, join(dir, name));
      throw fail('PI_PROJECT_SWITCH_RACE', 'claimed process-lock changed acquisition inventory');
    }
  }
  throw fail('PI_PROJECT_SWITCH_RACE', 'process-lock acquisition inventory changed');
}

function attestProcessLockAcquisitionInventory(inventory, dir) {
  const finalName = basename(inventory.finalPath);
  const expectedNames = [...inventory.names, finalName].sort();
  assertPinnedDirectoryLive(
    inventory.pinnedDir.fd,
    dir,
    inventory.pinnedDir.stat,
    'process-lock directory',
  );
  const currentNames = readdirSync(dir).sort();
  if (currentNames.join('\0') !== expectedNames.join('\0')) {
    classifyProcessLockAcquisitionInventoryDelta(dir, inventory.finalPath, expectedNames);
  }
  for (const item of inventory.pinnedReads) {
    attestPinnedProcessLock(item.pinned, item.read);
    if (item !== inventory.pinnedOwn) {
      const current = lstatOrNull(item.path);
      if (!current || !sameFileState(current, item.read.stat)) {
        throw fail('PI_PROJECT_SWITCH_RACE', 'process-lock contender changed during acquisition');
      }
    }
  }
  const final = lstatOrNull(inventory.finalPath);
  const temp = lstatOrNull(inventory.tempPath);
  const own = fstatSync(inventory.pinnedOwn.pinned.fd, { bigint: true });
  if (
    !final ||
    !sameInode(final, own) ||
    final.isSymbolicLink() ||
    !temp ||
    !sameInode(temp, own) ||
    final.nlink !== 2n ||
    temp.nlink !== 2n
  ) {
    throw fail('PI_PROJECT_SWITCH_RACE', 'own process-lock topology changed during acquisition');
  }
  assertPinnedDirectoryLive(
    inventory.pinnedDir.fd,
    dir,
    inventory.pinnedDir.stat,
    'process-lock directory',
  );
  const namesAfter = readdirSync(dir).sort();
  if (namesAfter.join('\0') !== expectedNames.join('\0')) {
    classifyProcessLockAcquisitionInventoryDelta(dir, inventory.finalPath, expectedNames);
  }
}

function attestOwnedProcessLockAfterTempRemoved(inventory, dir) {
  assertPinnedDirectoryLive(
    inventory.pinnedDir.fd,
    dir,
    inventory.pinnedDir.stat,
    'process-lock directory',
  );
  attestPinnedProcessLock(inventory.pinnedOwn.pinned, inventory.pinnedOwn.read);
  const final = lstatOrNull(inventory.finalPath);
  const temp = lstatOrNull(inventory.tempPath);
  const own = fstatSync(inventory.pinnedOwn.pinned.fd, { bigint: true });
  if (
    !final ||
    !sameInode(final, own) ||
    final.isSymbolicLink() ||
    temp ||
    final.nlink !== 1n ||
    own.nlink !== 1n
  ) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_COLLISION',
      'own process lock changed after acquisition',
    );
  }
  assertPinnedDirectoryLive(
    inventory.pinnedDir.fd,
    dir,
    inventory.pinnedDir.stat,
    'process-lock directory',
  );
}

function rollbackOwnLinkedProcessLock(inventory, dir) {
  const final = lstatOrNull(inventory.finalPath);
  const own = fstatSync(inventory.pinnedOwn.pinned.fd, { bigint: true });
  if (!final || !sameInode(final, own) || final.isSymbolicLink()) return false;
  if (!unlinkProcessLockPath(inventory.finalPath, 'own process lock changed during rollback')) {
    return false;
  }
  fsyncPinnedDirectory(
    inventory.pinnedDir.fd,
    dir,
    inventory.pinnedDir.stat,
    'processLockAcquisitionRolledBack',
  );
  return true;
}

function rebaselineReusableOwnedProcessLockTemp(tempPath, value, bytes, tempStat) {
  let current;
  try {
    current = readValidatedProcessLock(tempPath, {
      pid: value.pid,
      ownerToken: value.ownerToken,
    });
  } catch (error) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_COLLISION',
      'owned process-lock temp is not reusable after rollback',
      error,
    );
  }
  if (
    current.stat.nlink !== 1n ||
    !sameInode(current.stat, tempStat) ||
    !current.bytes.equals(bytes)
  ) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_COLLISION',
      'owned process-lock temp changed during rollback',
    );
  }
  return current.stat;
}

function canRebaselineRetainedFinalOnlyProcessLock(
  dir,
  finalPath,
  claimPath,
  existing,
  namesBefore,
  pinnedDir,
  pinnedExisting,
) {
  if (existing.stat.nlink !== 1n) return false;

  const finalName = basename(finalPath);
  const staleTempName = processLockTempName(existing.value.pid, existing.value.ownerToken);
  const baselineTempNames = namesBefore.filter((name) => name !== finalName);
  if (
    namesBefore.filter((name) => name === finalName).length !== 1 ||
    baselineTempNames.some((name) => !parseProcessLockTempName(name) || name === staleTempName)
  ) {
    throw processLockTopologyError('final-only process-lock rebaseline inventory is invalid');
  }

  for (let attempt = 0; attempt < PROCESS_LOCK_REPLACEMENT_OBSERVE_ATTEMPTS; attempt += 1) {
    assertPinnedDirectoryLive(pinnedDir.fd, dir, pinnedDir.stat, 'process-lock directory');
    attestPinnedProcessLock(pinnedExisting, existing);
    if (lstatOrNull(claimPath)) return false;

    const currentDir = openPinnedDirectory(dir, 'process-lock directory');
    let pinnedContenders = [];
    try {
      if (!sameSafeDirectoryIdentity(currentDir.stat, pinnedDir.stat)) return false;
      const names = readdirSync(dir).sort();
      const changedNames = [
        ...namesBefore.filter((name) => !names.includes(name)),
        ...names.filter((name) => !namesBefore.includes(name)),
      ];
      if (changedNames.length === 0) return false;
      if (
        changedNames.some(
          (name) => name === finalName || name === staleTempName || name === basename(claimPath),
        )
      ) {
        return false;
      }
      if (changedNames.some((name) => !parseProcessLockTempName(name))) {
        throw processLockTopologyError('final-only process-lock rebaseline inventory is invalid');
      }

      pinnedContenders = pinLiveContenderProcessLockTemps(dir, finalPath, existing, names);
      waitForProcessLockTestSeam('canRebaselineRetainedFinalOnlyBeforeFinalRead');
      let finalRead;
      try {
        finalRead = readValidatedProcessLock(finalPath);
      } catch (error) {
        if (!lstatOrNull(finalPath)) {
          throw fail(
            'PI_PROJECT_SWITCH_RACE',
            'process-lock final advanced during rebaseline',
            error,
          );
        }
        throw error;
      }
      if (
        !sameFileState(finalRead.stat, existing.stat) ||
        !finalRead.bytes.equals(existing.bytes) ||
        finalRead.value.pid !== existing.value.pid ||
        finalRead.value.ownerToken !== existing.value.ownerToken ||
        finalRead.stat.nlink !== 1n ||
        lstatOrNull(claimPath)
      ) {
        return false;
      }
      assertPinnedDirectoryEntriesStable(
        currentDir.fd,
        dir,
        currentDir.stat,
        names,
        'process-lock directory',
      );
      attestPinnedContenderProcessLocks(pinnedContenders);
      attestPinnedProcessLock(pinnedExisting, existing);
      assertPinnedDirectoryEntriesStable(
        currentDir.fd,
        dir,
        currentDir.stat,
        names,
        'process-lock directory',
      );
      return true;
    } catch (error) {
      if (error?.retryAcquire === true) return true;
      if (error?.code !== 'PI_PROJECT_SWITCH_RACE') throw error;
      waitForProcessLockObservationRetry();
    } finally {
      closePinnedProcessLockReads(pinnedContenders);
      closeSync(currentDir.fd);
    }
  }
  return false;
}

function pinValidatedProcessLockClaimInventory(
  dir,
  finalPath,
  existing,
  namesBefore,
  pinnedDir,
  pinnedExisting,
) {
  assertPinnedDirectoryEntriesStable(
    pinnedDir.fd,
    dir,
    pinnedDir.stat,
    namesBefore,
    'process-lock directory',
  );
  const pinnedContenders = pinLiveContenderProcessLockTemps(dir, finalPath, existing, namesBefore);
  try {
    let finalRead;
    try {
      finalRead = readValidatedProcessLock(finalPath, {
        pid: existing.value.pid,
        ownerToken: existing.value.ownerToken,
      });
    } catch (error) {
      if (!lstatOrNull(finalPath)) {
        throw fail(
          'PI_PROJECT_SWITCH_RACE',
          'process-lock final advanced before claim validation',
          error,
        );
      }
      throw error;
    }
    if (
      !sameFileState(finalRead.stat, existing.stat) ||
      !finalRead.bytes.equals(existing.bytes) ||
      !assertProcessLockFinalTopology(dir, finalPath, existing)
    ) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'process-lock final changed before claim rename');
    }
    attestPinnedProcessLock(pinnedExisting, existing);
    attestPinnedContenderProcessLocks(pinnedContenders);
    assertPinnedDirectoryEntriesStable(
      pinnedDir.fd,
      dir,
      pinnedDir.stat,
      namesBefore,
      'process-lock directory',
    );
    return pinnedContenders;
  } catch (error) {
    closePinnedProcessLockReads(pinnedContenders);
    throw error;
  }
}

function observeClaimStaleProcessLockReadTransition(
  dir,
  finalPath,
  claimPath,
  existing,
  namesBefore,
  pinnedDir = null,
  pinnedExisting = null,
) {
  const tempPath = join(
    dir,
    `.publication.lock.json.${existing.value.pid}.${existing.value.ownerToken}.tmp`,
  );
  const winnerAdvanced = () => {
    if (pinnedExisting) attestPinnedProcessLock(pinnedExisting, existing);
    return { status: 'winnerAdvanced' };
  };
  for (let attempt = 0; attempt < PROCESS_LOCK_REPLACEMENT_OBSERVE_ATTEMPTS; attempt += 1) {
    if (pinnedExisting) attestPinnedProcessLock(pinnedExisting, existing);
    if (pinnedDir) {
      try {
        assertPinnedDirectoryEntriesStable(
          pinnedDir.fd,
          dir,
          pinnedDir.stat,
          namesBefore,
          'process-lock directory',
        );
      } catch (error) {
        if (error?.code === 'PI_PROJECT_SWITCH_RACE') {
          const replacementObserved = observedStaleProcessLockReplacement(
            dir,
            finalPath,
            claimPath,
            existing,
            namesBefore,
            pinnedExisting,
          );
          if (replacementObserved) {
            return winnerAdvanced();
          }
          const retainedFinal = lstatOrNull(finalPath);
          const retainedTemp = lstatOrNull(tempPath);
          if (
            retainedFinal &&
            retainedTemp &&
            retainedFinal.isFile() &&
            retainedTemp.isFile() &&
            !retainedFinal.isSymbolicLink() &&
            !retainedTemp.isSymbolicLink() &&
            sameFileState(retainedFinal, existing.stat) &&
            sameFileState(retainedTemp, existing.stat)
          ) {
            return { status: 'retryAcquire' };
          }
          if (
            !retainedTemp &&
            canRebaselineRetainedFinalOnlyProcessLock(
              dir,
              finalPath,
              claimPath,
              existing,
              namesBefore,
              pinnedDir,
              pinnedExisting,
            )
          ) {
            return { status: 'retryAcquire' };
          }
          if (
            observedStaleProcessLockReplacement(
              dir,
              finalPath,
              claimPath,
              existing,
              namesBefore,
              pinnedExisting,
            )
          ) {
            return winnerAdvanced();
          }
        }
        throw error;
      }
    }
    const current = lstatOrNull(finalPath);
    const currentTemp = lstatOrNull(tempPath);
    if (!current) {
      if (
        currentTemp &&
        !lstatOrNull(claimPath) &&
        sameInode(currentTemp, existing.stat) &&
        currentTemp.isFile() &&
        !currentTemp.isSymbolicLink() &&
        currentTemp.nlink === 1n
      ) {
        signalProcessLockTestStage('claimStaleProcessLockRetryObservation');
        waitForProcessLockTestSeam('claimStaleProcessLockBeforeRetryObservation');
        continue;
      }
      return winnerAdvanced();
    }
    if (!sameFileState(current, existing.stat)) {
      if (
        currentTemp &&
        !lstatOrNull(claimPath) &&
        sameInode(currentTemp, existing.stat)
      ) {
        throw fail(
          'PI_PROJECT_SWITCH_STATE_CORRUPT',
          'stale process-lock temp remained while replacement final appeared during claim observation',
        );
      }
      if (
        observedStaleProcessLockReplacement(
          dir,
          finalPath,
          claimPath,
          existing,
          namesBefore,
          pinnedExisting,
        )
      ) {
        return winnerAdvanced();
      }
      waitForProcessLockObservationRetry();
      continue;
    }
    let currentRead;
    try {
      currentRead = readValidatedProcessLock(finalPath, {
        pid: existing.value.pid,
        ownerToken: existing.value.ownerToken,
      });
    } catch (_error) {
      if (!lstatOrNull(finalPath)) return winnerAdvanced();
      if (
        observedStaleProcessLockReplacement(
          dir,
          finalPath,
          claimPath,
          existing,
          namesBefore,
          pinnedExisting,
        )
      ) {
        return winnerAdvanced();
      }
      waitForProcessLockObservationRetry();
      continue;
    }
    waitForProcessLockTestSeam('claimStaleProcessLockAfterExactFinalObserved');
    const currentAfterObserved = lstatOrNull(finalPath);
    if (!currentAfterObserved) {
      const retainedTempAfterObserved = lstatOrNull(tempPath);
      if (
        retainedTempAfterObserved &&
        !lstatOrNull(claimPath) &&
        sameInode(retainedTempAfterObserved, existing.stat) &&
        retainedTempAfterObserved.isFile() &&
        !retainedTempAfterObserved.isSymbolicLink() &&
        retainedTempAfterObserved.nlink === 1n
      ) {
        signalProcessLockTestStage('claimStaleProcessLockRetryObservation');
        waitForProcessLockTestSeam('claimStaleProcessLockBeforeRetryObservation');
        continue;
      }
      return winnerAdvanced();
    }
    if (
      !sameFileState(currentRead.stat, existing.stat) ||
      !currentRead.bytes.equals(existing.bytes)
    ) {
      if (
        observedStaleProcessLockReplacement(
          dir,
          finalPath,
          claimPath,
          existing,
          namesBefore,
          pinnedExisting,
        )
      ) {
        return winnerAdvanced();
      }
      waitForProcessLockObservationRetry();
      continue;
    }
    waitForProcessLockTestSeam('claimStaleProcessLockBeforeFinalTopologyValidation');
    let topologyOk;
    try {
      topologyOk = assertProcessLockFinalTopology(dir, finalPath, existing);
    } catch (error) {
      const retryable =
        error?.code === 'PI_PROJECT_SWITCH_RACE' ||
        error?.code === 'PI_PROJECT_SWITCH_STATE_CORRUPT';
      if (
        retryable &&
        observedStaleProcessLockReplacement(
          dir,
          finalPath,
          claimPath,
          existing,
          namesBefore,
          pinnedExisting,
        )
      ) {
        return winnerAdvanced();
      }
      throw error;
    }
    if (!topologyOk) {
      const original = fail(
        'PI_PROJECT_SWITCH_RACE',
        'process-lock topology changed during claim validation',
      );
      if (
        observedStaleProcessLockReplacement(
          dir,
          finalPath,
          claimPath,
          existing,
          namesBefore,
          pinnedExisting,
        )
      ) {
        return winnerAdvanced();
      }
      throw original;
    }
    return { status: 'continueClaim', currentRead };
  }
  throw fail('PI_PROJECT_SWITCH_RACE', 'stale process-lock final changed during claim observation');
}

function appRoot() {
  const root = process.env.ORION_APP_DATA_DIR;
  if (typeof root !== 'string' || root.length === 0) {
    throw fail('PI_PROJECT_SWITCH_INVALID_INPUT', 'ORION_APP_DATA_DIR is required');
  }
  assertRealDirectory(root, 'application data root');
  return root;
}

function validateInput({ conversationId, expectedRuntimeSessionId, onStage } = {}) {
  if (typeof conversationId !== 'string' || !SAFE_ID.test(conversationId)) {
    throw fail('PI_PROJECT_SWITCH_INVALID_INPUT', 'conversation id is invalid');
  }
  if (
    expectedRuntimeSessionId !== null &&
    (typeof expectedRuntimeSessionId !== 'string' ||
      expectedRuntimeSessionId.length === 0 ||
      Buffer.byteLength(expectedRuntimeSessionId, 'utf8') > MAX_RUNTIME_ID_BYTES)
  ) {
    throw fail('PI_PROJECT_SWITCH_INVALID_INPUT', 'expected runtime session id is invalid');
  }
  if (onStage !== undefined && typeof onStage !== 'function') {
    throw fail('PI_PROJECT_SWITCH_INVALID_INPUT', 'onStage must be a function');
  }
  return { conversationId, expectedRuntimeSessionId, onStage };
}

function operationKeyFor(conversationId, expectedRuntimeSessionId) {
  return sha256(JSON.stringify({
    schema: 'orion.pi-project-switch.operation-key',
    version: VERSION,
    conversationId,
    expectedRuntimeSessionId,
  }));
}

function rotationIdFor(operationKey, context, sourceIdentity) {
  return sha256(JSON.stringify({
    schema: 'orion.pi-project-switch.rotation-id',
    version: VERSION,
    operationKey,
    turnCount: context.turnCount,
    turnsSha256: context.turnsSha256,
    seedPayloadSha256: context.seedPayloadSha256,
    sourceIdentity,
  }));
}

function archiveRelativePath(conversationId, rotationId) {
  return ['pi-session-archives', conversationId, rotationId, 'payload'].join('/');
}

function statePaths(root, conversationId, operationKey = null) {
  const rootPath = join(root, 'pi-project-switch');
  const conversationPath = join(rootPath, conversationId);
  return {
    root: rootPath,
    dir: conversationPath,
    active: join(conversationPath, 'active.claim.json'),
    intent: operationKey ? join(conversationPath, `${operationKey}.intent.json`) : null,
    prepared: operationKey ? join(conversationPath, `${operationKey}.prepared.json`) : null,
    retired: operationKey ? join(conversationPath, `${operationKey}.retired-claim.json`) : null,
  };
}

function archivePaths(root, conversationId, rotationId = null) {
  const rootPath = join(root, 'pi-session-archives');
  const conversationPath = join(rootPath, conversationId);
  const rotationPath = rotationId ? join(conversationPath, rotationId) : null;
  return {
    root: rootPath,
    dir: conversationPath,
    claim: rotationId ? join(conversationPath, `.${rotationId}.archive-claim.json`) : null,
    rotation: rotationPath,
    slotClaim: rotationPath ? join(rotationPath, '.archive-slot-claim.json') : null,
    payload: rotationPath ? join(rotationPath, 'payload') : null,
  };
}

function consumePaths(root, conversationId, operationKey = null, attemptOrdinal = null) {
  const rootPath = join(root, 'pi-project-switch-consume');
  const conversationPath = join(rootPath, conversationId);
  const attemptPrefix =
    operationKey !== null && attemptOrdinal !== null
      ? `${operationKey}.${attemptOrdinal}`
      : null;
  return {
    root: rootPath,
    dir: conversationPath,
    attempt:
      attemptPrefix === null ? null : join(conversationPath, `${attemptPrefix}.attempt.json`),
    claim:
      attemptPrefix === null ? null : join(conversationPath, `${attemptPrefix}.claim.json`),
    consumed:
      attemptPrefix === null ? null : join(conversationPath, `${attemptPrefix}.consumed.json`),
    released:
      attemptPrefix === null ? null : join(conversationPath, `${attemptPrefix}.released.json`),
  };
}

function consumeSessionFilename(timestamp, runtimeSessionId) {
  return `${timestamp.replace(/[:.]/g, '-')}_${runtimeSessionId}.jsonl`;
}

function plannedConsumeSessionHeaderBytes(attempt) {
  return Buffer.from(
    `${JSON.stringify({
      type: 'session',
      version: 3,
      id: attempt.adoptedRuntimeSessionId,
      timestamp: attempt.headerTimestamp,
      cwd: attempt.effectiveCwd,
    })}\n`,
    'utf8',
  );
}

function delay(ms) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== 'ESRCH';
  }
}

function openPinnedFile(path, maxBytes, code = 'PI_PROJECT_SWITCH_STATE_CORRUPT', testStage = null) {
  const pathBefore = lstatOrNull(path);
  if (
    !pathBefore ||
    !pathBefore.isFile() ||
    pathBefore.isSymbolicLink() ||
    pathBefore.size <= 0n ||
    pathBefore.size > BigInt(maxBytes)
  ) {
    throw fail(code, 'project-switch file is unsafe or out of bounds');
  }
  let fd;
  try {
    if (typeof testStage === 'string' && testStage.length > 0) {
      waitForProcessLockTestSeam(testStage);
    }
    fd = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
    const openedBefore = fstatSync(fd, { bigint: true });
    if (!openedBefore.isFile() || !sameFileState(pathBefore, openedBefore)) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'project-switch file changed before read');
    }
    const length = Number(openedBefore.size);
    const bytes = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
      const count = readSync(fd, bytes, offset, length - offset, offset);
      if (count === 0) break;
      offset += count;
    }
    if (offset !== length) throw fail('PI_PROJECT_SWITCH_RACE', 'project-switch file read was short');
    const openedAfter = fstatSync(fd, { bigint: true });
    const pathAfter = lstatSync(path, { bigint: true });
    if (!sameFileState(openedBefore, openedAfter) || !sameFileState(openedAfter, pathAfter)) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'project-switch file changed during read');
    }
    return { fd, bytes, stat: openedAfter };
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    throw error;
  }
}

function strictReadFile(path, maxBytes, code = 'PI_PROJECT_SWITCH_STATE_CORRUPT', testStage = null) {
  const pinned = openPinnedFile(path, maxBytes, code, testStage);
  try {
    return { bytes: pinned.bytes, stat: pinned.stat };
  } finally {
    closeSync(pinned.fd);
  }
}

function parseJsonFile(path, maxBytes = MAX_MANIFEST_BYTES, testStage = null) {
  const read = strictReadFile(path, maxBytes, 'PI_PROJECT_SWITCH_STATE_CORRUPT', testStage);
  let value;
  try {
    value = JSON.parse(UTF8.decode(read.bytes));
  } catch (error) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'project-switch manifest is malformed', error);
  }
  return { ...read, value };
}

function validateActive(value, conversationId = null) {
  if (
    !exactKeys(value, ACTIVE_KEYS) ||
    value.schema !== SCHEMAS.active ||
    value.version !== VERSION ||
    !SHA256.test(value.operationKey ?? '') ||
    !SHA256.test(value.rotationId ?? '') ||
    !SAFE_ID.test(value.conversationId ?? '') ||
    (conversationId !== null && value.conversationId !== conversationId) ||
    !assertBoundedString(value.expectedRuntimeSessionId, MAX_RUNTIME_ID_BYTES) ||
    operationKeyFor(value.conversationId, value.expectedRuntimeSessionId) !== value.operationKey
  ) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'active project-switch claim is invalid');
  }
  return value;
}

function contextTuple(snapshot) {
  return {
    contextMirrorSchemaVersion: snapshot.schemaVersion,
    contextMirrorOwner: snapshot.owner,
    turnCount: snapshot.turnCount,
    turnsSha256: snapshot.turnsSha256,
    seedPayloadSha256: snapshot.seedPayloadSha256,
    seedRendererContract: PI_CROSS_ENGINE_CONTEXT_CONTRACT,
  };
}

function assertContextTuple(value) {
  if (
    value.contextMirrorSchemaVersion !== 1 ||
    value.contextMirrorOwner !== 'pi' ||
    !Number.isSafeInteger(value.turnCount) ||
    value.turnCount < 1 ||
    value.turnCount > 40 ||
    !SHA256.test(value.turnsSha256 ?? '') ||
    !SHA256.test(value.seedPayloadSha256 ?? '') ||
    JSON.stringify(value.seedRendererContract) !== JSON.stringify(PI_CROSS_ENGINE_CONTEXT_CONTRACT)
  ) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'project-switch context receipt is invalid');
  }
}

function sameContext(left, right) {
  return CONTEXT_KEYS.every((key) => JSON.stringify(left[key]) === JSON.stringify(right[key]));
}

async function snapshotExpected(conversationId, expectedRuntimeSessionId, expected = null) {
  let snapshot;
  try {
    snapshot = await snapshotPiConversationContext(conversationId, {
      expectedRuntimeSessionId,
    });
  } catch (error) {
    throw fail('PI_PROJECT_SWITCH_CONTEXT_INVALID', 'canonical Pi context is unavailable', error);
  }
  const tuple = contextTuple(snapshot);
  assertContextTuple(tuple);
  if (expected && !sameContext(tuple, expected)) {
    throw fail('PI_PROJECT_SWITCH_CONTEXT_INVALID', 'canonical Pi context changed during archive');
  }
  return tuple;
}

function assertBoundedString(value, maxBytes) {
  return typeof value === 'string' && value.length > 0 && Buffer.byteLength(value, 'utf8') <= maxBytes;
}

function parseJsonl(bytes) {
  if (bytes.length === 0 || bytes[bytes.length - 1] !== 0x0a) {
    throw fail('PI_PROJECT_SWITCH_PERSISTENCE_CORRUPT', 'Pi persistence is not newline terminated');
  }
  try {
    UTF8.decode(bytes);
  } catch (error) {
    throw fail('PI_PROJECT_SWITCH_PERSISTENCE_CORRUPT', 'Pi persistence is not valid UTF-8', error);
  }
  const lines = [];
  let start = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    if (bytes[index] !== 0x0a) continue;
    const length = index - start;
    if (length <= 0 || length > MAX_LINE_BYTES) {
      throw fail('PI_PROJECT_SWITCH_PERSISTENCE_CORRUPT', 'Pi JSONL line is out of bounds');
    }
    if (lines.length >= MAX_LINES) {
      throw fail('PI_PROJECT_SWITCH_PERSISTENCE_CORRUPT', 'Pi JSONL has too many lines');
    }
    const lineBytes = bytes.subarray(start, index);
    let value;
    try {
      value = JSON.parse(UTF8.decode(lineBytes));
    } catch (error) {
      throw fail('PI_PROJECT_SWITCH_PERSISTENCE_CORRUPT', 'Pi JSONL contains malformed JSON', error);
    }
    if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.type !== 'string' || value.type.length === 0) {
      throw fail('PI_PROJECT_SWITCH_PERSISTENCE_CORRUPT', 'Pi JSONL entry is invalid');
    }
    lines.push({ value, bytes: lineBytes });
    start = index + 1;
  }
  const header = lines[0];
  if (
    !header ||
    header.bytes.length > MAX_HEADER_BYTES ||
    header.value.type !== 'session' ||
    !assertBoundedString(header.value.id, MAX_HEADER_ID_BYTES) ||
    !assertBoundedString(header.value.cwd, MAX_HEADER_CWD_BYTES) ||
    lines.slice(1).some((line) => line.value.type === 'session')
  ) {
    throw fail('PI_PROJECT_SWITCH_PERSISTENCE_CORRUPT', 'Pi JSONL session header is invalid');
  }
  return { header, lineCount: lines.length };
}

function readJsonlStrict(path, name) {
  const read = strictReadFile(path, MAX_FILE_BYTES, 'PI_PROJECT_SWITCH_PERSISTENCE_UNSAFE');
  if (read.stat.nlink !== 1n) {
    throw fail('PI_PROJECT_SWITCH_PERSISTENCE_UNSAFE', 'Pi JSONL has an unsafe hard link');
  }
  const parsed = parseJsonl(read.bytes);
  const mtimeMs = Number(read.stat.mtimeNs / 1_000_000n);
  return {
    record: {
      name,
      device: String(read.stat.dev),
      inode: String(read.stat.ino),
      size: Number(read.stat.size),
      nlink: Number(read.stat.nlink),
      mtimeMs,
      mtimeNs: String(read.stat.mtimeNs),
      ctimeNs: String(read.stat.ctimeNs),
      lineCount: parsed.lineCount,
      sha256: sha256(read.bytes),
      headerId: parsed.header.value.id,
      headerByteLength: parsed.header.bytes.length,
      headerSha256: sha256(parsed.header.bytes),
    },
    header: parsed.header.value,
    bytes: read.bytes,
  };
}

function validateLineageReceipt(path, conversationId, jsonlByName) {
  const read = strictReadFile(path, MAX_LINEAGE_RECEIPT_BYTES, 'PI_PROJECT_SWITCH_PERSISTENCE_UNSAFE');
  if (read.stat.nlink !== 1n) {
    throw fail('PI_PROJECT_SWITCH_PERSISTENCE_UNSAFE', 'lineage receipt has an unsafe hard link');
  }
  let value;
  try {
    value = JSON.parse(UTF8.decode(read.bytes));
  } catch (error) {
    throw fail('PI_PROJECT_SWITCH_PERSISTENCE_CORRUPT', 'lineage receipt is malformed', error);
  }
  if (
    !exactKeys(value, ['schema', 'version', 'claimId', 'inputDigest', 'executionOwnerConversationId', 'processGeneration', 'source', 'target']) ||
    !exactKeys(value.source, ['conversationId', 'runtimeSessionId', 'path']) ||
    !exactKeys(value.target, ['conversationId', 'runtimeSessionId', 'jsonlFilename', 'prefixByteLength', 'prefixSha256', 'parentSession']) ||
    value.schema !== 'orion.pi-lineage.clone-receipt' ||
    value.version !== 2 ||
    !SAFE_ID.test(value.claimId ?? '') ||
    !SHA256.test(value.inputDigest ?? '') ||
    !SAFE_ID.test(value.executionOwnerConversationId ?? '') ||
    value.executionOwnerConversationId !== value.source.conversationId ||
    !/^[1-9]\d*$/.test(value.processGeneration ?? '') ||
    !assertBoundedString(value.processGeneration, MAX_RUNTIME_ID_BYTES) ||
    !SAFE_ID.test(value.source.conversationId ?? '') ||
    !assertBoundedString(value.source.runtimeSessionId, MAX_RUNTIME_ID_BYTES) ||
    !assertBoundedString(value.source.path, MAX_HEADER_CWD_BYTES) ||
    value.source.path !== resolve(value.source.path) ||
    !SAFE_FILE.test(basename(value.source.path)) ||
    value.target.conversationId !== conversationId ||
    !assertBoundedString(value.target.runtimeSessionId, MAX_RUNTIME_ID_BYTES) ||
    !SAFE_FILE.test(value.target.jsonlFilename ?? '') ||
    !SHA256.test(value.target.prefixSha256 ?? '') ||
    !Number.isSafeInteger(value.target.prefixByteLength) ||
    value.target.prefixByteLength <= 0 ||
    value.target.prefixByteLength > MAX_FILE_BYTES ||
    !assertBoundedString(value.target.parentSession, MAX_HEADER_CWD_BYTES) ||
    value.target.parentSession !== value.source.path ||
    resolve(value.target.parentSession) !== value.source.path
  ) {
    throw fail('PI_PROJECT_SWITCH_PERSISTENCE_CORRUPT', 'lineage receipt schema is invalid');
  }
  const target = jsonlByName.get(value.target.jsonlFilename);
  if (
    !target ||
    target.record.headerId !== value.target.runtimeSessionId ||
    !assertBoundedString(target.header.parentSession, MAX_HEADER_CWD_BYTES) ||
    target.header.parentSession !== value.source.path ||
    resolve(target.header.parentSession) !== value.source.path ||
    value.target.prefixByteLength > target.bytes.length ||
    sha256(target.bytes.subarray(0, value.target.prefixByteLength)) !== value.target.prefixSha256
  ) {
    throw fail('PI_PROJECT_SWITCH_PERSISTENCE_CORRUPT', 'lineage receipt target does not match persistence');
  }
  return {
    kind: 'piLineageCloneReceipt',
    name: '.orion-lineage-receipt.json',
    device: String(read.stat.dev),
    inode: String(read.stat.ino),
    size: Number(read.stat.size),
    nlink: Number(read.stat.nlink),
    mtimeNs: String(read.stat.mtimeNs),
    ctimeNs: String(read.stat.ctimeNs),
    sha256: sha256(read.bytes),
    schemaVersion: value.version,
    claimId: value.claimId,
    inputDigest: value.inputDigest,
    executionOwnerConversationId: value.executionOwnerConversationId,
    processGeneration: value.processGeneration,
    sourceConversationId: value.source.conversationId,
    sourceRuntimeSessionId: value.source.runtimeSessionId,
    sourcePathSha256: sha256(value.source.path),
    targetRuntimeSessionId: value.target.runtimeSessionId,
    targetJsonlFilename: value.target.jsonlFilename,
    prefixByteLength: value.target.prefixByteLength,
    prefixSha256: value.target.prefixSha256,
    parentSessionSha256: sha256(resolve(value.target.parentSession)),
  };
}

function inventoryPersistence(path, conversationId, expectedRuntimeSessionId) {
  const parentPath = dirname(path);
  const parentBefore = assertRealDirectory(parentPath, 'Pi persistence parent');
  const parentNamesBefore = readdirSync(parentPath).sort();
  if (!parentNamesBefore.includes(basename(path))) {
    throw fail('PI_PROJECT_SWITCH_RACE', 'Pi persistence parent changed during inventory');
  }
  const directoryBefore = assertRealDirectory(path, 'Pi persistence source');
  const names = readdirSync(path).sort();
  if (names.length === 0 || names.length > MAX_JSONL_FILES + 1) {
    throw fail('PI_PROJECT_SWITCH_PERSISTENCE_CORRUPT', 'Pi persistence inventory is out of bounds');
  }
  const jsonlNames = names.filter((name) => name !== '.orion-lineage-receipt.json');
  if (
    jsonlNames.length < 1 ||
    jsonlNames.length > MAX_JSONL_FILES ||
    jsonlNames.some((name) => !SAFE_FILE.test(name)) ||
    names.some((name) => name !== '.orion-lineage-receipt.json' && !jsonlNames.includes(name))
  ) {
    throw fail('PI_PROJECT_SWITCH_PERSISTENCE_UNSAFE', 'Pi persistence contains an unexpected entry');
  }
  const files = [];
  const full = new Map();
  let totalBytes = 0;
  for (const name of jsonlNames) {
    const item = readJsonlStrict(join(path, name), name);
    files.push(item.record);
    full.set(name, item);
    totalBytes += item.record.size;
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw fail('PI_PROJECT_SWITCH_PERSISTENCE_CORRUPT', 'Pi persistence total size is too large');
    }
  }
  const expected = [...full.values()].filter(({ record }) => record.headerId === expectedRuntimeSessionId);
  if (expected.length !== 1) {
    throw fail('PI_PROJECT_SWITCH_RUNTIME_MISMATCH', 'expected Pi runtime is not uniquely persisted');
  }
  let expectedCwd;
  try {
    expectedCwd = resolve(expected[0].header.cwd);
  } catch (error) {
    throw fail('PI_PROJECT_SWITCH_PERSISTENCE_CORRUPT', 'Pi session cwd is invalid', error);
  }
  const sameCwd = [...full.values()].filter((item) => {
    try {
      return resolve(item.header.cwd) === expectedCwd;
    } catch {
      return false;
    }
  });
  const greatest = Math.max(...sameCwd.map(({ record }) => record.mtimeMs));
  const winners = sameCwd.filter(({ record }) => record.mtimeMs === greatest);
  if (winners.length !== 1 || winners[0].record.name !== expected[0].record.name) {
    throw fail('PI_PROJECT_SWITCH_RUNTIME_MISMATCH', 'expected Pi runtime is not the unique resume candidate');
  }
  const receiptName = names.includes('.orion-lineage-receipt.json');
  const lineageReceipt = receiptName
    ? validateLineageReceipt(join(path, '.orion-lineage-receipt.json'), conversationId, full)
    : null;
  const namesAfter = readdirSync(path).sort();
  const directoryAfter = assertRealDirectory(path, 'Pi persistence source');
  const parentAfter = assertRealDirectory(parentPath, 'Pi persistence parent');
  const parentNamesAfter = readdirSync(parentPath).sort();
  if (
    namesAfter.join('\0') !== names.join('\0') ||
    !sameDirectoryState(directoryBefore, directoryAfter) ||
    !sameDirectoryState(parentBefore, parentAfter) ||
    parentNamesBefore.join('\0') !== parentNamesAfter.join('\0') ||
    !parentNamesAfter.includes(basename(path))
  ) {
    throw fail('PI_PROJECT_SWITCH_RACE', 'Pi persistence directory changed during inventory');
  }
  return {
    directory: statIdentity(directoryAfter),
    activeFile: {
      name: expected[0].record.name,
      headerId: expected[0].record.headerId,
      headerByteLength: expected[0].record.headerByteLength,
      headerSha256: expected[0].record.headerSha256,
    },
    inventory: { fileCount: files.length, totalBytes, files, lineageReceipt },
  };
}

function assertSourceParent(root, expected = null) {
  const parent = join(root, 'pi-sessions');
  const stat = assertRealDirectory(parent, 'Pi sessions parent');
  if (expected && !sameInode(stat, expected)) {
    throw fail('PI_PROJECT_SWITCH_RACE', 'Pi sessions parent identity changed');
  }
  return stat;
}

function fsyncPersistence(path, identity) {
  const records = [...identity.inventory.files];
  if (identity.inventory.lineageReceipt) records.push(identity.inventory.lineageReceipt);
  for (const record of records) {
    const filePath = join(path, record.name);
    let fd;
    try {
      // Windows requires a write-capable handle for fsync/FlushFileBuffers.
      // Keep the narrower read-only handle everywhere else, and never weaken
      // the fail-closed file fsync below.
      const access = process.platform === 'win32' ? fsConstants.O_RDWR : fsConstants.O_RDONLY;
      fd = openSync(filePath, access | (fsConstants.O_NOFOLLOW || 0));
      const stat = fstatSync(fd, { bigint: true });
      if (
        !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n ||
        String(stat.dev) !== record.device || String(stat.ino) !== record.inode ||
        Number(stat.size) !== record.size || Number(stat.nlink) !== record.nlink ||
        String(stat.mtimeNs) !== record.mtimeNs ||
        String(stat.ctimeNs) !== record.ctimeNs
      ) throw fail('PI_PROJECT_SWITCH_RACE', 'Pi persistence changed before file fsync');
      fsyncChecked(fd, `persistenceFile:${record.name}`);
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
    fsyncDirectory(path, 'persistenceDirectory');
}

function validSourceIdentity(value) {
  if (
    !exactKeys(value, ['directory', 'activeFile', 'inventory']) ||
    !exactKeys(value.directory, ['device', 'inode']) ||
    !exactKeys(value.activeFile, ['name', 'headerId', 'headerByteLength', 'headerSha256']) ||
    !exactKeys(value.inventory, ['fileCount', 'totalBytes', 'files', 'lineageReceipt']) ||
    !/^(0|[1-9]\d*)$/.test(value.directory.device) ||
    !/^[1-9]\d*$/.test(value.directory.inode) ||
    !SAFE_FILE.test(value.activeFile.name ?? '') ||
    !assertBoundedString(value.activeFile.headerId, MAX_HEADER_ID_BYTES) ||
    !Number.isSafeInteger(value.activeFile.headerByteLength) ||
    value.activeFile.headerByteLength < 1 ||
    value.activeFile.headerByteLength > MAX_HEADER_BYTES ||
    !SHA256.test(value.activeFile.headerSha256 ?? '') ||
    !Array.isArray(value.inventory.files) ||
    value.inventory.files.length !== value.inventory.fileCount ||
    value.inventory.fileCount < 1 ||
    value.inventory.fileCount > MAX_JSONL_FILES ||
    value.inventory.totalBytes < 1 ||
    value.inventory.totalBytes > MAX_TOTAL_BYTES ||
    !Number.isSafeInteger(value.inventory.totalBytes) ||
    value.inventory.files.reduce((total, file) => total + (file?.size ?? 0), 0) !== value.inventory.totalBytes ||
    new Set(value.inventory.files.map((file) => file?.name)).size !== value.inventory.files.length
  ) return false;
  const fileKeys = ['name', 'device', 'inode', 'size', 'nlink', 'mtimeMs', 'mtimeNs', 'ctimeNs', 'lineCount', 'sha256', 'headerId', 'headerByteLength', 'headerSha256'];
  const filesValid = value.inventory.files.every((file) =>
    exactKeys(file, fileKeys) &&
    SAFE_FILE.test(file.name) &&
    /^(0|[1-9]\d*)$/.test(file.device) &&
    /^[1-9]\d*$/.test(file.inode) &&
    Number.isSafeInteger(file.size) && file.size > 0 && file.size <= MAX_FILE_BYTES &&
    file.nlink === 1 &&
    Number.isSafeInteger(file.mtimeMs) &&
    /^(0|[1-9]\d*)$/.test(file.mtimeNs) &&
    /^(0|[1-9]\d*)$/.test(file.ctimeNs) &&
    Number(BigInt(file.mtimeNs) / 1_000_000n) === file.mtimeMs &&
    Number.isSafeInteger(file.lineCount) && file.lineCount >= 1 && file.lineCount <= MAX_LINES &&
    SHA256.test(file.sha256) && SHA256.test(file.headerSha256) &&
    assertBoundedString(file.headerId, MAX_HEADER_ID_BYTES) &&
    Number.isSafeInteger(file.headerByteLength) && file.headerByteLength >= 1 &&
    file.headerByteLength <= MAX_HEADER_BYTES);
  if (!filesValid) return false;
  const activeRecord = value.inventory.files.find((file) => file.name === value.activeFile.name);
  if (
    !activeRecord ||
    activeRecord.headerId !== value.activeFile.headerId ||
    activeRecord.headerByteLength !== value.activeFile.headerByteLength ||
    activeRecord.headerSha256 !== value.activeFile.headerSha256
  ) return false;
  const lineage = value.inventory.lineageReceipt;
  if (lineage === null) return true;
  const lineageKeys = [
    'kind', 'name', 'device', 'inode', 'size', 'nlink', 'mtimeNs', 'ctimeNs', 'sha256',
    'schemaVersion', 'claimId', 'inputDigest', 'executionOwnerConversationId',
    'processGeneration', 'sourceConversationId', 'sourceRuntimeSessionId',
    'sourcePathSha256', 'targetRuntimeSessionId', 'targetJsonlFilename',
    'prefixByteLength', 'prefixSha256', 'parentSessionSha256',
  ];
  const target = value.inventory.files.find((file) => file.name === lineage.targetJsonlFilename);
  return (
    exactKeys(lineage, lineageKeys) &&
    lineage.kind === 'piLineageCloneReceipt' &&
    lineage.name === '.orion-lineage-receipt.json' &&
    /^(0|[1-9]\d*)$/.test(lineage.device) &&
    /^[1-9]\d*$/.test(lineage.inode) &&
    Number.isSafeInteger(lineage.size) && lineage.size > 0 &&
    lineage.size <= MAX_LINEAGE_RECEIPT_BYTES &&
    lineage.nlink === 1 &&
    /^(0|[1-9]\d*)$/.test(lineage.mtimeNs) &&
    /^(0|[1-9]\d*)$/.test(lineage.ctimeNs) &&
    SHA256.test(lineage.sha256) &&
    lineage.schemaVersion === 2 &&
    SAFE_ID.test(lineage.claimId) &&
    SHA256.test(lineage.inputDigest) &&
    SAFE_ID.test(lineage.executionOwnerConversationId) &&
    lineage.executionOwnerConversationId === lineage.sourceConversationId &&
    /^[1-9]\d*$/.test(lineage.processGeneration) &&
    assertBoundedString(lineage.processGeneration, MAX_RUNTIME_ID_BYTES) &&
    SAFE_ID.test(lineage.sourceConversationId) &&
    assertBoundedString(lineage.sourceRuntimeSessionId, MAX_RUNTIME_ID_BYTES) &&
    SHA256.test(lineage.sourcePathSha256) &&
    assertBoundedString(lineage.targetRuntimeSessionId, MAX_RUNTIME_ID_BYTES) &&
    SAFE_FILE.test(lineage.targetJsonlFilename) &&
    Number.isSafeInteger(lineage.prefixByteLength) &&
    lineage.prefixByteLength > 0 &&
    lineage.prefixByteLength <= MAX_FILE_BYTES &&
    SHA256.test(lineage.prefixSha256) &&
    SHA256.test(lineage.parentSessionSha256) &&
    lineage.parentSessionSha256 === lineage.sourcePathSha256 &&
    target?.headerId === lineage.targetRuntimeSessionId &&
    lineage.prefixByteLength <= target.size
  );
}

function sameIdentityValue(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function attestArchiveMetadata(path, expected) {
  if (!validSourceIdentity(expected)) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'archived source identity is invalid');
  }
  const dir = assertRealDirectory(path, 'archived payload');
  if (String(dir.dev) !== expected.directory.device || String(dir.ino) !== expected.directory.inode) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'archived payload directory identity changed');
  }
  const expectedNames = expected.inventory.files.map((file) => file.name);
  if (expected.inventory.lineageReceipt) expectedNames.push('.orion-lineage-receipt.json');
  const names = readdirSync(path).sort();
  if (names.join('\0') !== expectedNames.sort().join('\0')) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'archived payload inventory changed');
  }
  for (const file of expected.inventory.files) {
    const stat = lstatSync(join(path, file.name), { bigint: true });
    if (
      !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n ||
      String(stat.dev) !== file.device || String(stat.ino) !== file.inode ||
      Number(stat.size) !== file.size || Number(stat.nlink) !== file.nlink ||
      String(stat.mtimeNs) !== file.mtimeNs ||
      String(stat.ctimeNs) !== file.ctimeNs
    ) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'archived payload file identity changed');
    }
  }
  const receipt = expected.inventory.lineageReceipt;
  if (receipt) {
    const stat = lstatSync(join(path, receipt.name), { bigint: true });
    if (
      !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n ||
      String(stat.dev) !== receipt.device || String(stat.ino) !== receipt.inode ||
      Number(stat.size) !== receipt.size || Number(stat.nlink) !== receipt.nlink ||
      String(stat.mtimeNs) !== receipt.mtimeNs ||
      String(stat.ctimeNs) !== receipt.ctimeNs
    ) throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'archived lineage receipt identity changed');
  }
}

function readExpectedManifest(path, expectedBytes, validate) {
  const read = strictReadFile(path, MAX_MANIFEST_BYTES);
  if (!read.bytes.equals(expectedBytes)) {
    throw fail('PI_PROJECT_SWITCH_STATE_COLLISION', 'project-switch manifest bytes collided');
  }
  let value;
  try { value = JSON.parse(UTF8.decode(read.bytes)); } catch (error) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'project-switch manifest is malformed', error);
  }
  validate?.(value);
  return { value, stat: read.stat, bytes: read.bytes };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cleanupPublicationTemps(dir, finalPath, expectedBytes, artifact) {
  const finalName = basename(finalPath);
  const pattern = new RegExp(`^\\.${escapeRegExp(finalName)}\\.([1-9]\\d*)\\.([A-Za-z0-9-]+)\\.${artifact}\\.tmp$`);
  const names = readdirSync(dir).filter((name) => pattern.test(name)).sort();
  if (names.length > MAX_TEMP_CANDIDATES) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'too many project-switch publication temps');
  }
  let final = lstatOrNull(finalPath);
  for (const name of names) {
    const match = pattern.exec(name);
    const pid = Number(match[1]);
    if (pid !== process.pid && processAlive(pid)) {
      throw fail('PI_PROJECT_SWITCH_BUSY', 'project-switch publication is still active');
    }
    const tempPath = join(dir, name);
    const tempRead = strictReadFile(tempPath, MAX_MANIFEST_BYTES);
    if (!tempRead.bytes.equals(expectedBytes)) {
      throw fail('PI_PROJECT_SWITCH_STATE_COLLISION', 'project-switch publication temp collided');
    }
    final = lstatOrNull(finalPath);
    if (final && sameInode(final, tempRead.stat)) {
      if (tempRead.stat.nlink !== 2n || final.nlink !== 2n) {
        throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'publication link state is invalid');
      }
    } else if (tempRead.stat.nlink !== 1n) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'publication temp has an unexplained hard link');
    }
    const current = lstatSync(tempPath, { bigint: true });
    if (!sameFileState(current, tempRead.stat)) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'publication temp changed before cleanup');
    }
    unlinkSync(tempPath);
    fsyncDirectory(dir, 'publicationTempCleanup');
  }
  final = lstatOrNull(finalPath);
  const allowedFinalLinks = artifact === 'archiveClaim' || artifact === 'activeClaim' ? 2n : 1n;
  if (final && (final.nlink < 1n || final.nlink > allowedFinalLinks)) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'published manifest has unexplained links');
  }
}

function cleanupCommittedPublicationTemps(dir) {
  const pattern = /^\.(.+)\.([1-9]\d*)\.([A-Za-z0-9-]+)\.(activeClaim|intent|archiveClaim|prepared)\.tmp$/;
  const names = readdirSync(dir).filter((name) => pattern.test(name)).sort();
  if (names.length > MAX_TEMP_CANDIDATES) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'too many committed publication temps');
  }
  for (const name of names) {
    const [, finalName, pidText] = pattern.exec(name);
    const pid = Number(pidText);
    const finalPath = join(dir, finalName);
    if (!lstatOrNull(finalPath)) continue;
    if (pid !== process.pid && processAlive(pid)) {
      throw fail('PI_PROJECT_SWITCH_BUSY', 'project-switch publication is still active');
    }
    const tempPath = join(dir, name);
    const temp = strictReadFile(tempPath, MAX_MANIFEST_BYTES);
    const final = strictReadFile(finalPath, MAX_MANIFEST_BYTES);
    if (!temp.bytes.equals(final.bytes)) {
      throw fail('PI_PROJECT_SWITCH_STATE_COLLISION', 'publication temp differs from its final');
    }
    if (!sameInode(temp.stat, final.stat)) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'publication temp identity is ambiguous');
    }
    if (temp.stat.nlink !== 2n || final.stat.nlink !== 2n) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'publication temp linkage is invalid');
    }
    const current = lstatSync(tempPath, { bigint: true });
    if (!sameInode(current, temp.stat) || !current.isFile() || current.isSymbolicLink()) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'committed publication temp changed');
    }
    unlinkSync(tempPath);
    fsyncDirectory(dir, 'committedPublicationTempCleanup');
  }
}

function isPublicationTempName(name) {
  return /^\.(.+)\.([1-9]\d*)\.([A-Za-z0-9-]+)\.(activeClaim|intent|archiveClaim|prepared)\.tmp$/.test(name);
}

function isConsumePublicationArtifact(artifact) {
  return artifact === 'attempt' || artifact === 'claim' || artifact === 'consumed' || artifact === 'released';
}

async function publishImmutable({ dir, finalPath, value, artifact, onStage }) {
  const bytes = canonicalBytes(value);
  if (bytes.length > MAX_MANIFEST_BYTES) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'project-switch manifest exceeds its bound');
  }
  cleanupPublicationTemps(dir, finalPath, bytes, artifact);
  const existing = lstatOrNull(finalPath);
  if (existing) {
    readExpectedManifest(finalPath, bytes);
    return false;
  }
  const token = randomUUID();
  const tempPath = join(dir, `.${basename(finalPath)}.${process.pid}.${token}.${artifact}.tmp`);
  let fd;
  let tempStat;
  try {
    fd = openSync(tempPath, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL, 0o600);
    writeFileSync(fd, bytes);
    fsyncChecked(fd, `manifestTemp:${artifact}`);
    tempStat = fstatSync(fd, { bigint: true });
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  await onStage?.(`${artifact}TempFlushed`, { artifact });
  if (isConsumePublicationArtifact(artifact)) {
    await invokeConsumePublicationSeam(`${artifact}TempFlushedBeforeFinalLink`, {
      artifact,
      dir,
      finalPath,
      tempPath,
    });
  }
  try {
    const tempRead = strictReadFile(tempPath, MAX_MANIFEST_BYTES);
    if (!sameInode(tempStat, tempRead.stat) || !tempRead.bytes.equals(bytes)) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'publication temp changed before link');
    }
    try {
      linkSync(tempPath, finalPath);
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      let adoptionError = null;
      try {
        readExpectedManifest(finalPath, bytes);
      } catch (readError) {
        adoptionError = readError;
      }
      const currentTemp = lstatSync(tempPath, { bigint: true });
      if (!sameFileState(currentTemp, tempStat)) {
        throw fail('PI_PROJECT_SWITCH_RACE', 'publication temp changed after collision');
      }
      unlinkSync(tempPath);
      fsyncDirectory(dir, `manifestCollisionCleanup:${artifact}`);
      if (adoptionError) throw adoptionError;
      return false;
    }
    fsyncDirectory(dir, `manifestLinked:${artifact}`);
    await onStage?.(`${artifact}LinkedBeforeTempUnlink`, { artifact });
    const finalStat = lstatSync(finalPath, { bigint: true });
    if (!sameInode(finalStat, tempStat) || finalStat.nlink < 2n) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'published manifest identity changed');
    }
    unlinkSync(tempPath);
    fsyncDirectory(dir, `manifestTempUnlinked:${artifact}`);
    readExpectedManifest(finalPath, bytes);
    return true;
  } catch (error) {
    // Preserve the exact temp when publication may be durable; recovery owns it.
    throw error;
  }
}

function publishImmutableSync({ dir, finalPath, value, artifact }) {
  const bytes = canonicalBytes(value);
  if (bytes.length > MAX_MANIFEST_BYTES) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'project-switch manifest exceeds its bound');
  }
  cleanupPublicationTemps(dir, finalPath, bytes, artifact);
  const existing = lstatOrNull(finalPath);
  if (existing) {
    readExpectedManifest(finalPath, bytes);
    return false;
  }
  const token = randomUUID();
  const tempPath = join(dir, `.${basename(finalPath)}.${process.pid}.${token}.${artifact}.tmp`);
  let fd;
  let tempStat;
  try {
    try {
      fd = openSync(tempPath, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL, 0o600);
      writeFileSync(fd, bytes);
      fsyncChecked(fd, `manifestTemp:${artifact}`);
      tempStat = fstatSync(fd, { bigint: true });
    } catch (error) {
      // A temp that never passed fsync must not be treated as recoverably durable.
      if (!tempStat) {
        try {
          unlinkSync(tempPath);
          fsyncDirectory(dir, `manifestTempCleanupAfterError:${artifact}`);
        } catch {}
      }
      throw error;
    }
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  if (isConsumePublicationArtifact(artifact)) {
    invokeConsumePublicationSeamSync(`${artifact}TempFlushedBeforeFinalLink`, {
      artifact,
      dir,
      finalPath,
      tempPath,
    });
  }
  const tempRead = strictReadFile(tempPath, MAX_MANIFEST_BYTES);
  if (!sameInode(tempStat, tempRead.stat) || !tempRead.bytes.equals(bytes)) {
    throw fail('PI_PROJECT_SWITCH_RACE', 'publication temp changed before link');
  }
  try {
    linkSync(tempPath, finalPath);
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    let adoptionError = null;
    try {
      readExpectedManifest(finalPath, bytes);
    } catch (readError) {
      adoptionError = readError;
    }
    const currentTemp = lstatSync(tempPath, { bigint: true });
    if (!sameFileState(currentTemp, tempStat)) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'publication temp changed after collision');
    }
    unlinkSync(tempPath);
    fsyncDirectory(dir, `manifestCollisionCleanup:${artifact}`);
    if (adoptionError) throw adoptionError;
    return false;
  }
  fsyncDirectory(dir, `manifestLinked:${artifact}`);
  const finalStat = lstatSync(finalPath, { bigint: true });
  if (!sameInode(finalStat, tempStat) || finalStat.nlink < 2n) {
    throw fail('PI_PROJECT_SWITCH_RACE', 'published manifest identity changed');
  }
  unlinkSync(tempPath);
  fsyncDirectory(dir, `manifestTempUnlinked:${artifact}`);
  readExpectedManifest(finalPath, bytes);
  return true;
}

function currentConsumeOwner() {
  const processGeneration = process.env.ORION_PROCESS_GENERATION;
  if (!/^[1-9]\d*$/.test(processGeneration ?? '')) {
    throw fail(
      'PI_PROJECT_SWITCH_OWNER_INVALID',
      'project-switch consume requires a valid ORION_PROCESS_GENERATION',
    );
  }
  return {
    pid: process.pid,
    ownerToken: CONSUME_OWNER_TOKEN,
    processGeneration,
  };
}

function sameConsumeOwner(left, right) {
  return (
    left?.pid === right?.pid &&
    left?.ownerToken === right?.ownerToken &&
    left?.processGeneration === right?.processGeneration
  );
}

function validateConsumeOwner(value) {
  if (
    !exactKeys(value, CONSUME_OWNER_KEYS) ||
    !Number.isSafeInteger(value.pid) ||
    value.pid <= 0 ||
    !SAFE_ID.test(value.ownerToken ?? '') ||
    !/^[1-9]\d*$/.test(value.processGeneration ?? '') ||
    !assertBoundedString(value.processGeneration, MAX_RUNTIME_ID_BYTES)
  ) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'project-switch consume owner is invalid');
  }
  return value;
}

function validateConsumeAttemptRecord(value, operationKey = null) {
  if (
    !exactKeys(value, CONSUME_ATTEMPT_KEYS) ||
    value.schema !== SCHEMAS.consumeAttempt ||
    value.version !== VERSION ||
    !SHA256.test(value.operationKey ?? '') ||
    (operationKey !== null && value.operationKey !== operationKey) ||
    !SAFE_ID.test(value.conversationId ?? '') ||
    !assertBoundedString(value.expectedRuntimeSessionId, MAX_RUNTIME_ID_BYTES) ||
    operationKeyFor(value.conversationId, value.expectedRuntimeSessionId) !== value.operationKey ||
    !assertBoundedString(value.adoptedRuntimeSessionId, MAX_RUNTIME_ID_BYTES) ||
    !Number.isSafeInteger(value.attemptOrdinal) ||
    value.attemptOrdinal < 1 ||
    value.attemptOrdinal > MAX_CONSUME_RECORDS ||
    !SAFE_FILE.test(value.sessionFilename ?? '') ||
    !assertBoundedString(value.effectiveCwd, MAX_HEADER_CWD_BYTES) ||
    sha256(resolve(value.effectiveCwd)) !== value.effectiveCwdSha256 ||
    !SHA256.test(value.effectiveCwdSha256 ?? '') ||
    !assertBoundedString(value.headerTimestamp, MAX_HEADER_ID_BYTES) ||
    !SHA256.test(value.plannedHeaderSha256 ?? '') ||
    !SHA256.test(value.preparedSha256 ?? '')
  ) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'project-switch consume attempt is invalid');
  }
  validateConsumeOwner(value.owner);
  return value;
}

function validateConsumeRecordAttemptFields(value, operationKey = null) {
  return validateConsumeAttemptRecord({
    schema: SCHEMAS.consumeAttempt,
    version: VERSION,
    ...Object.fromEntries(CONSUME_ATTEMPT_KEYS.filter((key) => key !== 'schema' && key !== 'version').map((key) => [key, value[key]])),
  }, operationKey);
}

function validateConsumeClaimRecord(value, operationKey = null) {
  if (
    !exactKeys(value, CONSUME_CLAIM_KEYS) ||
    value.schema !== SCHEMAS.consumeClaim ||
    value.version !== VERSION ||
    !SHA256.test(value.attemptSha256 ?? '') ||
    !/^(0|[1-9]\d*)$/.test(value.headerDevice ?? '') ||
    !/^[1-9]\d*$/.test(value.headerInode ?? '') ||
    !Number.isSafeInteger(value.headerSize) ||
    value.headerSize < 1 ||
    value.headerSize > MAX_FILE_BYTES ||
    value.headerNlink !== 1 ||
    !/^(0|[1-9]\d*)$/.test(value.headerMtimeNs ?? '') ||
    !/^(0|[1-9]\d*)$/.test(value.headerCtimeNs ?? '') ||
    !SHA256.test(value.headerSha256 ?? '')
  ) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'project-switch consume claim is invalid');
  }
  validateConsumeRecordAttemptFields(value, operationKey);
  return value;
}

function validateConsumeConsumedRecord(value, operationKey = null) {
  if (
    !exactKeys(value, CONSUME_CONSUMED_KEYS) ||
    value.schema !== SCHEMAS.consumeConsumed ||
    value.version !== VERSION ||
    !SHA256.test(value.attemptSha256 ?? '') ||
    !SHA256.test(value.claimSha256 ?? '')
  ) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'project-switch consume completion is invalid');
  }
  validateConsumeRecordAttemptFields(value, operationKey);
  return value;
}

function validateConsumeReleasedRecord(value, operationKey = null) {
  if (
    !exactKeys(value, CONSUME_RELEASED_KEYS) ||
    value.schema !== SCHEMAS.consumeReleased ||
    value.version !== VERSION ||
    !SHA256.test(value.attemptSha256 ?? '') ||
    value.claimSha256 !== null && !SHA256.test(value.claimSha256 ?? '') ||
    !SAFE_ID.test(value.reason ?? '')
  ) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'project-switch consume release is invalid');
  }
  validateConsumeRecordAttemptFields(value, operationKey);
  return value;
}

function consumeSessionFilePath(conversationId, sessionFilename, adoptedRuntimeSessionId) {
  const exactPath = locateSessionFileByRuntimeSessionId(conversationId, adoptedRuntimeSessionId);
  if (!exactPath) return null;
  if (basename(exactPath) !== sessionFilename) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'consume session header path is ambiguous');
  }
  return exactPath;
}

function inspectConsumeSessionHeader(conversationId, attempt) {
  const sessionPath = consumeSessionFilePath(
    conversationId,
    attempt.sessionFilename,
    attempt.adoptedRuntimeSessionId,
  );
  if (!sessionPath) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'consume session header is unavailable');
  }
  const read = strictReadFile(sessionPath, MAX_HEADER_BYTES);
  const plannedHeaderBytes = plannedConsumeSessionHeaderBytes(attempt);
  if (
    read.bytes.length !== plannedHeaderBytes.length ||
    !read.bytes.equals(plannedHeaderBytes) ||
    sha256(read.bytes) !== attempt.plannedHeaderSha256 ||
    Number(read.stat.nlink) !== 1
  ) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'consume session header bytes are invalid');
  }
  return { sessionPath, ...read };
}

function inspectConsumeSessionPayloadState(conversationId, attempt) {
  const sessionPath = consumeSessionFilePath(
    conversationId,
    attempt.sessionFilename,
    attempt.adoptedRuntimeSessionId,
  );
  if (!sessionPath) {
    return { kind: 'missing', sessionPath: null };
  }
  const read = strictReadFile(sessionPath, MAX_FILE_BYTES);
  const plannedHeaderBytes = plannedConsumeSessionHeaderBytes(attempt);
  if (
    read.bytes.length < plannedHeaderBytes.length ||
    !read.bytes.subarray(0, plannedHeaderBytes.length).equals(plannedHeaderBytes)
  ) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'consume session payload does not match the planned header');
  }
  if (read.bytes.length === plannedHeaderBytes.length) {
    if (Number(read.stat.nlink) !== 1) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'consume session header has an unexpected link count');
    }
    return { kind: 'headerOnly', sessionPath, read };
  }
  return { kind: 'nonHeader', sessionPath, read };
}

function classifyConsumeOwnerState(owner) {
  const current = currentConsumeOwner();
  if (sameConsumeOwner(owner, current)) return 'exact-live';
  if (processAlive(owner.pid)) return 'foreign-live';
  return 'dead';
}

async function settleConsumeOwnerState(owner, attempts = 100, waitMs = 10) {
  let state = classifyConsumeOwnerState(owner);
  if (state === 'dead') {
    return state;
  }
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await delay(waitMs);
    state = classifyConsumeOwnerState(owner);
    if (state === 'dead') {
      return state;
    }
  }
  return state;
}

function buildConsumeAttempt(
  prepared,
  attemptOrdinal,
  adoptedRuntimeSessionId,
  sessionFilename,
  effectiveCwd,
  headerTimestamp,
) {
  const plannedHeaderBytes = plannedConsumeSessionHeaderBytes({
    adoptedRuntimeSessionId,
    effectiveCwd,
    headerTimestamp,
  });
  return {
    schema: SCHEMAS.consumeAttempt,
    version: VERSION,
    operationKey: prepared.operationKey,
    conversationId: prepared.conversationId,
    expectedRuntimeSessionId: prepared.expectedRuntimeSessionId,
    adoptedRuntimeSessionId,
    attemptOrdinal,
    owner: currentConsumeOwner(),
    sessionFilename,
    effectiveCwd,
    effectiveCwdSha256: sha256(resolve(effectiveCwd)),
    headerTimestamp,
    plannedHeaderSha256: sha256(plannedHeaderBytes),
    preparedSha256: sha256(canonicalBytes(prepared)),
  };
}

function buildConsumeClaim(attempt, headerRecord) {
  return {
    ...attempt,
    schema: SCHEMAS.consumeClaim,
    attemptSha256: sha256(canonicalBytes(attempt)),
    headerDevice: String(headerRecord.stat.dev),
    headerInode: String(headerRecord.stat.ino),
    headerSize: Number(headerRecord.stat.size),
    headerNlink: Number(headerRecord.stat.nlink),
    headerMtimeNs: String(headerRecord.stat.mtimeNs),
    headerCtimeNs: String(headerRecord.stat.ctimeNs),
    headerSha256: sha256(headerRecord.bytes),
  };
}

function buildConsumeConsumed(claim) {
  return {
    ...claim,
    schema: SCHEMAS.consumeConsumed,
    claimSha256: sha256(canonicalBytes(claim)),
  };
}

function buildConsumeReleased(attempt, claim, reason) {
  return {
    ...attempt,
    schema: SCHEMAS.consumeReleased,
    attemptSha256: sha256(canonicalBytes(attempt)),
    claimSha256: claim ? sha256(canonicalBytes(claim)) : null,
    reason,
  };
}

async function invokeConsumePublicationSeam(stage, context) {
  const seam = globalThis.__orionProjectSwitchConsumePublicationSeam;
  if (typeof seam !== 'function') return;
  await seam(stage, context);
}

function invokeConsumePublicationSeamSync(stage, context) {
  const seam = globalThis.__orionProjectSwitchConsumePublicationSeam;
  if (typeof seam !== 'function') return;
  seam(stage, context);
}

function consumeAttemptIdentityFields(value) {
  return Object.fromEntries(
    CONSUME_ATTEMPT_KEYS
      .filter((key) => key !== 'schema' && key !== 'version')
      .map((key) => [key, value[key]]),
  );
}

function consumeClaimIdentityFields(value) {
  return Object.fromEntries(
    CONSUME_CLAIM_KEYS
      .filter((key) => key !== 'schema' && key !== 'version')
      .map((key) => [key, value[key]]),
  );
}

function consumeRoleFromSchema(schema) {
  if (schema === SCHEMAS.consumeAttempt) return 'attempt';
  if (schema === SCHEMAS.consumeClaim) return 'claim';
  if (schema === SCHEMAS.consumeConsumed) return 'consumed';
  if (schema === SCHEMAS.consumeReleased) return 'released';
  return null;
}

function assertConsumeFilenameBinding(value, operationKey, ordinal, kind) {
  if (
    value.operationKey !== operationKey ||
    value.attemptOrdinal !== ordinal ||
    consumeRoleFromSchema(value.schema) !== kind
  ) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      'project-switch consume record does not match its filename identity',
    );
  }
}

function readPreparedForConsumeFamily(root, conversationId, operationKey) {
  const path = statePaths(root, conversationId, operationKey).prepared;
  const read = parseJsonFile(path);
  const prepared = validatePrepared(read.value);
  if (
    prepared.operationKey !== operationKey ||
    prepared.conversationId !== conversationId
  ) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      'project-switch prepared receipt does not match consume family identity',
    );
  }
  return {
    prepared,
    sha256: sha256(read.bytes),
  };
}

function assertConsumeAttemptIntegrity(attempt, preparedSha256, operationKey, ordinal) {
  assertConsumeFilenameBinding(attempt, operationKey, ordinal, 'attempt');
  if (attempt.preparedSha256 !== preparedSha256) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      'project-switch consume attempt does not match the prepared receipt',
    );
  }
}

function assertConsumeClaimIntegrity(attempt, claim, operationKey, ordinal) {
  assertConsumeFilenameBinding(claim, operationKey, ordinal, 'claim');
  if (
    claim.attemptSha256 !== sha256(canonicalBytes(attempt)) ||
    JSON.stringify(consumeAttemptIdentityFields(claim)) !==
      JSON.stringify(consumeAttemptIdentityFields(attempt))
  ) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      'project-switch consume claim does not match its attempt predecessor',
    );
  }
}

function assertConsumeConsumedIntegrity(claim, consumed, operationKey, ordinal) {
  assertConsumeFilenameBinding(consumed, operationKey, ordinal, 'consumed');
  if (
    consumed.claimSha256 !== sha256(canonicalBytes(claim)) ||
    JSON.stringify(consumeClaimIdentityFields(consumed)) !==
      JSON.stringify(consumeClaimIdentityFields(claim))
  ) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      'project-switch consume completion does not match its claim predecessor',
    );
  }
}

function assertConsumeReleasedIntegrity(attempt, claim, released, operationKey, ordinal) {
  assertConsumeFilenameBinding(released, operationKey, ordinal, 'released');
  if (
    released.attemptSha256 !== sha256(canonicalBytes(attempt)) ||
    JSON.stringify(consumeAttemptIdentityFields(released)) !==
      JSON.stringify(consumeAttemptIdentityFields(attempt))
  ) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      'project-switch consume release does not match its attempt predecessor',
    );
  }
  if (claim) {
    if (released.claimSha256 !== sha256(canonicalBytes(claim))) {
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'project-switch consume release does not match its claim predecessor',
      );
    }
    return;
  }
  if (released.claimSha256 !== null) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      'project-switch consume release unexpectedly references a missing claim predecessor',
    );
  }
}

function readValidatedConsumeRecord(path, kind, operationKey, ordinal) {
  const read = parseJsonFile(path);
  if (read.stat.nlink !== 1n) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      'project-switch consume record has an unexplained hard link',
    );
  }
  let value = null;
  if (kind === 'attempt') value = validateConsumeAttemptRecord(read.value, operationKey);
  if (kind === 'claim') value = validateConsumeClaimRecord(read.value, operationKey);
  if (kind === 'consumed') value = validateConsumeConsumedRecord(read.value, operationKey);
  if (kind === 'released') value = validateConsumeReleasedRecord(read.value, operationKey);
  if (!value) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'project-switch consume record kind is invalid');
  }
  assertConsumeFilenameBinding(value, operationKey, ordinal, kind);
  return { read, value };
}

function validateConsumeFamilyTopology(root, conversationId, operationKey, family) {
  const { attempt, claim, consumed, released, ordinal } = family;
  if (!attempt) {
    if (claim || consumed || released) {
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'project-switch consume terminal record is missing its attempt predecessor',
      );
    }
    return;
  }
  const prepared = readPreparedForConsumeFamily(root, conversationId, operationKey);
  assertConsumeAttemptIntegrity(attempt, prepared.sha256, operationKey, ordinal);
  if (claim) {
    assertConsumeClaimIntegrity(attempt, claim, operationKey, ordinal);
  }
  if (consumed) {
    if (!claim) {
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'project-switch consume completion is missing its claim predecessor',
      );
    }
    if (released) {
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'project-switch consume family contains conflicting terminal records',
      );
    }
    assertConsumeConsumedIntegrity(claim, consumed, operationKey, ordinal);
  }
  if (released) {
    assertConsumeReleasedIntegrity(attempt, claim, released, operationKey, ordinal);
  }
}

function assertConsumeReleasedHistoryFamily(family) {
  if (!family?.attempt || !family?.released || family?.consumed) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      'project-switch consume history must contain exact released families before the latest ordinal',
    );
  }
}

function validateConsumeFamilyHistory(families, { latestMustBeReleased = false } = {}) {
  for (let index = 0; index < families.length; index += 1) {
    const family = families[index];
    const expectedOrdinal = index + 1;
    if (family.ordinal !== expectedOrdinal) {
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'project-switch consume history ordinals are not contiguous from 1',
      );
    }
    if (index < families.length - 1 || latestMustBeReleased) {
      assertConsumeReleasedHistoryFamily(family);
    }
  }
}

function validateCompletedConsumeFamilyHistory(families) {
  validateConsumeFamilyHistory(families);
  const latest = families.at(-1);
  if (!latest?.consumed || latest.released) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      'project-switch consume prior-operation history must end with an exact consumed family',
    );
  }
}

function completedConsumeLineageStep(families) {
  const latest = families.at(-1);
  if (!latest?.attempt) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      'project-switch consume prior-operation history is missing its terminal attempt record',
    );
  }
  return {
    operationKey: latest.attempt.operationKey,
    expectedRuntimeSessionId: latest.attempt.expectedRuntimeSessionId,
    adoptedRuntimeSessionId: latest.attempt.adoptedRuntimeSessionId,
  };
}

function validateCompletedConsumeLineage(histories, currentExpectedRuntimeSessionId) {
  if (histories.length === 0) return;
  const stepsByAdoptedRuntimeSessionId = new Map();
  for (const history of histories) {
    const step = completedConsumeLineageStep(history);
    const existing = stepsByAdoptedRuntimeSessionId.get(step.adoptedRuntimeSessionId) ?? [];
    existing.push(step);
    stepsByAdoptedRuntimeSessionId.set(step.adoptedRuntimeSessionId, existing);
  }
  const consumedOperations = new Set();
  const seenExpectedRuntimeSessionIds = new Set([currentExpectedRuntimeSessionId]);
  let expectedRuntimeSessionId = currentExpectedRuntimeSessionId;
  while (consumedOperations.size < histories.length) {
    const candidates =
      stepsByAdoptedRuntimeSessionId.get(expectedRuntimeSessionId)?.filter(
        ({ operationKey }) => !consumedOperations.has(operationKey),
      ) ?? [];
    if (candidates.length !== 1) {
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'project-switch consume prior-operation history does not form one unambiguous linear lineage into the recovering operation',
      );
    }
    const [candidate] = candidates;
    consumedOperations.add(candidate.operationKey);
    expectedRuntimeSessionId = candidate.expectedRuntimeSessionId;
    if (seenExpectedRuntimeSessionIds.has(expectedRuntimeSessionId)) {
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'project-switch consume prior-operation history contains a cycle',
      );
    }
    seenExpectedRuntimeSessionIds.add(expectedRuntimeSessionId);
  }
}

const CONSUME_FINAL_PATTERN = /^([a-f0-9]{64})\.([1-9]\d*)\.(attempt|claim|consumed|released)\.json$/;
const CONSUME_TEMP_PATTERN = /^\.([a-f0-9]{64})\.([1-9]\d*)\.(attempt|claim|consumed|released)\.json\.([1-9]\d*)\.([A-Za-z0-9-]+)\.(attempt|claim|consumed|released)\.tmp$/;

function readConsumeFamiliesFromFinalNames(root, conversationId, operationKey, dir, names) {
  const grouped = new Map();
  for (const name of names) {
    const match = CONSUME_FINAL_PATTERN.exec(name);
    if (!match) {
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'project-switch consume root contains an unknown entry',
      );
    }
    if (match[1] !== operationKey) continue;
    const ordinal = Number(match[2]);
    const kind = match[3];
    const record =
      grouped.get(ordinal) ?? {
        ordinal,
        attempt: null,
        claim: null,
        consumed: null,
        released: null,
      };
    if (record[kind]) {
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'duplicate project-switch consume record exists',
      );
    }
    const path = join(dir, name);
    const { value } = readValidatedConsumeRecord(path, kind, operationKey, ordinal);
    record[kind] = value;
    grouped.set(ordinal, record);
  }
  const families = [...grouped.values()].sort((left, right) => left.ordinal - right.ordinal);
  for (const family of families) {
    validateConsumeFamilyTopology(root, conversationId, operationKey, family);
  }
  return families;
}

function parseConsumeTempName(name) {
  const match = CONSUME_TEMP_PATTERN.exec(name);
  if (!match) return null;
  const [, operationKey, ordinalText, finalKind, pidText, ownerToken, artifactKind] = match;
  if (finalKind !== artifactKind) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'consume publication temp kind is inconsistent');
  }
  return {
    name,
    operationKey,
    ordinal: Number(ordinalText),
    kind: finalKind,
    pid: Number(pidText),
    ownerToken,
    finalName: `${operationKey}.${ordinalText}.${finalKind}.json`,
  };
}

function readConsumeRecoveryPredecessors(root, conversationId, operationKey, ordinal, kind) {
  const dir = consumePaths(root, conversationId).dir;
  const prepared = readPreparedForConsumeFamily(root, conversationId, operationKey);
  if (kind === 'attempt') {
    return { prepared, attempt: null, claim: null };
  }
  const attemptPath = join(dir, `${operationKey}.${ordinal}.attempt.json`);
  if (!existsSync(attemptPath)) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'consume temp recovery is missing its attempt predecessor');
  }
  const attempt = readValidatedConsumeRecord(attemptPath, 'attempt', operationKey, ordinal).value;
  assertConsumeAttemptIntegrity(attempt, prepared.sha256, operationKey, ordinal);
  if (kind === 'claim') {
    return { prepared, attempt, claim: null };
  }
  const claimPath = join(dir, `${operationKey}.${ordinal}.claim.json`);
  if (!existsSync(claimPath)) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'consume temp recovery is missing its claim predecessor');
  }
  const claim = readValidatedConsumeRecord(claimPath, 'claim', operationKey, ordinal).value;
  assertConsumeClaimIntegrity(attempt, claim, operationKey, ordinal);
  return { prepared, attempt, claim };
}

function assertTempOnlyConsumeInventory(root, conversationId, dir, namesBefore, tempEntry) {
  const currentPrepared = readPreparedForConsumeFamily(root, conversationId, tempEntry.operationKey);
  const parsedTemps = [];
  const finalNamesByOperation = new Map();
  const groupedNames = new Map();
  for (const name of namesBefore) {
    const parsedTemp = parseConsumeTempName(name);
    if (parsedTemp) {
      parsedTemps.push(parsedTemp);
      continue;
    }
    if (!CONSUME_FINAL_PATTERN.exec(name)) {
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'consume temp-only recovery has unexpected sibling inventory',
      );
    }
    const match = CONSUME_FINAL_PATTERN.exec(name);
    const operationKey = match[1];
    const namesForOperation = finalNamesByOperation.get(operationKey) ?? [];
    namesForOperation.push(name);
    finalNamesByOperation.set(operationKey, namesForOperation);
  }
  if (
    parsedTemps.length !== 1 ||
    parsedTemps[0].name !== tempEntry.name ||
    parsedTemps[0].operationKey !== tempEntry.operationKey ||
    parsedTemps[0].ordinal !== tempEntry.ordinal ||
    parsedTemps[0].kind !== tempEntry.kind
  ) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'consume publication temp inventory is ambiguous');
  }
  const currentFinalNames = finalNamesByOperation.get(tempEntry.operationKey) ?? [];
  for (const name of currentFinalNames) {
    const match = CONSUME_FINAL_PATTERN.exec(name);
    if (!match) {
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'consume temp-only recovery has unexpected sibling inventory',
      );
    }
    const [, operationKey, ordinalText, kind] = match;
    if (operationKey !== tempEntry.operationKey) {
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'consume temp-only recovery has unexpected sibling inventory',
      );
    }
    const ordinal = Number(ordinalText);
    if (ordinal > tempEntry.ordinal) {
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'consume temp-only recovery has unexpected future ordinals',
      );
    }
    const record =
      groupedNames.get(ordinal) ?? {
        ordinal,
        attempt: null,
        claim: null,
        consumed: null,
        released: null,
      };
    if (record[kind]) {
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'duplicate project-switch consume record exists',
      );
    }
    record[kind] = name;
    groupedNames.set(ordinal, record);
  }
  const families = readConsumeFamiliesFromFinalNames(
    root,
    conversationId,
    tempEntry.operationKey,
    dir,
    currentFinalNames,
  );
  const priorFamilies = families.filter((family) => family.ordinal < tempEntry.ordinal);
  validateConsumeFamilyHistory(priorFamilies, { latestMustBeReleased: true });

  const foreignHistories = [];
  for (const [operationKey, names] of finalNamesByOperation.entries()) {
    if (operationKey === tempEntry.operationKey) continue;
    const foreignFamilies = readConsumeFamiliesFromFinalNames(
      root,
      conversationId,
      operationKey,
      dir,
      names,
    );
    validateCompletedConsumeFamilyHistory(foreignFamilies);
    foreignHistories.push(foreignFamilies);
  }
  validateCompletedConsumeLineage(
    foreignHistories,
    currentPrepared.prepared.expectedRuntimeSessionId,
  );

  const currentFamily = groupedNames.get(tempEntry.ordinal) ?? {
    ordinal: tempEntry.ordinal,
    attempt: null,
    claim: null,
    consumed: null,
    released: null,
  };
  const required = tempEntry.kind === 'attempt'
    ? []
    : tempEntry.kind === 'claim'
      ? [`${tempEntry.operationKey}.${tempEntry.ordinal}.attempt.json`]
      : [
          `${tempEntry.operationKey}.${tempEntry.ordinal}.attempt.json`,
          `${tempEntry.operationKey}.${tempEntry.ordinal}.claim.json`,
        ];
  const forbidden = tempEntry.kind === 'attempt'
    ? [
        `${tempEntry.operationKey}.${tempEntry.ordinal}.attempt.json`,
        `${tempEntry.operationKey}.${tempEntry.ordinal}.claim.json`,
        `${tempEntry.operationKey}.${tempEntry.ordinal}.consumed.json`,
        `${tempEntry.operationKey}.${tempEntry.ordinal}.released.json`,
      ]
    : tempEntry.kind === 'claim'
      ? [
          `${tempEntry.operationKey}.${tempEntry.ordinal}.claim.json`,
          `${tempEntry.operationKey}.${tempEntry.ordinal}.consumed.json`,
          `${tempEntry.operationKey}.${tempEntry.ordinal}.released.json`,
        ]
      : [
          `${tempEntry.operationKey}.${tempEntry.ordinal}.consumed.json`,
          `${tempEntry.operationKey}.${tempEntry.ordinal}.released.json`,
        ];
  const finalsPresent = [
    currentFamily.attempt,
    currentFamily.claim,
    currentFamily.consumed,
    currentFamily.released,
  ].filter(Boolean);
  if (!required.every((name) => finalsPresent.includes(name))) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'consume temp-only recovery is missing its required predecessor finals');
  }
  if (forbidden.some((name) => finalsPresent.includes(name))) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'consume temp-only recovery has unexpected terminal siblings');
  }
  const allowedNames = new Set([
    ...[...groupedNames.values()]
      .filter((family) => family.ordinal < tempEntry.ordinal)
      .flatMap((family) =>
      [family.attempt, family.claim, family.consumed, family.released].filter(Boolean),
    ),
    ...[...finalNamesByOperation.entries()]
      .filter(([operationKey]) => operationKey !== tempEntry.operationKey)
      .flatMap(([, names]) => names),
    ...required,
    tempEntry.name,
  ]);
  if (namesBefore.some((name) => !allowedNames.has(name))) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'consume temp-only recovery has unexpected sibling inventory');
  }
}

function recoverTempOnlyConsumePublication(root, conversationId, dir, tempEntry, pinnedDir, namesBefore) {
  const { operationKey, ordinal, kind, pid, ownerToken, finalName } = tempEntry;
  if (kind === 'released') {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'released consume publication temp without a final is unsupported');
  }
  if (pid !== process.pid && processAlive(pid)) {
    throw fail('PI_PROJECT_SWITCH_BUSY', 'project-switch consume publication is still active');
  }
  const matchingTemps = namesBefore.filter((name) => {
    const parsed = parseConsumeTempName(name);
    return parsed && parsed.finalName === finalName;
  });
  if (matchingTemps.length !== 1) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'consume publication temp inventory is ambiguous');
  }
  assertTempOnlyConsumeInventory(root, conversationId, dir, namesBefore, tempEntry);
  const finalPath = join(dir, finalName);
  if (lstatOrNull(finalPath)) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'consume publication temp unexpectedly collided with a final');
  }
  const tempPath = join(dir, tempEntry.name);
  const tempRead = strictReadFile(tempPath, MAX_MANIFEST_BYTES);
  if (tempRead.stat.nlink !== 1n) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'consume publication temp has an unexpected hard link');
  }
  const predecessorState = readConsumeRecoveryPredecessors(
    root,
    conversationId,
    operationKey,
    ordinal,
    kind,
  );
  if (ownerToken !== tempEntry.ownerToken) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'consume publication temp owner token is invalid');
  }
  const recovered = readValidatedConsumeRecord(tempPath, kind, operationKey, ordinal).value;
  if (kind === 'attempt') {
    assertConsumeAttemptIntegrity(recovered, predecessorState.prepared.sha256, operationKey, ordinal);
  } else if (kind === 'claim') {
    assertConsumeClaimIntegrity(predecessorState.attempt, recovered, operationKey, ordinal);
  } else {
    assertConsumeConsumedIntegrity(predecessorState.claim, recovered, operationKey, ordinal);
  }
  invokeConsumePublicationSeamSync('recoverTempOnlyConsumeBeforeFinalLink', {
    artifact: kind,
    conversationId,
    operationKey,
    ordinal,
    dir,
    finalPath,
    tempPath,
  });
  assertPinnedDirectoryEntriesStable(
    pinnedDir.fd,
    dir,
    pinnedDir.stat,
    namesBefore,
    'consume publication directory',
  );
  try {
    linkSync(tempPath, finalPath);
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
  }
  fsyncPinnedDirectory(pinnedDir.fd, dir, pinnedDir.stat, 'recoverConsumeTempOnlyLinked');
  const currentTemp = strictReadFile(tempPath, MAX_MANIFEST_BYTES);
  const finalRead = strictReadFile(finalPath, MAX_MANIFEST_BYTES);
  if (
    !sameInode(currentTemp.stat, tempRead.stat) ||
    !currentTemp.bytes.equals(tempRead.bytes) ||
    !sameInode(finalRead.stat, tempRead.stat) ||
    !finalRead.bytes.equals(tempRead.bytes) ||
    currentTemp.stat.nlink !== 2n ||
    finalRead.stat.nlink !== 2n
  ) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'consume temp-only recovery topology is invalid');
  }
  unlinkSync(tempPath);
  fsyncPinnedDirectory(pinnedDir.fd, dir, pinnedDir.stat, 'recoverConsumeTempOnlyTempRemoved');
  readExpectedManifest(finalPath, tempRead.bytes, (value) => {
    if (kind === 'attempt') validateConsumeAttemptRecord(value, operationKey);
    if (kind === 'claim') validateConsumeClaimRecord(value, operationKey);
    if (kind === 'consumed') validateConsumeConsumedRecord(value, operationKey);
  });
}

function cleanupCommittedConsumeTemps(root, conversationId, dir) {
  const names = readdirSync(dir).sort();
  const tempEntries = names
    .map((name) => parseConsumeTempName(name))
    .filter((entry) => entry !== null);
  if (tempEntries.length > MAX_TEMP_CANDIDATES) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'too many consume publication temps');
  }
  const pinnedDir = openPinnedDirectory(dir, 'consume publication directory');
  try {
    for (const entry of tempEntries) {
      const finalPath = join(dir, entry.finalName);
      if (!lstatOrNull(finalPath)) {
        recoverTempOnlyConsumePublication(root, conversationId, dir, entry, pinnedDir, names);
        continue;
      }
      if (entry.pid !== process.pid && processAlive(entry.pid)) {
        throw fail('PI_PROJECT_SWITCH_BUSY', 'project-switch consume publication is still active');
      }
      const tempPath = join(dir, entry.name);
      const temp = strictReadFile(tempPath, MAX_MANIFEST_BYTES);
      const final = strictReadFile(finalPath, MAX_MANIFEST_BYTES);
      if (!temp.bytes.equals(final.bytes)) {
        throw fail('PI_PROJECT_SWITCH_STATE_COLLISION', 'consume temp differs from its final');
      }
      if (!sameInode(temp.stat, final.stat) || temp.stat.nlink !== 2n || final.stat.nlink !== 2n) {
        throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'consume temp linkage is invalid');
      }
      unlinkSync(tempPath);
      fsyncPinnedDirectory(pinnedDir.fd, dir, pinnedDir.stat, 'committedConsumeTempCleanup');
    }
  } finally {
    closeSync(pinnedDir.fd);
  }
}

function cleanupExitedProcessLockTemp(dir, observation) {
  const { path, read } = observation;
  const parsed = parseProcessLockTempName(basename(path));
  if (!parsed || path !== join(dir, basename(path)) || parsed.pid === process.pid) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'exited process-lock temp cleanup is invalid');
  }
  if (processAlive(parsed.pid)) return false;

  let current;
  try {
    current = readValidatedProcessLock(path, parsed);
  } catch (error) {
    if (!lstatOrNull(path)) return true;
    throw error;
  }
  if (
    current.stat.nlink !== 1n ||
    !sameFileState(current.stat, read.stat) ||
    !current.bytes.equals(read.bytes)
  ) {
    return false;
  }

  const pinnedDir = openPinnedDirectory(dir, 'process-lock directory');
  let pinned;
  try {
    try {
      pinned = openPinnedValidatedProcessLock(path, current);
    } catch (error) {
      const currentPath = lstatOrNull(path);
      if (!currentPath || !sameFileState(currentPath, current.stat)) return false;
      throw error;
    }
    assertPinnedDirectoryLive(pinnedDir.fd, dir, pinnedDir.stat, 'process-lock directory');
    attestPinnedProcessLock(pinned, current);
    const currentPath = lstatOrNull(path);
    if (
      !currentPath ||
      !sameFileState(currentPath, current.stat) ||
      processAlive(parsed.pid)
    ) {
      return false;
    }
    if (!unlinkProcessLockPath(path, 'exited process-lock temp changed during cleanup')) {
      return true;
    }
    fsyncPinnedDirectory(pinnedDir.fd, dir, pinnedDir.stat, 'exitedProcessLockTempRemoved');
    return true;
  } finally {
    if (pinned) closeSync(pinned.fd);
    closeSync(pinnedDir.fd);
  }
}

function readConsumeFamilies(root, conversationId, operationKey) {
  const paths = consumePaths(root, conversationId);
  const dirStat = lstatOrNull(paths.dir);
  if (!dirStat) {
    return [];
  }
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'project-switch consume root is unsafe');
  }
  cleanupCommittedConsumeTemps(root, conversationId, paths.dir);
  const names = readdirSync(paths.dir).sort();
  if (names.length > MAX_CONSUME_RECORDS) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'too many project-switch consume records');
  }
  const families = readConsumeFamiliesFromFinalNames(
    root,
    conversationId,
    operationKey,
    paths.dir,
    names,
  );
  validateConsumeFamilyHistory(families);
  return families;
}

function finalizeReleasedCleanup(root, conversationId, family) {
  const payloadState = inspectConsumeSessionPayloadState(conversationId, family.attempt);
  if (payloadState.kind === 'nonHeader') {
    const claim = family.claim ?? promoteAttemptToClaim(root, conversationId, family);
    const consumedPath = consumePaths(
      root,
      conversationId,
      family.attempt.operationKey,
      family.attempt.attemptOrdinal,
    ).consumed;
    publishImmutableSync({
      dir: consumePaths(root, conversationId).dir,
      finalPath: consumedPath,
      value: buildConsumeConsumed(claim),
      artifact: 'consumed',
    });
  } else if (payloadState.kind === 'headerOnly') {
    unlinkSync(payloadState.sessionPath);
    fsyncDirectory(getSessionDir(conversationId), 'consumeReleasedSessionRemoved');
  }
  const releasedPath = consumePaths(
    root,
    conversationId,
    family.attempt.operationKey,
    family.attempt.attemptOrdinal,
  ).released;
  readExpectedManifest(releasedPath, canonicalBytes(family.released), validateConsumeReleasedRecord);
}

function promoteAttemptToClaim(root, conversationId, family) {
  const paths = consumePaths(
    root,
    conversationId,
    family.attempt.operationKey,
    family.attempt.attemptOrdinal,
  );
  const headerRecord = inspectConsumeSessionHeader(conversationId, family.attempt);
  const claim = buildConsumeClaim(family.attempt, headerRecord);
  publishImmutableSync({ dir: consumePaths(root, conversationId).dir, finalPath: paths.claim, value: claim, artifact: 'claim' });
  return claim;
}

function cleanupProcessLockTemps(dir, finalPath, preservePath = null) {
  const pattern = /^\.publication\.lock\.json\.([1-9]\d*)\.([A-Za-z0-9-]+)\.tmp$/;
  const names = readdirSync(dir).filter((name) => pattern.test(name)).sort();
  if (names.length > MAX_TEMP_CANDIDATES) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'too many process-lock temps');
  }
  for (const name of names) {
    const tempPath = join(dir, name);
    if (preservePath && tempPath === preservePath) continue;
    const [, pidText, token] = pattern.exec(name);
    const pid = Number(pidText);
    if (pid !== process.pid && processAlive(pid)) continue;
    let temp;
    try {
      temp = readValidatedProcessLock(tempPath, { pid, ownerToken: token });
    } catch (error) {
      if (!lstatOrNull(tempPath)) continue;
      throw error;
    }
    const final = lstatOrNull(finalPath);
    if (final && sameInode(final, temp.stat)) {
      waitForProcessLockTestSeam('cleanupProcessLockTempsAfterLinkedTopologyObserved');
      let finalRead = null;
      try {
        finalRead = readValidatedProcessLock(finalPath, { pid, ownerToken: token });
      } catch (_error) {
        const observation = observeLinkedProcessLockCleanupTransition(
          dir,
          finalPath,
          tempPath,
          temp,
        );
        if (observation.status === 'winnerAdvanced') {
          continue;
        }
        finalRead = observation.finalRead;
      }
      if (finalRead) {
        if (
          finalRead.stat.nlink !== 2n ||
          temp.stat.nlink !== 2n ||
          !sameInode(finalRead.stat, temp.stat) ||
          !finalRead.bytes.equals(temp.bytes)
        ) {
          throw fail('PI_PROJECT_SWITCH_STATE_COLLISION', 'process-lock link bytes differ');
        }
        continue;
      }
    } else if (temp.stat.nlink !== 1n) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'process-lock temp has an unexplained hard link');
    }
    const pinnedDir = openPinnedDirectory(dir, 'process-lock directory');
    try {
      waitForProcessLockTestSeam('cleanupProcessLockTempsBeforeTempUnlink');
      assertPinnedDirectoryLive(pinnedDir.fd, dir, pinnedDir.stat, 'process-lock directory');
      const currentRead = readValidatedProcessLock(tempPath, { pid, ownerToken: token });
      if (
        !sameFileState(currentRead.stat, temp.stat) ||
        !currentRead.bytes.equals(temp.bytes)
      ) {
        throw fail('PI_PROJECT_SWITCH_RACE', 'process-lock temp changed before cleanup');
      }
      if (!unlinkProcessLockPath(tempPath, 'process-lock temp changed during cleanup')) continue;
      fsyncPinnedDirectory(pinnedDir.fd, dir, pinnedDir.stat, 'processLockTempCleanupTemp');
    } finally {
      closeSync(pinnedDir.fd);
    }
  }
}

function assertProcessLockDirectoryInventory(dir) {
  const tempPattern = /^\.publication\.lock\.json\.[1-9]\d*\.[A-Za-z0-9-]+\.tmp$/;
  const tombstonePattern = /^\.publication\.lock\.json\.[1-9]\d*\.[A-Za-z0-9-]+\.stale$/;
  const names = readdirSync(dir).sort();
  const tempCount = names.filter((name) => tempPattern.test(name)).length;
  const tombstoneCount = names.filter((name) => tombstonePattern.test(name)).length;
  const finalCount = names.filter((name) => name === 'publication.lock.json').length;
  if (finalCount > 1 || tempCount > MAX_TEMP_CANDIDATES || tombstoneCount > MAX_STALE_TOMBSTONE_CANDIDATES) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'process-lock directory inventory is out of bounds');
  }
  if (names.some((name) => name !== 'publication.lock.json' && !tempPattern.test(name) && !tombstonePattern.test(name))) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'process-lock directory contains an unknown entry');
  }
}

function assertProcessLockFinalTopology(dir, finalPath, existing) {
  if (existing.stat.nlink === 1n) return true;
  if (existing.stat.nlink !== 2n) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'process-lock link topology is invalid');
  }
  const tempPath = join(
    dir,
    `.publication.lock.json.${existing.value.pid}.${existing.value.ownerToken}.tmp`,
  );
  let temp;
  try {
    temp = readValidatedProcessLock(tempPath, {
      pid: existing.value.pid,
      ownerToken: existing.value.ownerToken,
    });
  } catch (error) {
    const tempAfterMissing = lstatOrNull(tempPath);
    const finalAfterMissing = lstatOrNull(finalPath);
    if (tempAfterMissing) throw error;
    if (!finalAfterMissing) return false;
    if (
      !sameInode(finalAfterMissing, existing.stat) ||
      !finalAfterMissing.isFile() ||
      finalAfterMissing.isSymbolicLink() ||
      finalAfterMissing.nlink !== 1n
    ) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'process-lock topology changed during recovery');
    }
    return false;
  }
  if (
    temp.stat.nlink !== 2n ||
    !sameInode(temp.stat, existing.stat) ||
    !temp.bytes.equals(existing.bytes)
  ) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'process-lock temp linkage is invalid');
  }
  return true;
}

function inspectClaimedProcessLockFamily(dir, finalPath, claimPath) {
  const match = /^\.publication\.lock\.json\.([1-9]\d*)\.([A-Za-z0-9-]+)\.stale$/.exec(
    basename(claimPath),
  );
  if (!match) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'claimed stale process lock is invalid');
  }
  const pid = Number(match[1]);
  const ownerToken = match[2];
  let claim;
  try {
    waitForProcessLockTestSeam('inspectClaimedProcessLockFamilyBeforeClaimRead');
    claim = readValidatedProcessLock(
      claimPath,
      { pid, ownerToken },
      'inspectClaimedProcessLockFamilyClaimReadBeforeOpen',
    );
  } catch (error) {
    const currentClaim = lstatOrNull(claimPath);
    if (!currentClaim) return null;
    if (
      error?.code === 'PI_PROJECT_SWITCH_RACE' &&
      currentClaim.isFile() &&
      !currentClaim.isSymbolicLink() &&
      currentClaim.nlink === 1n
    ) {
      return null;
    }
    throw error;
  }
  const final = lstatOrNull(finalPath);
  if (final && sameInode(final, claim.stat)) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'claimed stale process-lock topology is invalid');
  }
  const tempPath = join(dir, `.publication.lock.json.${pid}.${ownerToken}.tmp`);
  if (claim.stat.nlink === 1n) {
    const strayTemp = lstatOrNull(tempPath);
    if (!strayTemp) return { claim, tempPath, temp: null };
    let temp;
    try {
      temp = readValidatedProcessLock(tempPath, { pid, ownerToken });
    } catch (error) {
      if (!lstatOrNull(tempPath)) return { claim, tempPath, temp: null };
      throw error;
    }
    if (sameInode(temp.stat, claim.stat) || temp.stat.nlink !== 1n) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'claimed stale process-lock topology is invalid');
    }
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'claimed stale process-lock inode drifted');
  }
  if (claim.stat.nlink !== 2n) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'claimed stale process-lock topology is invalid');
  }
  let temp;
  try {
    waitForProcessLockTestSeam('inspectClaimedProcessLockFamilyBeforeTempRead');
    temp = readValidatedProcessLock(tempPath, { pid, ownerToken });
  } catch (error) {
    if (!lstatOrNull(tempPath)) {
      const currentClaim = lstatOrNull(claimPath);
      if (!currentClaim) return null;
      if (
        sameInode(currentClaim, claim.stat) &&
        currentClaim.isFile() &&
        !currentClaim.isSymbolicLink() &&
        currentClaim.nlink === 1n
      ) {
        return null;
      }
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'claimed stale process-lock topology is invalid');
    }
    throw error;
  }
  if (
    temp.stat.nlink !== 2n ||
    !sameInode(temp.stat, claim.stat) ||
    !temp.bytes.equals(claim.bytes)
  ) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'claimed stale process-lock topology is invalid');
  }
  return { claim, tempPath, temp };
}

function cleanupClaimedProcessLockFamily(dir, finalPath, claimPath) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const family = inspectClaimedProcessLockFamily(dir, finalPath, claimPath);
    if (!family) return;
    const pinnedDir = openPinnedDirectory(dir, 'process-lock directory');
    try {
      if (family.temp) {
        waitForProcessLockTestSeam('cleanupClaimedProcessLockBeforeTempUnlink');
        assertPinnedDirectoryLive(pinnedDir.fd, dir, pinnedDir.stat, 'process-lock directory');
        const currentTemp = readValidatedProcessLock(family.tempPath, {
          pid: family.temp.value.pid,
          ownerToken: family.temp.value.ownerToken,
        });
        if (
          !sameFileState(currentTemp.stat, family.temp.stat) ||
          !currentTemp.bytes.equals(family.temp.bytes)
        ) {
          throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process-lock temp changed during cleanup');
        }
        const removedTemp = unlinkProcessLockPath(
          family.tempPath,
          'claimed stale process-lock temp changed during cleanup',
        );
        if (removedTemp) {
          fsyncPinnedDirectory(pinnedDir.fd, dir, pinnedDir.stat, 'staleProcessLockTempRemoved');
        }
        continue;
      }
      waitForProcessLockTestSeam('cleanupClaimedProcessLockBeforeClaimUnlink');
      assertPinnedDirectoryLive(pinnedDir.fd, dir, pinnedDir.stat, 'process-lock directory');
      const currentClaim = readValidatedProcessLock(claimPath, {
        pid: family.claim.value.pid,
        ownerToken: family.claim.value.ownerToken,
      });
      if (
        !sameFileState(currentClaim.stat, family.claim.stat) ||
        !currentClaim.bytes.equals(family.claim.bytes)
      ) {
        throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process lock changed during cleanup');
      }
      const removedClaim = unlinkProcessLockPath(
        claimPath,
        'claimed stale process lock changed during cleanup',
      );
      if (!removedClaim) return;
      fsyncPinnedDirectory(pinnedDir.fd, dir, pinnedDir.stat, 'staleProcessLockClaimRemoved');
      return;
    } finally {
      closeSync(pinnedDir.fd);
    }
  }
  throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process lock changed during cleanup');
}

function cleanupClaimedProcessLockTombstones(dir, finalPath) {
  const pattern = /^\.publication\.lock\.json\.([1-9]\d*)\.([A-Za-z0-9-]+)\.stale$/;
  const names = readdirSync(dir).filter((name) => pattern.test(name)).sort();
  if (names.length > MAX_STALE_TOMBSTONE_CANDIDATES) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'too many claimed stale process locks');
  }
  for (const name of names) {
    cleanupClaimedProcessLockFamily(dir, finalPath, join(dir, name));
  }
}

function validateMovedContenderProcessLockTemp(dir, finalPath, tempName, family) {
  const parsed = parseProcessLockTempName(tempName);
  if (!parsed) {
    throw processLockTopologyError('claimed stale process-lock topology is invalid');
  }
  const tempPath = join(dir, tempName);
  let tempRead;
  try {
    tempRead = readValidatedProcessLock(tempPath, {
      pid: parsed.pid,
      ownerToken: parsed.ownerToken,
    });
  } catch (error) {
    if (!lstatOrNull(tempPath) || error?.code === 'PI_PROJECT_SWITCH_RACE') {
      throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process lock changed during recovery');
    }
    throw error;
  }
  if (
    sameInode(tempRead.stat, family.claim.stat) ||
    (family.temp && sameInode(tempRead.stat, family.temp.stat))
  ) {
    throw processLockTopologyError('claimed stale process-lock topology is invalid');
  }
  if (tempRead.stat.nlink === 1n) {
    return { name: tempName, path: tempPath, read: tempRead, linkedFinal: false };
  }
  if (tempRead.stat.nlink !== 2n) {
    throw processLockTopologyError('claimed stale process-lock topology is invalid');
  }
  let finalRead;
  waitForProcessLockTestSeam('validateMovedContenderProcessLockBeforeFinalRead');
  try {
    finalRead = readValidatedProcessLock(finalPath, {
      pid: parsed.pid,
      ownerToken: parsed.ownerToken,
    });
  } catch (error) {
    if (!lstatOrNull(finalPath) || error?.code === 'PI_PROJECT_SWITCH_RACE') {
      let currentTemp;
      try {
        currentTemp = readValidatedProcessLock(tempPath, {
          pid: parsed.pid,
          ownerToken: parsed.ownerToken,
        });
      } catch (tempError) {
        if (!lstatOrNull(tempPath) || tempError?.code === 'PI_PROJECT_SWITCH_RACE') {
          throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process lock changed during recovery');
        }
        throw tempError;
      }
      const currentFinal = lstatOrNull(finalPath);
      if (
        !sameInode(currentTemp.stat, tempRead.stat) ||
        !currentTemp.bytes.equals(tempRead.bytes)
      ) {
        throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process lock changed during recovery');
      }
      if (currentTemp.stat.nlink === 1n) {
        if (currentFinal) {
          throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process lock changed during recovery');
        }
        throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process lock changed during recovery');
      }
      if (currentTemp.stat.nlink === 2n && !currentFinal) {
        throw processLockTopologyError('claimed stale process-lock topology is invalid');
      }
      throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process lock changed during recovery');
    }
    throw error;
  }
  if (
    sameInode(finalRead.stat, family.claim.stat) ||
    (family.temp && sameInode(finalRead.stat, family.temp.stat))
  ) {
    throw processLockTopologyError('claimed stale process-lock topology is invalid');
  }
  if (
    finalRead.stat.nlink !== 2n ||
    !sameInode(finalRead.stat, tempRead.stat) ||
    !finalRead.bytes.equals(tempRead.bytes)
  ) {
    throw processLockTopologyError('claimed stale process-lock topology is invalid');
  }
  return {
    name: tempName,
    path: tempPath,
    read: tempRead,
    linkedFinal: true,
    final: finalRead,
  };
}

function validateMovedProcessLockInventory(dir, finalPath, claimPath, family) {
  const claimName = basename(claimPath);
  const familyTempName = processLockTempName(family.claim.value.pid, family.claim.value.ownerToken);
  const currentNames = readdirSync(dir).sort();
  const contenderTempNames = [];
  for (const name of currentNames) {
    if (name === claimName || name === basename(finalPath)) continue;
    if (name === familyTempName) {
      if (!family.temp) {
        throw processLockTopologyError('claimed stale process-lock topology is invalid');
      }
      continue;
    }
    if (parseProcessLockTempName(name)) {
      contenderTempNames.push(name);
      continue;
    }
    if (parseProcessLockTombstoneName(name)) {
      throw processLockTopologyError('claimed stale process-lock topology is invalid');
    }
    throw processLockTopologyError('claimed stale process-lock topology is invalid');
  }
  if (contenderTempNames.length > MAX_TEMP_CANDIDATES) {
    throw processLockTopologyError('claimed stale process-lock topology is invalid');
  }
  if (!currentNames.includes(claimName)) {
    throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process lock changed during recovery');
  }
  if (family.temp) {
    if (!currentNames.includes(familyTempName)) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process lock changed during recovery');
    }
  } else if (currentNames.includes(familyTempName)) {
    throw processLockTopologyError('claimed stale process-lock topology is invalid');
  }

  const contenderTemps = new Map();
  for (const name of contenderTempNames) {
    contenderTemps.set(name, validateMovedContenderProcessLockTemp(dir, finalPath, name, family));
  }

  const finalNow = lstatOrNull(finalPath);
  if (!finalNow) return;

  let finalRead;
  try {
    finalRead = readValidatedProcessLock(finalPath);
  } catch (error) {
    if (!lstatOrNull(finalPath) || error?.code === 'PI_PROJECT_SWITCH_RACE') {
      throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process lock changed during recovery');
    }
    throw error;
  }
  if (
    sameInode(finalRead.stat, family.claim.stat) ||
    (family.temp && sameInode(finalRead.stat, family.temp.stat))
  ) {
    throw processLockTopologyError('claimed stale process-lock topology is invalid');
  }
  const finalTempName = processLockTempName(finalRead.value.pid, finalRead.value.ownerToken);
  if (finalTempName === familyTempName) {
    throw processLockTopologyError('claimed stale process-lock topology is invalid');
  }
  const strayFinalTemp = lstatOrNull(join(dir, finalTempName));
  if (finalRead.stat.nlink === 1n) {
    if (strayFinalTemp) {
      throw processLockTopologyError('claimed stale process-lock topology is invalid');
    }
    throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process lock changed during recovery');
  }
  if (finalRead.stat.nlink !== 2n) {
    throw processLockTopologyError('claimed stale process-lock topology is invalid');
  }
  let linkedTemp = contenderTemps.get(finalTempName);
  if (!linkedTemp) {
    linkedTemp = validateMovedContenderProcessLockTemp(dir, finalPath, finalTempName, family);
    contenderTemps.set(finalTempName, linkedTemp);
  }
  if (
    !linkedTemp.linkedFinal ||
    !sameInode(linkedTemp.read.stat, finalRead.stat) ||
    !linkedTemp.read.bytes.equals(finalRead.bytes)
  ) {
    throw processLockTopologyError('claimed stale process-lock topology is invalid');
  }
  throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process lock changed during recovery');
}

function validateMovedStaleProcessLockClaim(dir, finalPath, claimPath, existing, _namesBefore) {
  const family = inspectClaimedProcessLockFamily(dir, finalPath, claimPath);
  if (!family) {
    throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process lock changed during recovery');
  }
  if (
    !sameInode(family.claim.stat, existing.stat) ||
    !family.claim.bytes.equals(existing.bytes)
  ) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'claimed stale process lock is invalid');
  }
  waitForProcessLockTestSeam('validateMovedStaleProcessLockBeforeCurrentClaimRead');
  let currentClaim;
  try {
    currentClaim = readValidatedProcessLock(claimPath, {
      pid: family.claim.value.pid,
      ownerToken: family.claim.value.ownerToken,
    });
  } catch (error) {
    if (!lstatOrNull(claimPath)) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process lock changed during recovery');
    }
    throw error;
  }
  if (
    !sameFileState(currentClaim.stat, family.claim.stat) ||
    !currentClaim.bytes.equals(family.claim.bytes)
  ) {
    throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process lock changed during recovery');
  }
  if (family.temp) {
    const currentTemp = readValidatedProcessLock(family.tempPath, {
      pid: family.temp.value.pid,
      ownerToken: family.temp.value.ownerToken,
    });
    if (
      !sameFileState(currentTemp.stat, family.temp.stat) ||
      !currentTemp.bytes.equals(family.temp.bytes)
    ) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process lock changed during recovery');
    }
  }
  waitForProcessLockTestSeam('validateMovedStaleProcessLockBeforeInventoryCompare');
  validateMovedProcessLockInventory(dir, finalPath, claimPath, family);

  let currentClaimAfterInventory;
  waitForProcessLockTestSeam('validateMovedStaleProcessLockBeforePostInventoryClaimRead');
  try {
    currentClaimAfterInventory = readValidatedProcessLock(claimPath, {
      pid: family.claim.value.pid,
      ownerToken: family.claim.value.ownerToken,
    });
  } catch (error) {
    if (!lstatOrNull(claimPath) || error?.code === 'PI_PROJECT_SWITCH_RACE') {
      throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process lock changed during recovery');
    }
    throw error;
  }
  if (
    !sameFileState(currentClaimAfterInventory.stat, family.claim.stat) ||
    !currentClaimAfterInventory.bytes.equals(family.claim.bytes)
  ) {
    throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process lock changed during recovery');
  }

  if (family.temp) {
    let currentTempAfterInventory;
    try {
      currentTempAfterInventory = readValidatedProcessLock(family.tempPath, {
        pid: family.temp.value.pid,
        ownerToken: family.temp.value.ownerToken,
      });
    } catch (error) {
      if (!lstatOrNull(family.tempPath) || error?.code === 'PI_PROJECT_SWITCH_RACE') {
        throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process lock changed during recovery');
      }
      throw error;
    }
    if (
      !sameFileState(currentTempAfterInventory.stat, family.temp.stat) ||
      !currentTempAfterInventory.bytes.equals(family.temp.bytes)
    ) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process lock changed during recovery');
    }
  }
}

function observedStaleProcessLockReplacement(
  dir,
  finalPath,
  claimPath,
  existing,
  namesBefore,
  pinnedExisting = null,
) {
  const existingTempPath = join(
    dir,
    `.publication.lock.json.${existing.value.pid}.${existing.value.ownerToken}.tmp`,
  );
  const acceptReplacement = () => {
    if (pinnedExisting) attestPinnedProcessLock(pinnedExisting, existing);
    return true;
  };
  const retainExisting = () => {
    if (pinnedExisting) attestPinnedProcessLock(pinnedExisting, existing);
    return false;
  };
  for (let attempt = 0; attempt < PROCESS_LOCK_REPLACEMENT_OBSERVE_ATTEMPTS; attempt += 1) {
    if (pinnedExisting) attestPinnedProcessLock(pinnedExisting, existing);
    const claimBeforeInspect = lstatOrNull(claimPath);
    if (claimBeforeInspect) {
      const family = inspectClaimedProcessLockFamily(dir, finalPath, claimPath);
      if (!family) {
        const currentClaim = lstatOrNull(claimPath);
        if (!currentClaim) {
          signalProcessLockTestStage('observedStaleProcessLockClaimVanished');
          waitForProcessLockTestSeam('observedStaleProcessLockBeforeRetryObservation');
          continue;
        }
        if (
          sameInode(currentClaim, existing.stat) &&
          currentClaim.isFile() &&
          !currentClaim.isSymbolicLink() &&
          currentClaim.nlink === 1n
        ) {
          if (lstatOrNull(finalPath)) {
            throw fail(
              'PI_PROJECT_SWITCH_STATE_CORRUPT',
              'stale process-lock claim remained while replacement final appeared',
            );
          }
          signalProcessLockTestStage('observedStaleProcessLockSingletonClaim');
          waitForProcessLockTestSeam('observedStaleProcessLockBeforeRetryObservation');
          continue;
        }
        throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'claimed stale process-lock topology is invalid');
      }
      if (
        !sameInode(family.claim.stat, existing.stat) ||
        !family.claim.bytes.equals(existing.bytes)
      ) {
        throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'claimed stale process lock is invalid');
      }
      signalProcessLockTestStage('observedStaleProcessLockExactClaim');
      waitForProcessLockTestSeam('observedStaleProcessLockBeforePostInspectionRestat');
      waitForProcessLockTestSeam('observedStaleProcessLockBeforeExactClaimReread');

      let currentClaim;
      try {
        currentClaim = readValidatedProcessLock(claimPath, {
          pid: family.claim.value.pid,
          ownerToken: family.claim.value.ownerToken,
        }, 'observedStaleProcessLockExactClaimRereadBeforeOpen');
      } catch (error) {
        if (!lstatOrNull(claimPath)) {
          signalProcessLockTestStage('observedStaleProcessLockClaimVanished');
          waitForProcessLockTestSeam('observedStaleProcessLockBeforeRetryObservation');
          continue;
        }
        if (error?.code === 'PI_PROJECT_SWITCH_RACE') {
          waitForProcessLockTestSeam('observedStaleProcessLockAfterExactClaimRereadRace');
          const familyAfterRace = inspectClaimedProcessLockFamily(dir, finalPath, claimPath);
          if (!familyAfterRace) {
            const currentClaimAfterRace = lstatOrNull(claimPath);
            if (!currentClaimAfterRace) {
              signalProcessLockTestStage('observedStaleProcessLockClaimVanished');
              waitForProcessLockTestSeam('observedStaleProcessLockBeforeRetryObservation');
              continue;
            }
            if (
              sameInode(currentClaimAfterRace, existing.stat) &&
              currentClaimAfterRace.isFile() &&
              !currentClaimAfterRace.isSymbolicLink() &&
              currentClaimAfterRace.nlink === 1n
            ) {
              if (lstatOrNull(finalPath)) {
                throw fail(
                  'PI_PROJECT_SWITCH_STATE_CORRUPT',
                  'stale process-lock claim remained while replacement final appeared',
                );
              }
              signalProcessLockTestStage('observedStaleProcessLockSingletonClaim');
              waitForProcessLockTestSeam('observedStaleProcessLockBeforeRetryObservation');
              continue;
            }
            throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'claimed stale process-lock topology is invalid');
          }
          if (
            !sameInode(familyAfterRace.claim.stat, existing.stat) ||
            !familyAfterRace.claim.bytes.equals(existing.bytes)
          ) {
            throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'claimed stale process lock is invalid');
          }
          const finalAfterRace = lstatOrNull(finalPath);
          if (
            finalAfterRace &&
            !sameInode(finalAfterRace, familyAfterRace.claim.stat)
          ) {
            throw fail(
              'PI_PROJECT_SWITCH_STATE_CORRUPT',
              'stale process-lock claim remained while replacement final appeared',
            );
          }
          waitForProcessLockObservationRetry();
          continue;
        }
        throw error;
      }
      if (
        !sameFileState(currentClaim.stat, family.claim.stat) ||
        !currentClaim.bytes.equals(family.claim.bytes)
      ) {
        const familyAfterClaimReread = inspectClaimedProcessLockFamily(dir, finalPath, claimPath);
        if (!familyAfterClaimReread) {
          const currentClaimAfterClaimReread = lstatOrNull(claimPath);
          if (!currentClaimAfterClaimReread) {
            signalProcessLockTestStage('observedStaleProcessLockClaimVanished');
            waitForProcessLockTestSeam('observedStaleProcessLockBeforeRetryObservation');
            continue;
          }
          if (
            sameInode(currentClaimAfterClaimReread, existing.stat) &&
            currentClaimAfterClaimReread.isFile() &&
            !currentClaimAfterClaimReread.isSymbolicLink() &&
            currentClaimAfterClaimReread.nlink === 1n
          ) {
            if (lstatOrNull(finalPath)) {
              throw fail(
                'PI_PROJECT_SWITCH_STATE_CORRUPT',
                'stale process-lock claim remained while replacement final appeared',
              );
            }
            signalProcessLockTestStage('observedStaleProcessLockSingletonClaim');
            waitForProcessLockTestSeam('observedStaleProcessLockBeforeRetryObservation');
            continue;
          }
          throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'claimed stale process-lock topology is invalid');
        }
        if (
          !sameInode(familyAfterClaimReread.claim.stat, existing.stat) ||
          !familyAfterClaimReread.claim.bytes.equals(existing.bytes)
        ) {
          throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'claimed stale process lock is invalid');
        }
        const finalAfterClaimReread = lstatOrNull(finalPath);
        if (
          finalAfterClaimReread &&
          !sameInode(finalAfterClaimReread, familyAfterClaimReread.claim.stat)
        ) {
          throw fail(
            'PI_PROJECT_SWITCH_STATE_CORRUPT',
            'stale process-lock claim remained while replacement final appeared',
          );
        }
        if (!familyAfterClaimReread.temp) {
          signalProcessLockTestStage('observedStaleProcessLockSingletonClaim');
          waitForProcessLockTestSeam('observedStaleProcessLockBeforeRetryObservation');
          continue;
        }
        waitForProcessLockObservationRetry();
        continue;
      }
      waitForProcessLockTestSeam('observedStaleProcessLockBeforeClaimAfterRestat');

      const claimAfterRestat = lstatOrNull(claimPath);
      if (!claimAfterRestat) {
        signalProcessLockTestStage('observedStaleProcessLockClaimVanished');
        waitForProcessLockTestSeam('observedStaleProcessLockBeforeRetryObservation');
        continue;
      }
      if (!sameFileState(claimAfterRestat, currentClaim.stat)) {
        const familyAfterRestat = inspectClaimedProcessLockFamily(dir, finalPath, claimPath);
        if (!familyAfterRestat) {
          const currentClaimAfterRestat = lstatOrNull(claimPath);
          if (!currentClaimAfterRestat) {
            signalProcessLockTestStage('observedStaleProcessLockClaimVanished');
            waitForProcessLockTestSeam('observedStaleProcessLockBeforeRetryObservation');
            continue;
          }
          if (
            sameInode(currentClaimAfterRestat, existing.stat) &&
            currentClaimAfterRestat.isFile() &&
            !currentClaimAfterRestat.isSymbolicLink() &&
            currentClaimAfterRestat.nlink === 1n
          ) {
            if (lstatOrNull(finalPath)) {
              throw fail(
                'PI_PROJECT_SWITCH_STATE_CORRUPT',
                'stale process-lock claim remained while replacement final appeared',
              );
            }
            signalProcessLockTestStage('observedStaleProcessLockSingletonClaim');
            waitForProcessLockTestSeam('observedStaleProcessLockBeforeRetryObservation');
            continue;
          }
          throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'claimed stale process-lock topology is invalid');
        }
        if (
          !sameInode(familyAfterRestat.claim.stat, existing.stat) ||
          !familyAfterRestat.claim.bytes.equals(existing.bytes)
        ) {
          throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'claimed stale process lock is invalid');
        }
        const finalAfterClaimRestat = lstatOrNull(finalPath);
        if (
          finalAfterClaimRestat &&
          !sameInode(finalAfterClaimRestat, familyAfterRestat.claim.stat)
        ) {
          throw fail(
            'PI_PROJECT_SWITCH_STATE_CORRUPT',
            'stale process-lock claim remained while replacement final appeared',
          );
        }
        waitForProcessLockObservationRetry();
        continue;
      }
      const finalAfterRestat = lstatOrNull(finalPath);
      if (!finalAfterRestat) {
        try {
          waitForProcessLockTestSeam('observedStaleProcessLockBeforeMovedClaimValidation');
          validateMovedStaleProcessLockClaim(dir, finalPath, claimPath, existing, namesBefore);
          return acceptReplacement();
        } catch (error) {
          if (error?.code === 'PI_PROJECT_SWITCH_RACE') {
            const familyAfterValidationRace = inspectClaimedProcessLockFamily(dir, finalPath, claimPath);
            if (!familyAfterValidationRace) {
              const currentClaimAfterValidationRace = lstatOrNull(claimPath);
              if (!currentClaimAfterValidationRace) {
                signalProcessLockTestStage('observedStaleProcessLockClaimVanished');
                waitForProcessLockTestSeam('observedStaleProcessLockBeforeRetryObservation');
                continue;
              }
              if (
                sameInode(currentClaimAfterValidationRace, existing.stat) &&
                currentClaimAfterValidationRace.isFile() &&
                !currentClaimAfterValidationRace.isSymbolicLink() &&
                currentClaimAfterValidationRace.nlink === 1n
              ) {
                if (lstatOrNull(finalPath)) {
                  throw fail(
                    'PI_PROJECT_SWITCH_STATE_CORRUPT',
                    'stale process-lock claim remained while replacement final appeared',
                  );
                }
                signalProcessLockTestStage('observedStaleProcessLockSingletonClaim');
                waitForProcessLockTestSeam('observedStaleProcessLockBeforeRetryObservation');
                continue;
              }
              throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'claimed stale process-lock topology is invalid');
            }
            if (
              !sameInode(familyAfterValidationRace.claim.stat, existing.stat) ||
              !familyAfterValidationRace.claim.bytes.equals(existing.bytes)
            ) {
              throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'claimed stale process lock is invalid');
            }
            const finalAfterValidationRace = lstatOrNull(finalPath);
            if (
              finalAfterValidationRace &&
              !sameInode(finalAfterValidationRace, familyAfterValidationRace.claim.stat)
            ) {
              throw fail(
                'PI_PROJECT_SWITCH_STATE_CORRUPT',
                'stale process-lock claim remained while replacement final appeared',
              );
            }
            if (!familyAfterValidationRace.temp) {
              signalProcessLockTestStage('observedStaleProcessLockSingletonClaim');
              waitForProcessLockTestSeam('observedStaleProcessLockBeforeRetryObservation');
              continue;
            }
            waitForProcessLockObservationRetry();
            continue;
          }
          throw error;
        }
      }

      let finalReplacement;
      try {
        finalReplacement = readValidatedProcessLock(finalPath);
      } catch (error) {
        if (!lstatOrNull(finalPath)) continue;
        throw error;
      }
      const finalAfterReplacementRead = lstatOrNull(finalPath);
      if (!finalAfterReplacementRead) {
        return acceptReplacement();
      }
      if (!sameFileState(finalAfterReplacementRead, finalReplacement.stat)) {
        continue;
      }
      if (sameInode(finalReplacement.stat, currentClaim.stat)) {
        throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'claimed stale process-lock topology is invalid');
      }
      if (
        sameInode(finalReplacement.stat, existing.stat) ||
        finalReplacement.bytes.equals(existing.bytes) ||
        finalReplacement.value.pid === existing.value.pid ||
        finalReplacement.value.ownerToken === existing.value.ownerToken
      ) {
        throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'claimed stale process-lock topology is invalid');
      }
      if (!processAlive(finalReplacement.value.pid)) {
        throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'replacement process lock is not live');
      }
      if (!assertProcessLockFinalTopology(dir, finalPath, finalReplacement)) {
        if (!lstatOrNull(finalPath)) return acceptReplacement();
        continue;
      }
      return acceptReplacement();
    }

    const claimAfterInspect = lstatOrNull(claimPath);
    if (claimAfterInspect) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'claimed stale process-lock topology is invalid');
    }
    const finalAfterInspect = lstatOrNull(finalPath);
    const retainedTemp = lstatOrNull(existingTempPath);
    if (!finalAfterInspect) {
      if (
        retainedTemp &&
        sameInode(retainedTemp, existing.stat) &&
        retainedTemp.isFile() &&
        !retainedTemp.isSymbolicLink() &&
        retainedTemp.nlink === 1n
      ) {
        return retainExisting();
      }
      return acceptReplacement();
    }
    if (
      retainedTemp &&
      sameInode(retainedTemp, existing.stat) &&
      retainedTemp.isFile() &&
      !retainedTemp.isSymbolicLink()
    ) {
      if (
        sameFileState(retainedTemp, existing.stat) &&
        finalAfterInspect.isFile() &&
        !finalAfterInspect.isSymbolicLink() &&
        sameFileState(finalAfterInspect, existing.stat)
      ) {
        let currentTemp;
        let currentFinal;
        try {
          currentTemp = readValidatedProcessLock(existingTempPath, {
            pid: existing.value.pid,
            ownerToken: existing.value.ownerToken,
          });
          currentFinal = readValidatedProcessLock(finalPath, {
            pid: existing.value.pid,
            ownerToken: existing.value.ownerToken,
          });
        } catch (error) {
          const tempAfterRead = lstatOrNull(existingTempPath);
          const finalAfterRead = lstatOrNull(finalPath);
          if (
            !tempAfterRead ||
            !finalAfterRead ||
            !sameInode(tempAfterRead, existing.stat) ||
            !sameInode(finalAfterRead, existing.stat)
          ) {
            waitForProcessLockObservationRetry();
            continue;
          }
          throw error;
        }
        const tempAfterRead = lstatOrNull(existingTempPath);
        const finalAfterRead = lstatOrNull(finalPath);
        if (
          tempAfterRead &&
          finalAfterRead &&
          sameFileState(tempAfterRead, currentTemp.stat) &&
          sameFileState(finalAfterRead, currentFinal.stat) &&
          sameFileState(currentTemp.stat, existing.stat) &&
          sameFileState(currentFinal.stat, existing.stat) &&
          sameInode(currentTemp.stat, currentFinal.stat) &&
          currentTemp.bytes.equals(existing.bytes) &&
          currentFinal.bytes.equals(existing.bytes)
        ) {
          return retainExisting();
        }
        waitForProcessLockObservationRetry();
        continue;
      }
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'stale process-lock temp remained while replacement final appeared',
      );
    }

    waitForProcessLockTestSeam('observedStaleProcessLockBeforeCurrentFinalRead');
    let currentFinal;
    try {
      currentFinal = readValidatedProcessLock(finalPath);
    } catch (error) {
      if (!lstatOrNull(finalPath)) return acceptReplacement();
      throw error;
    }
    const finalAfterRead = lstatOrNull(finalPath);
    if (!finalAfterRead) {
      return acceptReplacement();
    }
    if (!sameFileState(finalAfterRead, currentFinal.stat)) {
      continue;
    }
    if (
      sameFileState(currentFinal.stat, existing.stat) &&
      currentFinal.bytes.equals(existing.bytes)
    ) {
      return retainExisting();
    }
    if (sameInode(currentFinal.stat, existing.stat)) {
      const currentNames = readdirSync(dir).sort();
      const expectedNames = namesBefore.filter((name) => name !== basename(existingTempPath));
      if (
        currentFinal.bytes.equals(existing.bytes) &&
        currentFinal.value.pid === existing.value.pid &&
        currentFinal.value.ownerToken === existing.value.ownerToken &&
        currentFinal.stat.isFile() &&
        !currentFinal.stat.isSymbolicLink() &&
        currentFinal.stat.nlink === 1n &&
        !lstatOrNull(existingTempPath) &&
        !lstatOrNull(claimPath) &&
        currentNames.join('\0') === expectedNames.join('\0')
      ) {
        return retainExisting();
      }
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'process-lock replacement topology is invalid');
    }
    if (
      currentFinal.bytes.equals(existing.bytes) ||
      currentFinal.value.pid === existing.value.pid ||
      currentFinal.value.ownerToken === existing.value.ownerToken
    ) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'process-lock replacement topology is invalid');
    }
    if (!processAlive(currentFinal.value.pid)) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'replacement process lock is not live');
    }
    if (!assertProcessLockFinalTopology(dir, finalPath, currentFinal)) {
      if (!lstatOrNull(finalPath)) return acceptReplacement();
      continue;
    }
    return acceptReplacement();
  }
  throw fail('PI_PROJECT_SWITCH_RACE', 'stale process-lock replacement changed during observation');
}

async function claimStaleProcessLock(dir, finalPath, existing, pinnedExisting, onStage) {
  const claimPath = processLockClaimPath(dir, existing.value.pid, existing.value.ownerToken);
  const namesBefore = readdirSync(dir).sort();
  const pinnedDir = openPinnedDirectory(dir, 'process-lock directory');
  let pinnedContenders = [];
  const retryClaimAfterRace = (error) => {
    if (error?.code !== 'PI_PROJECT_SWITCH_RACE') return false;
    if (error.exitedProcessLockTemp) return false;
    if (error.retryAcquire === true) return true;
    if (
      observedStaleProcessLockReplacement(
        dir,
        finalPath,
        claimPath,
        existing,
        namesBefore,
        pinnedExisting,
      )
    ) {
      signalProcessLockTestStage('acquireProcessLockObservedMissingOrReplacement');
      return true;
    }
    if (
      canRebaselineRetainedFinalOnlyProcessLock(
        dir,
        finalPath,
        claimPath,
        existing,
        namesBefore,
        pinnedDir,
        pinnedExisting,
      )
    ) {
      return true;
    }
    if (
      observedStaleProcessLockReplacement(
        dir,
        finalPath,
        claimPath,
        existing,
        namesBefore,
        pinnedExisting,
      )
    ) {
      signalProcessLockTestStage('acquireProcessLockObservedMissingOrReplacement');
      return true;
    }
    return false;
  };
  try {
    attestPinnedProcessLock(pinnedExisting, existing);
    waitForProcessLockTestSeam('acquireProcessLockBeforeStaleClaimRename');
    assertPinnedDirectoryLive(pinnedDir.fd, dir, pinnedDir.stat, 'process-lock directory');
    attestPinnedProcessLock(pinnedExisting, existing);
    if (lstatOrNull(claimPath)) {
      if (
        observedStaleProcessLockReplacement(
          dir,
          finalPath,
          claimPath,
          existing,
          namesBefore,
          pinnedExisting,
        )
      ) {
        signalProcessLockTestStage('acquireProcessLockObservedMissingOrReplacement');
        return null;
      }
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'claimed stale process lock already exists');
    }
    const observation = observeClaimStaleProcessLockReadTransition(
      dir,
      finalPath,
      claimPath,
      existing,
      namesBefore,
      pinnedDir,
      pinnedExisting,
    );
    if (observation.status === 'winnerAdvanced') {
      signalProcessLockTestStage('acquireProcessLockObservedMissingOrReplacement');
      return null;
    }
    if (observation.status === 'retryAcquire') {
      return null;
    }
    waitForProcessLockTestSeam('claimStaleProcessLockBeforeInventoryPin');
    try {
      pinnedContenders = pinValidatedProcessLockClaimInventory(
        dir,
        finalPath,
        existing,
        namesBefore,
        pinnedDir,
        pinnedExisting,
      );
    } catch (error) {
      if (retryClaimAfterRace(error)) return null;
      throw error;
    }
    try {
      waitForProcessLockTestSeam('claimStaleProcessLockAfterContenderTempsPinned');
      assertPinnedDirectoryEntriesStable(
        pinnedDir.fd,
        dir,
        pinnedDir.stat,
        namesBefore,
        'process-lock directory',
      );
      attestPinnedProcessLock(pinnedExisting, existing);
      attestPinnedContenderProcessLocks(pinnedContenders);
      assertPinnedDirectoryEntriesStable(
        pinnedDir.fd,
        dir,
        pinnedDir.stat,
        namesBefore,
        'process-lock directory',
      );
    } catch (error) {
      if (retryClaimAfterRace(error)) return null;
      throw error;
    }
    renameSync(finalPath, claimPath);
    waitForProcessLockTestSeam('claimStaleProcessLockAfterStaleFinalRename');
    attestPinnedProcessLock(pinnedExisting, existing);
    await onStage?.('staleProcessLockClaimRenamed', {
      pid: existing.value.pid,
      ownerToken: existing.value.ownerToken,
    });
    signalProcessLockTestStage('staleProcessLockClaimRenamed');
    fsyncPinnedDirectory(pinnedDir.fd, dir, pinnedDir.stat, 'staleProcessLockClaimed');
    await onStage?.('staleProcessLockClaimDurable', {
      pid: existing.value.pid,
      ownerToken: existing.value.ownerToken,
    });
    signalProcessLockTestStage('staleProcessLockClaimDurable');
    const claim = lstatOrNull(claimPath);
    if (!claim || !sameInode(claim, existing.stat) || !claim.isFile() || claim.isSymbolicLink()) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'claimed stale process lock changed after rename');
    }
    attestPinnedProcessLock(pinnedExisting, existing);
    return claimPath;
  } catch (error) {
    if (error?.code === 'ENOENT' && !lstatOrNull(finalPath)) {
      signalProcessLockTestStage('acquireProcessLockObservedMissingOrReplacement');
      return null;
    }
    throw error;
  } finally {
    closePinnedProcessLockReads(pinnedContenders);
    closeSync(pinnedDir.fd);
  }
}

async function acquireProcessLock(root, conversationId, operationKey, onStage) {
  const lockRoot = ensureChildDirectory(root, 'pi-project-switch-locks').path;
  const dir = ensureChildDirectory(lockRoot, conversationId).path;
  const finalPath = join(dir, 'publication.lock.json');
  assertProcessLockDirectoryInventory(dir);
  cleanupClaimedProcessLockTombstones(dir, finalPath);
  cleanupProcessLockTemps(dir, finalPath);
  assertProcessLockDirectoryInventory(dir);
  const ownerToken = randomUUID();
  const value = {
    schema: SCHEMAS.lock,
    version: VERSION,
    operationKey,
    ownerToken,
    pid: process.pid,
  };
  const bytes = canonicalBytes(value);
  const tempPath = join(dir, `.publication.lock.json.${process.pid}.${ownerToken}.tmp`);
  let fd;
  let tempStat;
  try {
    fd = openSync(tempPath, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL, 0o600);
    waitForProcessLockTestSeam('acquireProcessLockAfterTempOpened');
    writeFileSync(fd, bytes);
    fsyncChecked(fd, 'processLockTemp');
    tempStat = fstatSync(fd, { bigint: true });
    waitForProcessLockTestSeam('acquireProcessLockAfterTempFlushed');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  try {
    for (let attempt = 0; attempt < LOCK_WAIT_ATTEMPTS; attempt += 1) {
      if (!lstatOrNull(finalPath)) {
        let inventory = null;
        let linked = false;
        try {
          inventory = pinProcessLockAcquisitionInventory(
            dir,
            finalPath,
            tempPath,
            value,
            bytes,
            tempStat,
          );
          if (!inventory) {
            await delay(LOCK_WAIT_MS);
            continue;
          }
          try {
            linkSync(tempPath, finalPath);
            linked = true;
          } catch (error) {
            if (error?.code !== 'EEXIST') throw error;
          }
          if (linked) {
            attestProcessLockAcquisitionInventory(inventory, dir);
            fsyncPinnedDirectory(
              inventory.pinnedDir.fd,
              dir,
              inventory.pinnedDir.stat,
              'processLockLinked',
            );
            const lockStat = lstatSync(finalPath, { bigint: true });
            if (!sameInode(lockStat, tempStat)) {
              throw fail('PI_PROJECT_SWITCH_RACE', 'process lock identity changed');
            }
            waitForProcessLockTestSeam('acquireProcessLockAfterFinalLinked');
            attestProcessLockAcquisitionInventory(inventory, dir);
            if (!unlinkProcessLockPath(tempPath, 'process lock temp changed after acquisition')) {
              throw fail('PI_PROJECT_SWITCH_RACE', 'process lock temp changed after acquisition');
            }
            try {
              fsyncPinnedDirectory(
                inventory.pinnedDir.fd,
                dir,
                inventory.pinnedDir.stat,
                'processLockTempRemovedAfterLink',
              );
              attestOwnedProcessLockAfterTempRemoved(inventory, dir);
            } catch (error) {
              if (error?.code === 'PI_PROJECT_SWITCH_RACE') {
                throw fail(
                  'PI_PROJECT_SWITCH_STATE_COLLISION',
                  'process lock changed after acquisition',
                  error,
                );
              }
              throw error;
            }
            return () => {
              if (!lstatOrNull(finalPath)) {
                throw fail('PI_PROJECT_SWITCH_RACE', 'process lock disappeared before release');
              }
              const read = strictReadFile(finalPath, MAX_MANIFEST_BYTES);
              if (!read.bytes.equals(bytes) || read.stat.nlink !== 1n) {
                throw fail('PI_PROJECT_SWITCH_STATE_COLLISION', 'process lock ownership changed');
              }
              waitForProcessLockTestSeam('releaseProcessLockBeforeFinalUnlink');
              const removedFinal = unlinkProcessLockPath(finalPath, 'process lock changed before release');
              if (!removedFinal) {
                throw fail('PI_PROJECT_SWITCH_RACE', 'process lock disappeared before release');
              }
              fsyncDirectory(dir, 'processLockReleased');
            };
          }
        } catch (error) {
          if (linked) rollbackOwnLinkedProcessLock(inventory, dir);
          if (error?.code === 'PI_PROJECT_SWITCH_RACE') {
            tempStat = rebaselineReusableOwnedProcessLockTemp(
              tempPath,
              value,
              bytes,
              tempStat,
            );
            if (error.exitedProcessLockTemp) {
              cleanupExitedProcessLockTemp(dir, error.exitedProcessLockTemp);
            }
            await delay(LOCK_WAIT_MS);
            continue;
          }
          throw error;
        } finally {
          closePinnedProcessLockAcquisitionInventory(inventory);
        }
      }
      if (!lstatOrNull(finalPath)) continue;
      waitForProcessLockTestSeam('acquireProcessLockBeforeExistingFinalRead');
      const observed = observeAcquireProcessLockExistingReadTransition(dir, finalPath);
      if (observed.status === 'winnerAdvanced') {
        await delay(LOCK_WAIT_MS);
        continue;
      }
      const { existing } = observed;
      let pinnedExisting;
      try {
        pinnedExisting = openPinnedValidatedProcessLock(finalPath, existing);
      } catch (error) {
        if (error?.code === 'PI_PROJECT_SWITCH_RACE' || !lstatOrNull(finalPath)) {
          await delay(LOCK_WAIT_MS);
          continue;
        }
        throw error;
      }
      try {
        attestPinnedProcessLock(pinnedExisting, existing);
        if (!processAlive(existing.value.pid)) {
          let claimPath;
          try {
            claimPath = await claimStaleProcessLock(
              dir,
              finalPath,
              existing,
              pinnedExisting,
              onStage,
            );
          } catch (error) {
            if (
              error?.code === 'PI_PROJECT_SWITCH_RACE' &&
              error.exitedProcessLockTemp
            ) {
              cleanupExitedProcessLockTemp(dir, error.exitedProcessLockTemp);
              await delay(LOCK_WAIT_MS);
              continue;
            }
            throw error;
          }
          if (!claimPath) {
            await delay(LOCK_WAIT_MS);
            continue;
          }
          cleanupClaimedProcessLockFamily(dir, finalPath, claimPath);
          cleanupProcessLockTemps(dir, finalPath, tempPath);
          continue;
        }
        waitForProcessLockTestSeam('acquireProcessLockObservedLiveReplacement');
        await delay(LOCK_WAIT_MS);
      } finally {
        closeSync(pinnedExisting.fd);
      }
    }
    throw fail('PI_PROJECT_SWITCH_BUSY', 'project-switch operation is busy');
  } catch (error) {
    const current = lstatOrNull(tempPath);
    if (current && sameInode(current, tempStat)) {
      if (unlinkProcessLockPath(tempPath, 'process lock temp changed during cleanup')) {
        fsyncDirectory(dir, 'processLockTempRemovedOnError');
      }
    }
    throw error;
  }
}

function validateIntent(value) {
  if (
    !exactKeys(value, INTENT_KEYS) ||
    value.schema !== SCHEMAS.intent ||
    value.version !== VERSION ||
    !SHA256.test(value.operationKey ?? '') ||
    !SHA256.test(value.rotationId ?? '') ||
    !SAFE_ID.test(value.conversationId ?? '') ||
    !assertBoundedString(value.expectedRuntimeSessionId, MAX_RUNTIME_ID_BYTES) ||
    operationKeyFor(value.conversationId, value.expectedRuntimeSessionId) !== value.operationKey ||
    value.archiveRelativePath !== archiveRelativePath(value.conversationId, value.rotationId) ||
    !SHA256.test(value.activeClaimSha256 ?? '') ||
    !validSourceIdentity(value.sourceIdentity)
  ) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'project-switch intent is invalid');
  }
  assertContextTuple(value);
  return value;
}

function validateArchiveClaim(value) {
  if (
    !exactKeys(value, ARCHIVE_KEYS) ||
    value.schema !== SCHEMAS.archive ||
    value.version !== VERSION ||
    !SHA256.test(value.operationKey ?? '') ||
    !SHA256.test(value.rotationId ?? '') ||
    !SAFE_ID.test(value.conversationId ?? '') ||
    !assertBoundedString(value.expectedRuntimeSessionId, MAX_RUNTIME_ID_BYTES) ||
    operationKeyFor(value.conversationId, value.expectedRuntimeSessionId) !== value.operationKey ||
    value.archiveRelativePath !== archiveRelativePath(value.conversationId, value.rotationId) ||
    !SHA256.test(value.activeClaimSha256 ?? '') ||
    !SHA256.test(value.intentSha256 ?? '') ||
    !validSourceIdentity(value.sourceIdentity)
  ) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'archive claim is invalid');
  }
  return value;
}

function validatePrepared(value) {
  if (
    !exactKeys(value, PREPARED_KEYS) ||
    value.schema !== SCHEMAS.prepared ||
    value.version !== VERSION ||
    !SHA256.test(value.operationKey ?? '') ||
    !SHA256.test(value.rotationId ?? '') ||
    !SAFE_ID.test(value.conversationId ?? '') ||
    !assertBoundedString(value.expectedRuntimeSessionId, MAX_RUNTIME_ID_BYTES) ||
    operationKeyFor(value.conversationId, value.expectedRuntimeSessionId) !== value.operationKey ||
    value.archiveRelativePath !== archiveRelativePath(value.conversationId, value.rotationId) ||
    !SHA256.test(value.activeClaimSha256 ?? '') ||
    !SHA256.test(value.intentSha256 ?? '') ||
    !SHA256.test(value.archiveClaimSha256 ?? '') ||
    !validSourceIdentity(value.archivedSourceIdentity)
  ) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'prepared receipt is invalid');
  }
  assertContextTuple(value);
  return value;
}

function buildIntent(active, context, sourceIdentity) {
  return {
    schema: SCHEMAS.intent,
    version: VERSION,
    operationKey: active.operationKey,
    rotationId: active.rotationId,
    conversationId: active.conversationId,
    expectedRuntimeSessionId: active.expectedRuntimeSessionId,
    ...context,
    archiveRelativePath: archiveRelativePath(active.conversationId, active.rotationId),
    sourceIdentity,
    activeClaimSha256: sha256(canonicalBytes(active)),
  };
}

function buildArchiveClaim(active, intent) {
  return {
    schema: SCHEMAS.archive,
    version: VERSION,
    operationKey: active.operationKey,
    rotationId: active.rotationId,
    conversationId: active.conversationId,
    expectedRuntimeSessionId: active.expectedRuntimeSessionId,
    archiveRelativePath: intent.archiveRelativePath,
    sourceIdentity: intent.sourceIdentity,
    activeClaimSha256: intent.activeClaimSha256,
    intentSha256: sha256(canonicalBytes(intent)),
  };
}

function buildPrepared(active, intent, archiveClaim, archivedSourceIdentity) {
  return {
    schema: SCHEMAS.prepared,
    version: VERSION,
    operationKey: active.operationKey,
    rotationId: active.rotationId,
    conversationId: active.conversationId,
    expectedRuntimeSessionId: active.expectedRuntimeSessionId,
    ...Object.fromEntries(CONTEXT_KEYS.map((key) => [key, intent[key]])),
    archiveRelativePath: intent.archiveRelativePath,
    archivedSourceIdentity,
    activeClaimSha256: intent.activeClaimSha256,
    intentSha256: archiveClaim.intentSha256,
    archiveClaimSha256: sha256(canonicalBytes(archiveClaim)),
  };
}

function validatePostVerificationState(
  root,
  conversationId,
  active,
  expectedIntent,
  expectedArchive,
  archivedSourceIdentity,
  {
    expectedPrepared = null,
    requirePrepared = false,
    expectRetiredLink = false,
    sourcePath,
    sourceParentPath,
    sourceParentIdentity,
  } = {},
) {
  const state = statePaths(root, conversationId, active.operationKey);
  const archive = archivePaths(root, conversationId, active.rotationId);
  assertPinnedSourceAbsent(sourcePath, sourceParentPath, sourceParentIdentity);

  let observed;
  try {
    observed = inventoryPersistence(
      archive.payload,
      conversationId,
      active.expectedRuntimeSessionId,
    );
  } catch (error) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      'archived payload failed post-verification validation',
      error,
    );
  }
  if (!sameIdentityValue(observed, archivedSourceIdentity)) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'archived payload bytes changed');
  }

  const activeRead = readExpectedManifest(
    state.active,
    canonicalBytes(active),
    (value) => validateActive(value, conversationId),
  );

  const intentRead = readExpectedManifest(
    state.intent,
    canonicalBytes(expectedIntent),
    validateIntent,
  );
  if (intentRead.stat.nlink !== 1n) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'intent link topology is invalid');
  }

  const archiveRead = readExpectedManifest(
    archive.claim,
    canonicalBytes(expectedArchive),
    validateArchiveClaim,
  );
  const slot = strictReadFile(archive.slotClaim, MAX_MANIFEST_BYTES);
  if (
    !slot.bytes.equals(archiveRead.bytes) ||
    !sameInode(slot.stat, archiveRead.stat) ||
    archiveRead.stat.nlink !== 2n ||
    slot.stat.nlink !== 2n
  ) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'archive slot claim linkage is invalid');
  }

  const preparedPathStat = lstatOrNull(state.prepared);
  if (expectedPrepared && requirePrepared && !preparedPathStat) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'prepared receipt is missing after publication');
  }
  if (!expectedPrepared && preparedPathStat) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'prepared receipt exists without an expected value');
  }
  if (expectedPrepared && preparedPathStat) {
    const preparedRead = readExpectedManifest(
      state.prepared,
      canonicalBytes(expectedPrepared),
      validatePrepared,
    );
    if (preparedRead.stat.nlink !== 1n) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'prepared receipt link topology is invalid');
    }
  }

  const retiredPathStat = lstatOrNull(state.retired);
  if (activeRead.stat.nlink === 1n) {
    if (expectRetiredLink || retiredPathStat) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'active claim link topology is invalid');
    }
    assertPinnedSourceAbsent(sourcePath, sourceParentPath, sourceParentIdentity);
    return;
  }
  if (activeRead.stat.nlink !== 2n || !retiredPathStat) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'active claim link topology is invalid');
  }
  {
    const retiredRead = readExpectedManifest(
      state.retired,
      canonicalBytes(active),
      (value) => validateActive(value, conversationId),
    );
    if (
      retiredRead.stat.nlink !== 2n ||
      !sameInode(retiredRead.stat, activeRead.stat) ||
      !retiredRead.bytes.equals(activeRead.bytes)
    ) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'retired claim crash-boundary linkage is invalid');
    }
  }
  assertPinnedSourceAbsent(sourcePath, sourceParentPath, sourceParentIdentity);
}

function ensureDurableParents(root, conversationId) {
  const stateRoot = ensureChildDirectory(root, 'pi-project-switch').path;
  const stateDir = ensureChildDirectory(stateRoot, conversationId).path;
  const archiveRoot = ensureChildDirectory(root, 'pi-session-archives').path;
  const archiveDir = ensureChildDirectory(archiveRoot, conversationId).path;
  return { stateDir, archiveDir };
}

function validateCompletedFamily(root, conversationId, operationKey, { full = false } = {}) {
  const state = statePaths(root, conversationId, operationKey);
  const preparedRead = parseJsonFile(state.prepared);
  const prepared = validatePrepared(preparedRead.value);
  if (preparedRead.stat.nlink !== 1n) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'prepared receipt link topology is invalid');
  }
  if (prepared.operationKey !== operationKey || prepared.conversationId !== conversationId) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'prepared receipt identity is invalid');
  }
  if (operationKeyFor(conversationId, prepared.expectedRuntimeSessionId) !== operationKey) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'prepared operation key is invalid');
  }
  const retiredRead = parseJsonFile(state.retired);
  const retired = validateActive(retiredRead.value, conversationId);
  const intentRead = parseJsonFile(state.intent);
  const intent = validateIntent(intentRead.value);
  if (intentRead.stat.nlink !== 1n) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'intent link topology is invalid');
  }
  if (retiredRead.stat.nlink === 2n) {
    const activeRead = strictReadFile(state.active, MAX_MANIFEST_BYTES);
    if (
      activeRead.stat.nlink !== 2n ||
      !sameInode(activeRead.stat, retiredRead.stat) ||
      !activeRead.bytes.equals(retiredRead.bytes)
    ) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'retired claim crash-boundary linkage is invalid');
    }
  } else if (retiredRead.stat.nlink !== 1n) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'retired claim link topology is invalid');
  }
  const activeExpected = {
    schema: SCHEMAS.active, version: VERSION, operationKey,
    rotationId: prepared.rotationId, conversationId,
    expectedRuntimeSessionId: prepared.expectedRuntimeSessionId,
  };
  const completedContext = Object.fromEntries(
    CONTEXT_KEYS.map((key) => [key, prepared[key]]),
  );
  const expectedIntent = buildIntent(
    activeExpected,
    completedContext,
    prepared.archivedSourceIdentity,
  );
  const archive = archivePaths(root, conversationId, prepared.rotationId);
  const archiveRead = parseJsonFile(archive.claim);
  const archiveClaim = validateArchiveClaim(archiveRead.value);
  const expectedArchive = buildArchiveClaim(activeExpected, expectedIntent);
  const expectedPrepared = buildPrepared(activeExpected, expectedIntent, expectedArchive, prepared.archivedSourceIdentity);
  if (
    !canonicalBytes(retired).equals(canonicalBytes(activeExpected)) ||
    !intentRead.bytes.equals(canonicalBytes(expectedIntent)) ||
    !archiveRead.bytes.equals(canonicalBytes(expectedArchive)) ||
    !preparedRead.bytes.equals(canonicalBytes(expectedPrepared)) ||
    rotationIdFor(operationKey, prepared, prepared.archivedSourceIdentity) !== prepared.rotationId ||
    prepared.archiveRelativePath !== archiveRelativePath(conversationId, prepared.rotationId)
  ) throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'completed project-switch family is inconsistent');
  assertRealDirectory(archive.rotation, 'archive rotation');
  const rotationEntries = readdirSync(archive.rotation).sort();
  if (rotationEntries.join('\0') !== ['.archive-slot-claim.json', 'payload'].join('\0')) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'archive rotation inventory is invalid');
  }
  const slot = strictReadFile(archive.slotClaim, MAX_MANIFEST_BYTES);
  if (!slot.bytes.equals(archiveRead.bytes) || !sameInode(slot.stat, archiveRead.stat) || archiveRead.stat.nlink !== 2n || slot.stat.nlink !== 2n) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'archive slot claim linkage is invalid');
  }
  if (full) {
    let observed;
    try {
      observed = inventoryPersistence(
        archive.payload,
        conversationId,
        prepared.expectedRuntimeSessionId,
      );
    } catch (error) {
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'archived payload failed full validation',
        error,
      );
    }
    if (!sameIdentityValue(observed, prepared.archivedSourceIdentity)) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'archived payload bytes changed');
    }
  } else {
    attestArchiveMetadata(archive.payload, prepared.archivedSourceIdentity);
  }
  return { prepared, intent, archiveClaim, retired };
}

function auditDurableState(root, conversationId, currentOperationKey = null) {
  const state = statePaths(root, conversationId);
  const archive = archivePaths(root, conversationId);
  const stateStat = lstatOrNull(state.dir);
  const archiveStat = lstatOrNull(archive.dir);
  if (stateStat && (!stateStat.isDirectory() || stateStat.isSymbolicLink())) throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'project-switch state root is unsafe');
  if (archiveStat && (!archiveStat.isDirectory() || archiveStat.isSymbolicLink())) throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'project-switch archive root is unsafe');
  if (stateStat) cleanupCommittedPublicationTemps(state.dir);
  if (archiveStat) cleanupCommittedPublicationTemps(archive.dir);
  const stateRawNames = stateStat ? readdirSync(state.dir).sort() : [];
  const archiveRawNames = archiveStat ? readdirSync(archive.dir).sort() : [];
  const pendingTemps = [
    ...stateRawNames.filter(isPublicationTempName),
    ...archiveRawNames.filter(isPublicationTempName),
  ];
  const stateNames = stateRawNames.filter((name) => !isPublicationTempName(name));
  const archiveNames = archiveRawNames.filter((name) => !isPublicationTempName(name));
  if (stateNames.length > MAX_ROOT_ENTRIES || archiveNames.length > MAX_ROOT_ENTRIES) throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'project-switch history exceeds its bound');
  const activePresent = stateNames.includes('active.claim.json');
  const activeRead = activePresent ? parseJsonFile(state.active) : null;
  const active = activeRead ? validateActive(activeRead.value, conversationId) : null;
  if (activeRead) {
    const retiredPath = statePaths(root, conversationId, active.operationKey).retired;
    const retiredPresent = stateNames.includes(basename(retiredPath));
    if (activeRead.stat.nlink === 2n) {
      if (!retiredPresent) {
        throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'active claim has an unexplained hard link');
      }
      const retiredRead = strictReadFile(retiredPath, MAX_MANIFEST_BYTES);
      if (
        retiredRead.stat.nlink !== 2n ||
        !sameInode(retiredRead.stat, activeRead.stat) ||
        !retiredRead.bytes.equals(activeRead.bytes)
      ) {
        throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'active claim retirement linkage is invalid');
      }
    } else if (activeRead.stat.nlink !== 1n || retiredPresent) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'active claim link topology is invalid');
    }
  }
  if (active && currentOperationKey !== null && active.operationKey !== currentOperationKey) {
    throw fail('PI_PROJECT_SWITCH_STATE_COLLISION', 'another project-switch operation owns the conversation');
  }
  const operations = new Map();
  const pattern = /^([a-f0-9]{64})\.(intent|prepared|retired-claim)\.json$/;
  for (const name of stateNames) {
    if (name === 'active.claim.json') continue;
    const match = pattern.exec(name);
    if (!match) throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'project-switch state contains an unknown entry');
    const record = operations.get(match[1]) ?? new Set();
    record.add(match[2]);
    operations.set(match[1], record);
    if (match[2] !== 'retired-claim') {
      const manifest = strictReadFile(join(state.dir, name), MAX_MANIFEST_BYTES);
      if (manifest.stat.nlink !== 1n) {
        throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'project-switch manifest has an unexplained hard link');
      }
    }
  }
  if (operations.size > MAX_COMPLETED_ROTATIONS) throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'too many completed project-switch rotations');
  const completed = new Map();
  for (const [operationKey, kinds] of operations) {
    const exactComplete = ['intent', 'prepared', 'retired-claim'].every((kind) => kinds.has(kind));
    if (exactComplete) {
      completed.set(operationKey, validateCompletedFamily(root, conversationId, operationKey, { full: operationKey === currentOperationKey }));
      continue;
    }
    if (!active || active.operationKey !== operationKey) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'project-switch history contains a partial family');
    }
  }
  const allowedArchive = new Set();
  for (const family of completed.values()) {
    allowedArchive.add(`.${family.prepared.rotationId}.archive-claim.json`);
    allowedArchive.add(family.prepared.rotationId);
  }
  if (active) {
    allowedArchive.add(`.${active.rotationId}.archive-claim.json`);
    allowedArchive.add(active.rotationId);
  }
  for (const name of archiveNames) {
    if (!allowedArchive.has(name)) throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'archive history contains an orphan entry');
  }
  if (active) {
    const activeArchive = archivePaths(root, conversationId, active.rotationId);
    const claimPresent = archiveNames.includes(basename(activeArchive.claim));
    const rotationPresent = archiveNames.includes(active.rotationId);
    if (rotationPresent && !claimPresent) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'active archive container has no owning claim');
    }
    if (claimPresent) {
      const claim = strictReadFile(activeArchive.claim, MAX_MANIFEST_BYTES);
      const slot = rotationPresent ? lstatOrNull(activeArchive.slotClaim) : null;
      if (slot) {
        const slotRead = strictReadFile(activeArchive.slotClaim, MAX_MANIFEST_BYTES);
        if (
          claim.stat.nlink !== 2n ||
          slotRead.stat.nlink !== 2n ||
          !sameInode(claim.stat, slotRead.stat) ||
          !claim.bytes.equals(slotRead.bytes)
        ) {
          throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'active archive claim linkage is invalid');
        }
      } else if (claim.stat.nlink !== 1n) {
        throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'active archive claim has an unexplained hard link');
      }
    }
  }
  return { active, completed, stateNames, archiveNames, pendingTemps };
}

async function ensureArchiveSlot(archive, archiveClaim, onStage) {
  const claimRead = parseJsonFile(archive.claim);
  const rotationStat = lstatOrNull(archive.rotation);
  if (!rotationStat) {
    mkdirSync(archive.rotation, { mode: 0o700 });
    fsyncDirectory(archive.dir, 'archiveContainerCreated');
    await onStage?.('archiveContainerCreatedBeforeSlotClaim', {
      rotationId: archiveClaim.rotationId,
    });
  } else if (!rotationStat.isDirectory() || rotationStat.isSymbolicLink()) {
    throw fail('PI_PROJECT_SWITCH_ARCHIVE_CONFLICT', 'archive slot is unsafe');
  }
  const entries = readdirSync(archive.rotation).sort();
  if (entries.some((name) => name !== '.archive-slot-claim.json' && name !== 'payload')) {
    throw fail('PI_PROJECT_SWITCH_ARCHIVE_CONFLICT', 'archive slot contains a foreign entry');
  }
  let slotStat = lstatOrNull(archive.slotClaim);
  if (!slotStat) {
    // The external immutable claim owns recovery of mkdir-before-marker.
    linkSync(archive.claim, archive.slotClaim);
    await onStage?.('archiveSlotLinkedBeforeDirectoryFsync', {
      rotationId: archiveClaim.rotationId,
    });
    fsyncDirectory(archive.rotation, 'archiveSlotLinked');
    slotStat = lstatSync(archive.slotClaim, { bigint: true });
  }
  const externalStat = lstatSync(archive.claim, { bigint: true });
  if (!sameInode(slotStat, externalStat) || slotStat.nlink !== 2n || externalStat.nlink !== 2n || !claimRead.bytes.equals(canonicalBytes(archiveClaim))) {
    throw fail('PI_PROJECT_SWITCH_ARCHIVE_CONFLICT', 'archive slot ownership marker is invalid');
  }
}

async function retireActiveClaim(state, expectedBytes, onStage, details) {
  const active = strictReadFile(state.active, MAX_MANIFEST_BYTES);
  if (!active.bytes.equals(expectedBytes)) throw fail('PI_PROJECT_SWITCH_STATE_COLLISION', 'active claim changed before retirement');
  let retired = lstatOrNull(state.retired);
  if (!retired) {
    linkSync(state.active, state.retired);
    await onStage?.('retiredClaimLinkedBeforeDirectoryFsync', details);
    fsyncDirectory(state.dir, 'retiredClaimLinked');
    retired = lstatSync(state.retired, { bigint: true });
  }
  const activeNow = lstatSync(state.active, { bigint: true });
  if (!sameInode(activeNow, retired) || activeNow.nlink !== 2n || retired.nlink !== 2n) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'retired claim linkage is invalid');
  }
}

async function runArchive({ root, conversationId, expectedRuntimeSessionId, onStage, operationKey }) {
  const sourcePath = getSessionDir(conversationId);
  let sourceEntry = lstatOrNull(sourcePath);
  const initialAudit = auditDurableState(
    root,
    conversationId,
    expectedRuntimeSessionId === null ? null : operationKey,
  );

  if (expectedRuntimeSessionId === null) {
    if (sourceEntry || initialAudit.active || initialAudit.pendingTemps.length > 0) {
      throw fail('PI_PROJECT_SWITCH_NULL_STATE_CONFLICT', 'null runtime contradicts active persistence state');
    }
    // Completed families were structurally and cryptographically audited above.
    return { status: 'noPersistence', conversationId, expectedRuntimeSessionId: null };
  }

  const sourceParentIdentity = assertSourceParent(root);
  sourceEntry = lstatOrNull(sourcePath);

  if (!sourceEntry && !initialAudit.active) {
    const completed = initialAudit.completed.get(operationKey);
    if (!completed) throw fail('PI_PROJECT_SWITCH_PERSISTENCE_MISSING', 'expected Pi persistence is absent');
    validateCompletedFamily(root, conversationId, operationKey, { full: true });
    const finalAudit = auditDurableState(root, conversationId, operationKey);
    const family = finalAudit.completed.get(operationKey);
    if (finalAudit.active || finalAudit.pendingTemps.length > 0 || !family) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'completed project-switch state is not quiescent');
    }
    assertPinnedSourceAbsent(sourcePath, join(root, 'pi-sessions'), sourceParentIdentity);
    await snapshotExpected(conversationId, expectedRuntimeSessionId, family.prepared);
    await onStage?.('adoptedSnapshotCompleted', {
      operationKey,
      rotationId: family.prepared.rotationId,
    });
    assertPinnedSourceAbsent(sourcePath, join(root, 'pi-sessions'), sourceParentIdentity);
    return { status: 'adopted', receipt: Object.freeze(family.prepared) };
  }
  if (sourceEntry && (!sourceEntry.isDirectory() || sourceEntry.isSymbolicLink())) {
    throw fail('PI_PROJECT_SWITCH_PERSISTENCE_UNSAFE', 'Pi persistence source is unsafe');
  }

  const firstContext = await snapshotExpected(conversationId, expectedRuntimeSessionId);
  const firstSource = sourceEntry ? inventoryPersistence(sourcePath, conversationId, expectedRuntimeSessionId) : null;
  assertSourceParent(root, sourceParentIdentity);
  let active = initialAudit.active;
  let intent;
  let archiveClaim;
  let state;
  let archive;
  let recoveredRename = false;

  if (!active) {
    if (!firstSource) throw fail('PI_PROJECT_SWITCH_PERSISTENCE_MISSING', 'expected Pi persistence is absent');
    const rotationId = rotationIdFor(operationKey, firstContext, firstSource);
    active = {
      schema: SCHEMAS.active,
      version: VERSION,
      operationKey,
      rotationId,
      conversationId,
      expectedRuntimeSessionId,
    };
  }
  if (active.operationKey !== operationKey || active.expectedRuntimeSessionId !== expectedRuntimeSessionId) {
    throw fail('PI_PROJECT_SWITCH_STATE_COLLISION', 'active project-switch claim belongs to different input');
  }
  const parents = ensureDurableParents(root, conversationId);
  state = statePaths(root, conversationId, operationKey);
  archive = archivePaths(root, conversationId, active.rotationId);
  if (state.dir !== parents.stateDir || archive.dir !== parents.archiveDir) throw fail('PI_PROJECT_SWITCH_RACE', 'managed parent resolution changed');

  const activeBytes = canonicalBytes(active);
  await publishImmutable({ dir: state.dir, finalPath: state.active, value: active, artifact: 'activeClaim', onStage });
  await onStage?.('activeClaimDurable', { operationKey, rotationId: active.rotationId });

  const intentPathStat = lstatOrNull(state.intent);
  if (intentPathStat) {
    const persistedIntent = parseJsonFile(state.intent);
    intent = validateIntent(persistedIntent.value);
    if (intent.operationKey !== operationKey || intent.rotationId !== active.rotationId || !sameContext(intent, firstContext)) {
      throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'active intent contradicts current context');
    }
    if (firstSource && !sameIdentityValue(firstSource, intent.sourceIdentity)) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'Pi persistence changed since intent publication');
    }
  } else {
    if (!firstSource) throw fail('PI_PROJECT_SWITCH_PERSISTENCE_MISSING', 'source vanished before intent publication');
    intent = buildIntent(active, firstContext, firstSource);
  }
  const expectedIntent = buildIntent(active, firstContext, firstSource ?? intent.sourceIdentity);
  if (!canonicalBytes(intent).equals(canonicalBytes(expectedIntent))) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'active intent bytes are not deterministic');
  }
  if (rotationIdFor(operationKey, firstContext, intent.sourceIdentity) !== active.rotationId) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'active rotation identity is invalid');
  }
  await publishImmutable({ dir: state.dir, finalPath: state.intent, value: intent, artifact: 'intent', onStage });
  await onStage?.('intentDurable', { operationKey, rotationId: active.rotationId });

  archiveClaim = buildArchiveClaim(active, intent);
  await publishImmutable({ dir: archive.dir, finalPath: archive.claim, value: archiveClaim, artifact: 'archiveClaim', onStage });
  await ensureArchiveSlot(archive, archiveClaim, onStage);
  const archiveRotationIdentity = assertRealDirectory(archive.rotation, 'archive rotation');
  await onStage?.('archiveClaimContainerDurable', { operationKey, rotationId: active.rotationId });

  let sourceNow = lstatOrNull(sourcePath);
  let payloadNow = lstatOrNull(archive.payload);
  if (sourceNow && payloadNow) throw fail('PI_PROJECT_SWITCH_ARCHIVE_CONFLICT', 'source and archive payload both exist');
  if (!sourceNow && !payloadNow) throw fail('PI_PROJECT_SWITCH_ARCHIVE_CONFLICT', 'source and archive payload are both absent');

  if (sourceNow) {
    await snapshotExpected(conversationId, expectedRuntimeSessionId, intent);
    const finalSource = inventoryPersistence(sourcePath, conversationId, expectedRuntimeSessionId);
    assertSourceParent(root, sourceParentIdentity);
    if (!sameIdentityValue(finalSource, intent.sourceIdentity)) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'Pi persistence changed before archive rename');
    }
    await onStage?.('sourceFinallyAttested', { operationKey, rotationId: active.rotationId });
    try {
      await evictPiSessionForProjectSwitchArchive(conversationId, 'project_switch_archive');
    } catch (error) {
      throw fail('PI_PROJECT_SWITCH_IO_FAILED', 'Pi archive eviction did not complete', error);
    }
    disposeSession(conversationId);
    await onStage?.('cacheManagerDisposed', { operationKey, rotationId: active.rotationId });
    assertSourceParent(root, sourceParentIdentity);
    let afterDisposalSource;
    try {
      afterDisposalSource = inventoryPersistence(
        sourcePath,
        conversationId,
        expectedRuntimeSessionId,
      );
    } catch (error) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'Pi persistence changed after disposal', error);
    }
    if (!sameIdentityValue(afterDisposalSource, intent.sourceIdentity)) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'Pi persistence changed after disposal');
    }
    fsyncPersistence(sourcePath, afterDisposalSource);
    let immediatelyBeforeRename;
    try {
      immediatelyBeforeRename = inventoryPersistence(
        sourcePath,
        conversationId,
        expectedRuntimeSessionId,
      );
    } catch (error) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'Pi persistence changed immediately before rename', error);
    }
    if (!sameIdentityValue(immediatelyBeforeRename, intent.sourceIdentity)) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'Pi persistence changed immediately before rename');
    }
    if (!sameInode(assertRealDirectory(archive.rotation, 'archive rotation'), archiveRotationIdentity)) {
      throw fail('PI_PROJECT_SWITCH_RACE', 'archive rotation identity changed before rename');
    }
    sourceNow = lstatOrNull(sourcePath);
    payloadNow = lstatOrNull(archive.payload);
    if (!sourceNow || payloadNow) throw fail('PI_PROJECT_SWITCH_RACE', 'archive paths changed before rename');
    try {
      await onStage?.('renameAttempt', { operationKey, rotationId: active.rotationId });
      renameSync(sourcePath, archive.payload);
    } catch (error) {
      if (error?.code === 'EXDEV') throw fail('PI_PROJECT_SWITCH_CROSS_DEVICE', 'Pi archive requires a same-filesystem rename', error);
      throw error;
    }
    await onStage?.('renameCompletedBeforeParentFsync', { operationKey, rotationId: active.rotationId });
    // Destination durability first, followed by removal durability in the old
    // parent. Reopening payload proves the renamed directory remains usable.
    fsyncDirectory(archive.payload, 'postRenamePayload');
    fsyncDirectory(archive.rotation, 'postRenameArchiveRotation');
    assertSourceParent(root, sourceParentIdentity);
    fsyncDirectory(join(root, 'pi-sessions'), 'postRenameSourceParent');
  } else {
    recoveredRename = true;
    fsyncDirectory(archive.payload, 'adoptedPayload');
    fsyncDirectory(archive.rotation, 'adoptedArchiveRotation');
    assertSourceParent(root, sourceParentIdentity);
    fsyncDirectory(join(root, 'pi-sessions'), 'adoptedSourceParent');
  }

  if (lstatOrNull(sourcePath)) throw fail('PI_PROJECT_SWITCH_RACE', 'source persisted after archive rename');
  const archivedIdentity = inventoryPersistence(archive.payload, conversationId, expectedRuntimeSessionId);
  if (!sameIdentityValue(archivedIdentity, intent.sourceIdentity)) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'archived Pi persistence identity changed');
  }
  const prepared = buildPrepared(active, intent, archiveClaim, archivedIdentity);
  await onStage?.('archiveVerified', { operationKey, rotationId: active.rotationId });
  validatePostVerificationState(
    root,
    conversationId,
    active,
    expectedIntent,
    archiveClaim,
    archivedIdentity,
    {
      expectedPrepared: prepared,
      requirePrepared: false,
      sourcePath,
      sourceParentPath: join(root, 'pi-sessions'),
      sourceParentIdentity,
    },
  );
  await snapshotExpected(conversationId, expectedRuntimeSessionId, intent);
  await onStage?.('archiveSnapshotCompleted', { operationKey, rotationId: active.rotationId });
  assertPinnedSourceAbsent(sourcePath, join(root, 'pi-sessions'), sourceParentIdentity);

  const preparedAlready = Boolean(lstatOrNull(state.prepared));
  assertPinnedSourceAbsent(sourcePath, join(root, 'pi-sessions'), sourceParentIdentity);
  await publishImmutable({ dir: state.dir, finalPath: state.prepared, value: prepared, artifact: 'prepared', onStage });
  await onStage?.('preparedDurable', { operationKey, rotationId: active.rotationId });
  validatePostVerificationState(
    root,
    conversationId,
    active,
    expectedIntent,
    archiveClaim,
    archivedIdentity,
    {
      expectedPrepared: prepared,
      requirePrepared: true,
      sourcePath,
      sourceParentPath: join(root, 'pi-sessions'),
      sourceParentIdentity,
    },
  );

  assertPinnedSourceAbsent(sourcePath, join(root, 'pi-sessions'), sourceParentIdentity);
  await retireActiveClaim(state, activeBytes, onStage, {
    operationKey,
    rotationId: active.rotationId,
  });
  await onStage?.('retiredClaimLinked', { operationKey, rotationId: active.rotationId });
  validatePostVerificationState(
    root,
    conversationId,
    active,
    expectedIntent,
    archiveClaim,
    archivedIdentity,
    {
      expectedPrepared: prepared,
      requirePrepared: true,
      expectRetiredLink: true,
      sourcePath,
      sourceParentPath: join(root, 'pi-sessions'),
      sourceParentIdentity,
    },
  );
  assertPinnedSourceAbsent(sourcePath, join(root, 'pi-sessions'), sourceParentIdentity);
  const currentActive = lstatSync(state.active, { bigint: true });
  const retired = lstatSync(state.retired, { bigint: true });
  if (!sameInode(currentActive, retired)) throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'active claim changed before removal');
  unlinkSync(state.active);
  fsyncDirectory(state.dir, 'activeClaimRemoved');
  await onStage?.('activeClaimRemoved', { operationKey, rotationId: active.rotationId });
  assertPinnedSourceAbsent(sourcePath, join(root, 'pi-sessions'), sourceParentIdentity);
  validateCompletedFamily(root, conversationId, operationKey, { full: true });
  const finalAudit = auditDurableState(root, conversationId, operationKey);
  const finalFamily = finalAudit.completed.get(operationKey);
  if (finalAudit.active || finalAudit.pendingTemps.length > 0 || !finalFamily) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'completed project-switch state is not quiescent');
  }
  await snapshotExpected(conversationId, expectedRuntimeSessionId, finalFamily.prepared);
  await onStage?.('finalSnapshotCompleted', {
    operationKey,
    rotationId: finalFamily.prepared.rotationId,
  });
  assertPinnedSourceAbsent(sourcePath, join(root, 'pi-sessions'), sourceParentIdentity);
  return {
    status: recoveredRename || preparedAlready ? 'adopted' : 'archived',
    receipt: Object.freeze(finalFamily.prepared),
  };
}

function pendingProjectSwitch(message = 'project-switch adoption is pending') {
  return fail(PROJECT_SWITCH_PENDING, message);
}

function latestConsumeFamily(families) {
  return families.length > 0 ? families[families.length - 1] : null;
}

function readExactConsumeFamily(root, conversationId, operationKey, ordinal) {
  return readConsumeFamilies(root, conversationId, operationKey)
    .find((entry) => entry.ordinal === ordinal) ?? null;
}

function currentPreparedTuple(snapshot) {
  const tuple = contextTuple(snapshot);
  assertContextTuple(tuple);
  return tuple;
}

function assertPreparedSnapshotMatches(prepared, snapshot, expectedSeedPayload = null) {
  const tuple = currentPreparedTuple(snapshot);
  if (!sameContext(tuple, prepared)) {
    throw fail('PI_PROJECT_SWITCH_CONTEXT_INVALID', 'canonical Pi context changed before consume');
  }
  if (
    snapshot.seedPayloadSha256 !== prepared.seedPayloadSha256 ||
    snapshot.turnsSha256 !== prepared.turnsSha256
  ) {
    throw fail('PI_PROJECT_SWITCH_CONTEXT_INVALID', 'canonical Pi context hashes changed before consume');
  }
  if (expectedSeedPayload !== null && snapshot.seedPayload !== expectedSeedPayload) {
    throw fail('PI_PROJECT_SWITCH_CONTEXT_INVALID', 'seed renderer bytes changed before consume');
  }
}

function buildConsumeAcceptanceHandlers({
  root,
  conversationId,
  prepared,
  ordinal,
  expectedSeedPayload = null,
  requireCurrentOwner = false,
} = {}) {
  let preflightAccepted = false;
  let promptResolvedLocally = false;
  let consumedLocally = false;
  let releasedLocally = false;
  const consumeDir = consumePaths(root, conversationId).dir;
  const readFamily = () =>
    readExactConsumeFamily(root, conversationId, prepared.operationKey, ordinal);
  const resolveValidatedFamily = () => {
    const liveSnapshot = snapshotPiConversationContextSync(conversationId, {
      expectedRuntimeSessionId: prepared.expectedRuntimeSessionId,
    });
    assertPreparedSnapshotMatches(prepared, liveSnapshot, expectedSeedPayload);
    const family = readFamily();
    if (!family?.attempt) {
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'project-switch consume family disappeared before acceptance',
      );
    }
    const sessionFilePath = consumeSessionFilePath(
      conversationId,
      family.attempt.sessionFilename,
      family.attempt.adoptedRuntimeSessionId,
    );
    if (!sessionFilePath) {
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'adopted session header is unavailable',
      );
    }
    if (!family.claim) {
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'project-switch consume claim disappeared before acceptance',
      );
    }
    if (
      requireCurrentOwner &&
      classifyConsumeOwnerState(family.claim.owner) === 'foreign-live'
    ) {
      throw pendingProjectSwitch('project-switch consume claim changed ownership');
    }
    return { family, sessionFilePath };
  };
  const releaseBeforeAcceptance = (reason = 'preflight_cancelled') => {
    if (promptResolvedLocally || releasedLocally || consumedLocally) {
      return promptResolvedLocally || consumedLocally;
    }
    const family = readFamily();
    if (!family?.attempt) {
      return false;
    }
    if (
      requireCurrentOwner &&
      !sameConsumeOwner(family.attempt.owner, currentConsumeOwner())
    ) {
      if (family.consumed) {
        consumedLocally = true;
        return true;
      }
      return false;
    }
    const release = releaseConsumeFamily(root, conversationId, family, reason);
    if (release?.terminal === 'consumed') {
      consumedLocally = true;
      return true;
    }
    if (release?.terminal === 'released') {
      releasedLocally = true;
    }
    return false;
  };
  const preflightResult = (accept) => {
    if (accept === true) {
      resolveValidatedFamily();
      preflightAccepted = true;
      return true;
    }
    return releaseBeforeAcceptance('preflight_cancelled');
  };
  const promptResolved = () => {
    if (promptResolvedLocally || consumedLocally) {
      return true;
    }
    if (!preflightAccepted) {
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'project-switch prompt resolved before preflight acceptance',
      );
    }
    promptResolvedLocally = true;
    const { family } = resolveValidatedFamily();
    try {
      publishImmutableSync({
        dir: consumeDir,
        finalPath: consumePaths(
          root,
          conversationId,
          prepared.operationKey,
          ordinal,
        ).consumed,
        value: buildConsumeConsumed(family.claim),
        artifact: 'consumed',
      });
    } catch (error) {
      try {
        const exactFamily = readFamily();
        if (exactFamily?.consumed) {
          consumedLocally = true;
        }
      } catch {}
      throw error;
    }
    consumedLocally = true;
    return true;
  };
  return {
    releaseBeforeAcceptance,
    preflightResult,
    promptResolved,
  };
}

function releaseConsumeFamily(root, conversationId, family, reason) {
  if (!family?.attempt) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'consume release requires an attempt');
  }
  const exactFamily = readExactConsumeFamily(
    root,
    conversationId,
    family.attempt.operationKey,
    family.attempt.attemptOrdinal,
  );
  if (!exactFamily?.attempt) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      'consume release family disappeared before validation',
    );
  }
  if (exactFamily.consumed) {
    return { terminal: 'consumed', family: exactFamily };
  }
  if (exactFamily.released) {
    return {
      terminal: 'released',
      family: exactFamily,
      released: exactFamily.released,
    };
  }
  const consumeDir = consumePaths(root, conversationId).dir;
  const paths = consumePaths(
    root,
    conversationId,
    exactFamily.attempt.operationKey,
    exactFamily.attempt.attemptOrdinal,
  );
  const payloadState = inspectConsumeSessionPayloadState(conversationId, exactFamily.attempt);
  if (payloadState.kind === 'nonHeader') {
    const claim = exactFamily.claim ?? promoteAttemptToClaim(root, conversationId, exactFamily);
    publishImmutableSync({
      dir: consumePaths(root, conversationId).dir,
      finalPath: consumePaths(
        root,
        conversationId,
        exactFamily.attempt.operationKey,
        exactFamily.attempt.attemptOrdinal,
      ).consumed,
      value: buildConsumeConsumed(claim),
      artifact: 'consumed',
    });
    return { terminal: 'consumed', family: exactFamily };
  }
  if (payloadState.kind === 'headerOnly') {
    unlinkSync(payloadState.sessionPath);
    fsyncDirectory(getSessionDir(conversationId), 'consumeAttemptSessionRemoved');
  }
  const released = buildConsumeReleased(exactFamily.attempt, exactFamily.claim, reason);
  publishImmutableSync({
    dir: consumeDir,
    finalPath: paths.released,
    value: released,
    artifact: 'released',
  });
  return { terminal: 'released', family: exactFamily, released };
}

function selectPendingPrepared(root, conversationId) {
  const audit = auditDurableState(root, conversationId);
  if (audit.active) {
    throw pendingProjectSwitch('project-switch archive is still active');
  }
  const pending = [];
  for (const family of audit.completed.values()) {
    const consumeFamilies = readConsumeFamilies(root, conversationId, family.prepared.operationKey);
    const latest = latestConsumeFamily(consumeFamilies);
    if (!latest?.consumed) {
      pending.push({ prepared: family.prepared, consumeFamilies });
    }
  }
  if (pending.length > 1) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      'multiple pending project-switch prepared receipts exist',
    );
  }
  return pending[0] ?? null;
}

function maybeResumeConsumeFamily(
  root,
  conversationId,
  prepared,
  family,
  incomingRuntimeSessionId,
) {
  if (!family?.attempt) return null;
  if (family.attempt.adoptedRuntimeSessionId !== incomingRuntimeSessionId) {
    return null;
  }
  const canonicalTransitionApplied =
    prepared &&
    hasCanonicalTransitionApplied(prepared, incomingRuntimeSessionId, conversationId);
  const state = classifyConsumeOwnerState(family.attempt.owner);
  if (family.released) {
    finalizeReleasedCleanup(root, conversationId, family);
    return null;
  }
  const sessionFilePath = consumeSessionFilePath(
    conversationId,
    family.attempt.sessionFilename,
    family.attempt.adoptedRuntimeSessionId,
  );
  if (!sessionFilePath) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      'project-switch consumed session header is unavailable',
    );
  }
  if (family.consumed) {
    return {
      status: 'resume',
      adoptedRuntimeSessionId: family.attempt.adoptedRuntimeSessionId,
      seedPayload: null,
      releaseBeforeAcceptance: () => false,
      preflightResult: null,
      promptResolved: () => true,
      canonicalTransition: canonicalTransitionApplied
        ? null
        : canonicalTransitionReceipt(
            prepared,
            family.attempt.adoptedRuntimeSessionId,
          ),
      sessionFilePath,
    };
  }
  if (canonicalTransitionApplied) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      'canonical transition advanced without a consumed project-switch family',
    );
  }
  if (state === 'foreign-live') {
    throw pendingProjectSwitch('project-switch adoption is owned by another live process');
  }
  if (!family.claim) {
    family.claim = promoteAttemptToClaim(root, conversationId, family);
  }
  const acceptance = buildConsumeAcceptanceHandlers({
    root,
    conversationId,
    prepared,
    ordinal: family.attempt.attemptOrdinal,
    requireCurrentOwner: false,
  });
  return {
    status: 'resume',
    adoptedRuntimeSessionId: family.attempt.adoptedRuntimeSessionId,
    seedPayload: null,
    releaseBeforeAcceptance: acceptance.releaseBeforeAcceptance,
    preflightResult: acceptance.preflightResult,
    promptResolved: acceptance.promptResolved,
    canonicalTransition: canonicalTransitionReceipt(
      prepared,
      family.attempt.adoptedRuntimeSessionId,
    ),
    sessionFilePath,
  };
}

function maybeResumeExactLiveNonHeaderFamily(root, conversationId, prepared, family) {
  if (!family?.attempt) return null;
  const payloadState = inspectConsumeSessionPayloadState(conversationId, family.attempt);
  if (payloadState.kind !== 'nonHeader') {
    return null;
  }
  const release = releaseConsumeFamily(
    root,
    conversationId,
    family,
    'exact_live_nonheader_consumed',
  );
  if (release?.terminal !== 'consumed') {
    return null;
  }
  const latest = latestConsumeFamily(
    readConsumeFamilies(root, conversationId, prepared.operationKey),
  );
  return Object.freeze(
    maybeResumeConsumeFamily(
      root,
      conversationId,
      prepared,
      latest,
      latest?.attempt?.adoptedRuntimeSessionId ?? null,
    ),
  );
}

function assertAuthenticatedAdoptedTransitionProof(
  prepared,
  adoptedRuntimeSessionId,
  conversationId,
) {
  const adoptedSnapshot = snapshotPiConversationContextSync(conversationId, {
    expectedRuntimeSessionId: adoptedRuntimeSessionId,
  });
  const proof = adoptedSnapshot.latestProjectSwitchTransition;
  if (!proof) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      'adopted runtime context is missing its persisted project-switch transition proof',
    );
  }
  assertCanonicalTransitionProof(proof);
  if (
    proof.operationKey !== prepared.operationKey ||
    proof.expectedRuntimeSessionId !== prepared.expectedRuntimeSessionId ||
    proof.adoptedRuntimeSessionId !== adoptedRuntimeSessionId ||
    proof.preparedTurnCount !== prepared.turnCount ||
    proof.preparedTurnsSha256 !== prepared.turnsSha256 ||
    proof.preparedSeedPayloadSha256 !== prepared.seedPayloadSha256 ||
    proof.resultingRuntimeSessionId !== adoptedRuntimeSessionId ||
    proof.transitionRequestId !== proof.resultingCommittedRequest.requestId ||
    proof.transitionPairSha256 !== proof.resultingCommittedRequest.pairSha256
  ) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      'adopted runtime context transition proof does not match the prepared receipt',
    );
  }
}

function canonicalTransitionReceipt(prepared, adoptedRuntimeSessionId) {
  return {
    schema: CANONICAL_TRANSITION_INPUT_SCHEMA,
    version: CANONICAL_TRANSITION_VERSION,
    operationKey: prepared.operationKey,
    expectedRuntimeSessionId: prepared.expectedRuntimeSessionId,
    adoptedRuntimeSessionId,
    turnCount: prepared.turnCount,
    turnsSha256: prepared.turnsSha256,
    seedPayloadSha256: prepared.seedPayloadSha256,
  };
}

function canonicalTransitionProofHash(proof) {
  return sha256(JSON.stringify({
    schema: proof.schema,
    version: proof.version,
    operationKey: proof.operationKey,
    expectedRuntimeSessionId: proof.expectedRuntimeSessionId,
    adoptedRuntimeSessionId: proof.adoptedRuntimeSessionId,
    preparedTurnCount: proof.preparedTurnCount,
    preparedTurnsSha256: proof.preparedTurnsSha256,
    preparedSeedPayloadSha256: proof.preparedSeedPayloadSha256,
    transitionRequestId: proof.transitionRequestId,
    transitionPairSha256: proof.transitionPairSha256,
    resultingRuntimeSessionId: proof.resultingRuntimeSessionId,
    resultingCommittedRequest: proof.resultingCommittedRequest,
  }));
}

function assertCanonicalTransitionProof(proof) {
  if (
    !exactKeys(proof, CANONICAL_TRANSITION_RECEIPT_KEYS) ||
    proof.schema !== CANONICAL_TRANSITION_RECEIPT_SCHEMA ||
    proof.version !== CANONICAL_TRANSITION_VERSION ||
    !SHA256.test(proof.operationKey ?? '') ||
    !assertBoundedString(proof.expectedRuntimeSessionId, MAX_RUNTIME_ID_BYTES) ||
    !assertBoundedString(proof.adoptedRuntimeSessionId, MAX_RUNTIME_ID_BYTES) ||
    !Number.isSafeInteger(proof.preparedTurnCount) ||
    proof.preparedTurnCount < 1 ||
    proof.preparedTurnCount > 40 ||
    !SHA256.test(proof.preparedTurnsSha256 ?? '') ||
    !SHA256.test(proof.preparedSeedPayloadSha256 ?? '') ||
    !assertBoundedString(proof.transitionRequestId, MAX_HEADER_ID_BYTES) ||
    !SHA256.test(proof.transitionPairSha256 ?? '') ||
    !assertBoundedString(proof.resultingRuntimeSessionId, MAX_RUNTIME_ID_BYTES) ||
    !exactKeys(proof.resultingCommittedRequest, CANONICAL_TRANSITION_RESULTING_REQUEST_KEYS) ||
    !assertBoundedString(proof.resultingCommittedRequest.requestId, MAX_HEADER_ID_BYTES) ||
    !SHA256.test(proof.resultingCommittedRequest.pairSha256 ?? '') ||
    !SHA256.test(proof.receiptSha256 ?? '') ||
    proof.expectedRuntimeSessionId === proof.adoptedRuntimeSessionId ||
    proof.adoptedRuntimeSessionId !== proof.resultingRuntimeSessionId ||
    proof.transitionRequestId !== proof.resultingCommittedRequest.requestId ||
    proof.transitionPairSha256 !== proof.resultingCommittedRequest.pairSha256 ||
    canonicalTransitionProofHash(proof) !== proof.receiptSha256
  ) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      'adopted runtime project-switch transition proof is malformed',
    );
  }
}

function isContextAbsentOrWrongRuntime(error) {
  const message = String(error?.message ?? '');
  return (
    message.startsWith('PI_CONTEXT_MISSING:') ||
    message.includes('expected runtime session id does not match')
  );
}

function hasCanonicalTransitionApplied(prepared, adoptedRuntimeSessionId, conversationId) {
  try {
    snapshotPiConversationContextSync(conversationId, {
      expectedRuntimeSessionId: prepared.expectedRuntimeSessionId,
    });
    return false;
  } catch {
    try {
      assertAuthenticatedAdoptedTransitionProof(
        prepared,
        adoptedRuntimeSessionId,
        conversationId,
      );
      return true;
    } catch (error) {
      if (error instanceof PiProjectSwitchStateError) {
        throw error;
      }
      if (!isContextAbsentOrWrongRuntime(error)) {
        throw fail(
          'PI_PROJECT_SWITCH_STATE_CORRUPT',
          'adopted runtime context is malformed during canonical transition proof',
          error,
        );
      }
      return false;
    }
  }
}

function classifyCanonicalConsumedFamilyState(prepared, family, conversationId) {
  if (!family?.attempt || !family.consumed) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      'completed project-switch family is missing its consumed terminal',
    );
  }
  try {
    const expectedSnapshot = snapshotPiConversationContextSync(conversationId, {
      expectedRuntimeSessionId: prepared.expectedRuntimeSessionId,
    });
    assertPreparedSnapshotMatches(prepared, expectedSnapshot);
    return 'expected-old';
  } catch (expectedError) {
    if (expectedError instanceof PiProjectSwitchStateError) {
      throw expectedError;
    }
    if (!isContextAbsentOrWrongRuntime(expectedError)) {
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'expected runtime context is malformed during consumed-family classification',
        expectedError,
      );
    }
  }

  try {
    assertAuthenticatedAdoptedTransitionProof(
      prepared,
      family.attempt.adoptedRuntimeSessionId,
      conversationId,
    );
    return 'authenticated-adopted';
  } catch (adoptedError) {
    if (adoptedError instanceof PiProjectSwitchStateError) {
      throw adoptedError;
    }
    if (!isContextAbsentOrWrongRuntime(adoptedError)) {
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'adopted runtime context is malformed during consumed-family classification',
        adoptedError,
      );
    }
  }

  return 'unrelated';
}

function selectCanonicalConsumedFamily(root, conversationId, audit) {
  const candidates = [];
  for (const family of audit.completed.values()) {
    const consumeFamilies = readConsumeFamilies(
      root,
      conversationId,
      family.prepared.operationKey,
    );
    const latest = latestConsumeFamily(consumeFamilies);
    if (!latest?.consumed) {
      continue;
    }
    const classification = classifyCanonicalConsumedFamilyState(
      family.prepared,
      latest,
      conversationId,
    );
    if (classification === 'unrelated') {
      continue;
    }
    candidates.push({
      prepared: family.prepared,
      consumeFamily: latest,
      classification,
    });
  }
  if (candidates.length === 0) {
    return null;
  }
  if (candidates.length > 1) {
    throw fail(
      'PI_PROJECT_SWITCH_STATE_CORRUPT',
      'canonical project-switch evidence is ambiguous across completed families',
    );
  }
  return candidates[0];
}

export async function consumePiProjectSwitchPreparedReceipt({
  conversationId,
  incomingRuntimeSessionId = null,
  effectiveCwd = null,
} = {}) {
  if (!SAFE_ID.test(conversationId ?? '')) {
    throw new TypeError('consumePiProjectSwitchPreparedReceipt requires a safe conversationId');
  }
  if (
    incomingRuntimeSessionId !== null &&
    !assertBoundedString(incomingRuntimeSessionId, MAX_RUNTIME_ID_BYTES)
  ) {
    throw new TypeError('consumePiProjectSwitchPreparedReceipt runtime id is invalid');
  }
  if (typeof effectiveCwd !== 'string' || effectiveCwd.length === 0) {
    throw new TypeError('consumePiProjectSwitchPreparedReceipt requires an effectiveCwd');
  }
  const resolvedEffectiveCwd = resolve(effectiveCwd);

  const root = appRoot();
  const audit = auditDurableState(root, conversationId);

  const pendingPrepared = selectPendingPrepared(root, conversationId);
  if (pendingPrepared) {
    const pendingFamilies = readConsumeFamilies(
      root,
      conversationId,
      pendingPrepared.prepared.operationKey,
    );
    const pendingLatest = latestConsumeFamily(pendingFamilies);
    if (incomingRuntimeSessionId !== null) {
      if (incomingRuntimeSessionId === pendingPrepared.prepared.expectedRuntimeSessionId) {
        throw pendingProjectSwitch('project-switch adoption has not been consumed yet');
      }
      const resumed = maybeResumeConsumeFamily(
        root,
        conversationId,
        pendingPrepared.prepared,
        pendingLatest,
        incomingRuntimeSessionId,
      );
      if (resumed) {
        return Object.freeze(resumed);
      }
      throw fail(
        'PI_PROJECT_SWITCH_RUNTIME_MISMATCH',
        'runtime session id does not match the pending project-switch receipt',
      );
    }
  } else if (incomingRuntimeSessionId !== null) {
    const canonicalCurrent = selectCanonicalConsumedFamily(
      root,
      conversationId,
      audit,
    );
    if (canonicalCurrent) {
      const resumed = maybeResumeConsumeFamily(
        root,
        conversationId,
        canonicalCurrent.prepared,
        canonicalCurrent.consumeFamily,
        incomingRuntimeSessionId,
      );
      if (resumed) {
        return Object.freeze(resumed);
      }
    }
    const matchesHistorical = [...audit.completed.values()].some((family) => {
      const consumeFamilies = readConsumeFamilies(
        root,
        conversationId,
        family.prepared.operationKey,
      );
      const latest = latestConsumeFamily(consumeFamilies);
      return (
        family.prepared.expectedRuntimeSessionId === incomingRuntimeSessionId ||
        latest?.attempt?.adoptedRuntimeSessionId === incomingRuntimeSessionId
      );
    });
    if (matchesHistorical) {
      throw fail(
        'PI_PROJECT_SWITCH_RUNTIME_MISMATCH',
        'runtime session id refers to a non-current project-switch receipt',
      );
    }
    return { status: 'none' };
  } else {
    if (audit.completed.size === 0) {
      return { status: 'none' };
    }
    const canonicalCurrent = selectCanonicalConsumedFamily(
      root,
      conversationId,
      audit,
    );
    if (!canonicalCurrent) {
      throw fail(
        'PI_PROJECT_SWITCH_STATE_CORRUPT',
        'canonical project-switch evidence is missing for completed families',
      );
    }
    return Object.freeze(
      maybeResumeConsumeFamily(
        root,
        conversationId,
        canonicalCurrent.prepared,
        canonicalCurrent.consumeFamily,
        canonicalCurrent.consumeFamily.attempt.adoptedRuntimeSessionId,
      ),
    );
  }

  const { prepared } = pendingPrepared;
  const consumeFamilies = readConsumeFamilies(root, conversationId, prepared.operationKey);
  let latest = latestConsumeFamily(consumeFamilies);

  if (latest?.released) {
    finalizeReleasedCleanup(root, conversationId, latest);
  } else if (latest?.consumed) {
    throw pendingProjectSwitch('project-switch adoption already consumed and awaiting runtime stamp');
  } else if (latest?.claim) {
    const state = await settleConsumeOwnerState(latest.claim.owner);
    if (state === 'exact-live') {
      const exactLiveResume = maybeResumeExactLiveNonHeaderFamily(
        root,
        conversationId,
        prepared,
        latest,
      );
      if (exactLiveResume) {
        return exactLiveResume;
      }
    }
    if (state !== 'dead') {
      throw pendingProjectSwitch('project-switch adoption is already claimed');
    }
    const release = releaseConsumeFamily(root, conversationId, latest, 'stale_claim_released');
    if (release?.terminal === 'consumed') {
      latest = latestConsumeFamily(
        readConsumeFamilies(root, conversationId, prepared.operationKey),
      );
      return Object.freeze(
        maybeResumeConsumeFamily(
          root,
          conversationId,
          prepared,
          latest,
          latest?.attempt?.adoptedRuntimeSessionId ?? null,
        ),
      );
    }
  } else if (latest?.attempt) {
    const state = await settleConsumeOwnerState(latest.attempt.owner);
    if (state === 'exact-live') {
      const exactLiveResume = maybeResumeExactLiveNonHeaderFamily(
        root,
        conversationId,
        prepared,
        latest,
      );
      if (exactLiveResume) {
        return exactLiveResume;
      }
    }
    if (state !== 'dead') {
      throw pendingProjectSwitch('project-switch adoption attempt is already active');
    }
    const release = releaseConsumeFamily(root, conversationId, latest, 'stale_attempt_released');
    if (release?.terminal === 'consumed') {
      latest = latestConsumeFamily(
        readConsumeFamilies(root, conversationId, prepared.operationKey),
      );
      return Object.freeze(
        maybeResumeConsumeFamily(
          root,
          conversationId,
          prepared,
          latest,
          latest?.attempt?.adoptedRuntimeSessionId ?? null,
        ),
      );
    }
  }

  const nextFamilies = readConsumeFamilies(root, conversationId, prepared.operationKey);
  const nextLatest = latestConsumeFamily(nextFamilies);
  const nextOrdinal = nextLatest ? nextLatest.ordinal + 1 : 1;
  if (nextOrdinal > MAX_CONSUME_RECORDS) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'project-switch consume attempts exceeded their bound');
  }

  const snapshot = await snapshotPiConversationContext(conversationId, {
    expectedRuntimeSessionId: prepared.expectedRuntimeSessionId,
  });
  assertPreparedSnapshotMatches(prepared, snapshot);

  const adoptedRuntimeSessionId = randomUUID();
  const headerTimestamp = new Date().toISOString();
  const sessionFilename = consumeSessionFilename(
    headerTimestamp,
    adoptedRuntimeSessionId,
  );
  const attempt = buildConsumeAttempt(
    prepared,
    nextOrdinal,
    adoptedRuntimeSessionId,
    sessionFilename,
    resolvedEffectiveCwd,
    headerTimestamp,
  );
  const consumeDir = consumePaths(root, conversationId).dir;
  mkdirSync(consumeDir, { recursive: true });
  await publishImmutable({
    dir: consumeDir,
    finalPath: consumePaths(root, conversationId, prepared.operationKey, nextOrdinal).attempt,
    value: attempt,
    artifact: 'attempt',
  });
  const sessionFilePath = materializeAdoptedSessionHeader(conversationId, {
    runtimeSessionId: adoptedRuntimeSessionId,
    cwd: resolvedEffectiveCwd,
    timestamp: headerTimestamp,
  });
  if (basename(sessionFilePath) !== sessionFilename) {
    throw fail('PI_PROJECT_SWITCH_STATE_CORRUPT', 'consume session header path is inconsistent');
  }
  const headerRecord = inspectConsumeSessionHeader(conversationId, attempt);
  const claim = buildConsumeClaim(attempt, headerRecord);
  await publishImmutable({
    dir: consumeDir,
    finalPath: consumePaths(root, conversationId, prepared.operationKey, nextOrdinal).claim,
    value: claim,
    artifact: 'claim',
  });

  const acceptance = buildConsumeAcceptanceHandlers({
    root,
    conversationId,
    prepared,
    ordinal: nextOrdinal,
    expectedSeedPayload: snapshot.seedPayload,
    requireCurrentOwner: true,
  });

  return Object.freeze({
    status: 'seed',
    adoptedRuntimeSessionId,
    seedPayload: snapshot.seedPayload,
    sessionFilePath,
    releaseBeforeAcceptance: acceptance.releaseBeforeAcceptance,
    canonicalTransition: canonicalTransitionReceipt(prepared, adoptedRuntimeSessionId),
    preflightResult: acceptance.preflightResult,
    promptResolved: acceptance.promptResolved,
  });
}

/**
 * Strictly archive one conversation's active Pi persistence for a project
 * switch. Task 8C must additionally hold the Rust query lease.
 */
export async function archivePiProjectSwitchPersistence(input) {
  const normalized = validateInput(input);
  return withPiConversationLocks([normalized.conversationId], async () => {
    const root = appRoot();
    const operationKey = operationKeyFor(
      normalized.conversationId,
      normalized.expectedRuntimeSessionId,
    );
    let release;
    try {
      release = await acquireProcessLock(
        root,
        normalized.conversationId,
        operationKey,
        normalized.onStage,
      );
    } catch (error) {
      throw wrapProcessLockIo(error);
    }
    let primaryError = null;
    let result;
    try {
      result = await runArchive({ ...normalized, root, operationKey });
    } catch (error) {
      primaryError = error instanceof PiProjectSwitchStateError || /^crash:/.test(error?.message ?? '')
        ? error
        : wrapIo(error);
    }
    try {
      release();
    } catch (error) {
      if (!primaryError) {
        primaryError = wrapProcessLockIo(error);
      }
    }
    if (primaryError) throw primaryError;
    return result;
  });
}
