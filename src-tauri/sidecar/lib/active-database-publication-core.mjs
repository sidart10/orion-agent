// Spec 9 Ticket 3A: side-effect-free publication controller core.
// This source is deliberately outside src-tauri/sidecar so Tauri cannot bundle it.
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isPromise } from 'node:util/types';

const ACTIVE_DATABASE_AUTHORITY_KEYS = Object.freeze([
  'schemaVersion',
  'databasePath',
  'fileIdentity',
  'databaseInstanceId',
]);
const FILE_IDENTITY_KEYS = Object.freeze(['kind', 'dev', 'ino']);
const PROFILE_DATABASE_PUBLICATION_KEYS = Object.freeze([
  'schemaVersion',
  'profileGeneration',
  'authority',
]);
const DECIMAL_STRING = /^(0|[1-9][0-9]*)$/;
const LOWER_HEX_64 = /^[a-f0-9]{64}$/;
const U64_MAX = 18_446_744_073_709_551_615n;
const MAX_SAFE_PROCESS_GENERATION = 9_007_199_254_740_991;
const ACTIVE_DATABASE_AUTHORITY_UNAVAILABLE_CODE = 'ACTIVE_DATABASE_AUTHORITY_UNAVAILABLE';
const ACTIVE_DATABASE_AUTHORITY_INVALID_CODE = 'ACTIVE_DATABASE_AUTHORITY_INVALID';
const ACTIVE_DATABASE_PUBLICATION_INVALID_CODE = 'ACTIVE_DATABASE_PUBLICATION_INVALID';
const ACTIVE_DATABASE_PUBLICATION_CONFLICT_CODE = 'ACTIVE_DATABASE_PUBLICATION_CONFLICT';
const ACTIVE_DATABASE_PUBLICATION_STALE_CODE = 'ACTIVE_DATABASE_PUBLICATION_STALE';
const ACTIVE_DATABASE_PUBLICATION_RESTART_REQUIRED_CODE =
  'ACTIVE_DATABASE_PUBLICATION_RESTART_REQUIRED';
const ACTIVE_DATABASE_AUTHORITY_PROCESS_GENERATION_MISMATCH_CODE =
  'ACTIVE_DATABASE_AUTHORITY_PROCESS_GENERATION_MISMATCH';
const ACTIVE_DATABASE_AUTHORITY_REVOKED_CODE = 'ACTIVE_DATABASE_AUTHORITY_REVOKED';
const ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED_CODE = 'ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED';
const ACTIVE_DATABASE_OPEN_FAILED_CODE = 'ACTIVE_DATABASE_OPEN_FAILED';
const ACTIVE_DATABASE_ERROR_MESSAGES = Object.freeze({
  [ACTIVE_DATABASE_AUTHORITY_UNAVAILABLE_CODE]: 'Active database authority is unavailable',
  [ACTIVE_DATABASE_AUTHORITY_INVALID_CODE]: 'Active database authority is invalid',
  [ACTIVE_DATABASE_PUBLICATION_INVALID_CODE]: 'Active database publication is invalid',
  [ACTIVE_DATABASE_PUBLICATION_CONFLICT_CODE]: 'Active database publication conflicts',
  [ACTIVE_DATABASE_PUBLICATION_STALE_CODE]: 'Active database publication is stale',
  [ACTIVE_DATABASE_PUBLICATION_RESTART_REQUIRED_CODE]: 'Active database restart is required',
  [ACTIVE_DATABASE_AUTHORITY_PROCESS_GENERATION_MISMATCH_CODE]:
    'Active database process generation does not match',
  [ACTIVE_DATABASE_AUTHORITY_REVOKED_CODE]: 'Active database authority is revoked',
  [ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED_CODE]: 'Active database authority revocation failed',
  [ACTIVE_DATABASE_OPEN_FAILED_CODE]: 'Active database verification failed',
});
const require_ = createRequire(import.meta.url);
const IntrinsicPromise = Promise;
const intrinsicPromiseThen = Promise.prototype.then;
const reflectApply = Reflect.apply;
let cachedDatabaseSync = null;

function getDatabaseSync() {
  cachedDatabaseSync ??= require_('node:sqlite').DatabaseSync;
  return cachedDatabaseSync;
}

class ActiveDatabaseAuthorityError extends Error {
  constructor(code) {
    const safeCode = Object.hasOwn(ACTIVE_DATABASE_ERROR_MESSAGES, code)
      ? code
      : ACTIVE_DATABASE_OPEN_FAILED_CODE;
    super(ACTIVE_DATABASE_ERROR_MESSAGES[safeCode]);
    this.name = 'ActiveDatabaseAuthorityError';
    Object.defineProperties(this, {
      code: {
        value: safeCode,
        enumerable: true,
        writable: false,
        configurable: false,
      },
      recoverable: {
        value: false,
        enumerable: true,
        writable: false,
        configurable: false,
      },
    });
  }
}

function fail(code) {
  return new ActiveDatabaseAuthorityError(code);
}

function raise(code) {
  throw fail(code);
}

function isDataDescriptor(descriptor) {
  return (
    !!descriptor &&
    Object.prototype.hasOwnProperty.call(descriptor, 'value') &&
    typeof descriptor.get !== 'function' &&
    typeof descriptor.set !== 'function' &&
    descriptor.enumerable === true
  );
}

function assertExactPlainObject(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    raise(ACTIVE_DATABASE_AUTHORITY_INVALID_CODE, 'Active database authority is invalid');
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype) {
    raise(ACTIVE_DATABASE_AUTHORITY_INVALID_CODE, 'Active database authority is invalid');
  }
  const ownKeys = Reflect.ownKeys(value);
  if (
    ownKeys.length !== keys.length ||
    ownKeys.some((key) => typeof key !== 'string') ||
    keys.some((key) => !ownKeys.includes(key))
  ) {
    raise(ACTIVE_DATABASE_AUTHORITY_INVALID_CODE, 'Active database authority is invalid');
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  for (const key of keys) {
    if (!isDataDescriptor(descriptors[key])) {
      raise(ACTIVE_DATABASE_AUTHORITY_INVALID_CODE, 'Active database authority is invalid');
    }
  }
  return descriptors;
}

function assertAbsolutePath(value) {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.includes('\0') ||
    !path.isAbsolute(value)
  ) {
    raise(ACTIVE_DATABASE_AUTHORITY_INVALID_CODE, 'Active database authority is invalid');
  }
  return value;
}

function assertCanonicalUnsignedDecimalString(value) {
  if (typeof value !== 'string' || !DECIMAL_STRING.test(value)) {
    raise(ACTIVE_DATABASE_AUTHORITY_INVALID_CODE, 'Active database authority is invalid');
  }
  let normalized;
  try {
    normalized = BigInt(value).toString();
  } catch {
    raise(ACTIVE_DATABASE_AUTHORITY_INVALID_CODE, 'Active database authority is invalid');
  }
  if (normalized !== value) {
    raise(ACTIVE_DATABASE_AUTHORITY_INVALID_CODE, 'Active database authority is invalid');
  }
  return value;
}

function normalizeFileIdentity(raw) {
  const descriptors = assertExactPlainObject(raw, FILE_IDENTITY_KEYS);
  if (descriptors.kind.value !== 'node-stat-v1') {
    raise(ACTIVE_DATABASE_AUTHORITY_INVALID_CODE, 'Active database authority is invalid');
  }
  return Object.freeze({
    kind: 'node-stat-v1',
    dev: assertCanonicalUnsignedDecimalString(descriptors.dev.value),
    ino: assertCanonicalUnsignedDecimalString(descriptors.ino.value),
  });
}

function normalizeActiveDatabaseAuthority(rawAuthority) {
  if (rawAuthority === undefined || rawAuthority === null) {
    raise(ACTIVE_DATABASE_AUTHORITY_INVALID_CODE, 'Active database authority is invalid');
  }
  const descriptors = assertExactPlainObject(rawAuthority, ACTIVE_DATABASE_AUTHORITY_KEYS);
  if (descriptors.schemaVersion.value !== 1) {
    raise(ACTIVE_DATABASE_AUTHORITY_INVALID_CODE, 'Active database authority is invalid');
  }
  const databaseInstanceId = descriptors.databaseInstanceId.value;
  if (typeof databaseInstanceId !== 'string' || !LOWER_HEX_64.test(databaseInstanceId)) {
    raise(ACTIVE_DATABASE_AUTHORITY_INVALID_CODE, 'Active database authority is invalid');
  }
  return Object.freeze({
    schemaVersion: 1,
    databasePath: assertAbsolutePath(descriptors.databasePath.value),
    fileIdentity: normalizeFileIdentity(descriptors.fileIdentity.value),
    databaseInstanceId,
  });
}

function normalizeProfileDatabasePublication(rawPublication) {
  let descriptors;
  try {
    descriptors = assertExactPlainObject(rawPublication, PROFILE_DATABASE_PUBLICATION_KEYS);
    if (descriptors.schemaVersion.value !== 1) {
      raise(ACTIVE_DATABASE_PUBLICATION_INVALID_CODE);
    }
    const profileGeneration = assertCanonicalUnsignedDecimalString(
      descriptors.profileGeneration.value,
    );
    const numericGeneration = BigInt(profileGeneration);
    if (numericGeneration < 1n || numericGeneration > U64_MAX) {
      raise(ACTIVE_DATABASE_PUBLICATION_INVALID_CODE);
    }
    const authority = normalizeActiveDatabaseAuthority(descriptors.authority.value);
    return Object.freeze({
      schemaVersion: 1,
      profileGeneration,
      authority,
    });
  } catch (error) {
    if (
      error instanceof ActiveDatabaseAuthorityError &&
      error.code === ACTIVE_DATABASE_PUBLICATION_INVALID_CODE
    ) {
      throw fail(ACTIVE_DATABASE_PUBLICATION_INVALID_CODE);
    }
    raise(ACTIVE_DATABASE_PUBLICATION_INVALID_CODE);
  }
}

function normalizeCapturedProcessGeneration(rawGeneration) {
  if (typeof rawGeneration !== 'string' || !/^[1-9][0-9]*$/.test(rawGeneration)) {
    raise(ACTIVE_DATABASE_AUTHORITY_PROCESS_GENERATION_MISMATCH_CODE);
  }
  const numeric = Number(rawGeneration);
  if (
    !Number.isSafeInteger(numeric) ||
    numeric < 1 ||
    numeric > MAX_SAFE_PROCESS_GENERATION ||
    String(numeric) !== rawGeneration
  ) {
    raise(ACTIVE_DATABASE_AUTHORITY_PROCESS_GENERATION_MISMATCH_CODE);
  }
  return rawGeneration;
}

function normalizeExpectedProcessGeneration(rawGeneration) {
  if (
    typeof rawGeneration !== 'number' ||
    !Number.isSafeInteger(rawGeneration) ||
    rawGeneration < 1 ||
    rawGeneration > MAX_SAFE_PROCESS_GENERATION
  ) {
    raise(ACTIVE_DATABASE_AUTHORITY_PROCESS_GENERATION_MISMATCH_CODE);
  }
  return String(rawGeneration);
}

function sameAuthority(left, right) {
  return (
    left.schemaVersion === right.schemaVersion &&
    left.databasePath === right.databasePath &&
    left.fileIdentity.kind === right.fileIdentity.kind &&
    left.fileIdentity.dev === right.fileIdentity.dev &&
    left.fileIdentity.ino === right.fileIdentity.ino &&
    left.databaseInstanceId === right.databaseInstanceId
  );
}

function samePublication(left, right) {
  return (
    left.schemaVersion === right.schemaVersion &&
    left.profileGeneration === right.profileGeneration &&
    sameAuthority(left.authority, right.authority)
  );
}

export function createActiveDatabasePublicationController(options = {}) {
  const rawProcessGeneration = options?.processGeneration;
  if (typeof options?.fatal !== 'function') {
    raise(ACTIVE_DATABASE_PUBLICATION_INVALID_CODE);
  }
  const fatal = options.fatal;
  const verifiedOpen =
    options.openVerifiedDatabaseSync === undefined
      ? openVerifiedDatabaseSync
      : options.openVerifiedDatabaseSync;
  if (typeof verifiedOpen !== 'function') {
    raise(ACTIVE_DATABASE_PUBLICATION_INVALID_CODE);
  }
  const verificationCheckpoint =
    typeof options?.verificationCheckpoint === 'function' ? options.verificationCheckpoint : null;
  const leaseStorage = new AsyncLocalStorage();
  const leaseBrand = Object.freeze({});
  const leaseStates = new WeakMap();
  const activeLeases = new Set();
  const nativeCloseByHandle = new WeakMap();
  let currentPublication = null;
  let poisoned = false;
  let fatalInvoked = false;
  let poisonSettlementInProgress = false;
  let shutDown = false;

  function poisonController() {
    poisoned = true;
    const shouldInvokeFatal = !fatalInvoked;
    if (shouldInvokeFatal) {
      fatalInvoked = true;
    }
    settlePoisonedLeases();
    if (shouldInvokeFatal) {
      try {
        fatal();
      } catch {
        // The controller remains poisoned even when the fatal callback fails.
      }
    }
  }

  function settlePoisonedLeases() {
    if (poisonSettlementInProgress) {
      return;
    }
    poisonSettlementInProgress = true;
    const statesToReject = [];
    try {
      for (const lease of [...activeLeases]) {
        const state = leaseStates.get(lease);
        if (!state || state.settlementStarted) {
          continue;
        }
        state.settlementStarted = true;
        revokeLease(lease);
        statesToReject.push(state);
      }
      for (const state of statesToReject) {
        state.reject(fail(ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED_CODE));
      }
    } finally {
      poisonSettlementInProgress = false;
    }
  }

  function assertControllerUsable() {
    if (poisoned) {
      raise(ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED_CODE);
    }
    if (shutDown) {
      raise(ACTIVE_DATABASE_AUTHORITY_REVOKED_CODE);
    }
  }

  function assertProcessGenerationAvailable() {
    return normalizeCapturedProcessGeneration(rawProcessGeneration);
  }

  function installActiveDatabasePublicationAtBirth(rawPublication) {
    assertControllerUsable();
    assertProcessGenerationAvailable();
    const publication = normalizeProfileDatabasePublication(rawPublication);
    if (currentPublication === null) {
      currentPublication = publication;
      return currentPublication;
    }
    const currentGeneration = BigInt(currentPublication.profileGeneration);
    const candidateGeneration = BigInt(publication.profileGeneration);
    if (candidateGeneration < currentGeneration) {
      raise(ACTIVE_DATABASE_PUBLICATION_STALE_CODE);
    }
    if (candidateGeneration === currentGeneration) {
      if (samePublication(currentPublication, publication)) {
        return currentPublication;
      }
      raise(ACTIVE_DATABASE_PUBLICATION_CONFLICT_CODE);
    }
    raise(ACTIVE_DATABASE_PUBLICATION_RESTART_REQUIRED_CODE);
  }

  function assertMatchingProcessGeneration(expectedProcessGeneration) {
    assertControllerUsable();
    const captured = assertProcessGenerationAvailable();
    const expected = normalizeExpectedProcessGeneration(expectedProcessGeneration);
    if (captured !== expected) {
      raise(ACTIVE_DATABASE_AUTHORITY_PROCESS_GENERATION_MISMATCH_CODE);
    }
  }

  function assertBindablePublication(rawPublication) {
    if (currentPublication === null) {
      raise(ACTIVE_DATABASE_AUTHORITY_UNAVAILABLE_CODE);
    }
    const publication = normalizeProfileDatabasePublication(rawPublication);
    const currentGeneration = BigInt(currentPublication.profileGeneration);
    const candidateGeneration = BigInt(publication.profileGeneration);
    if (candidateGeneration < currentGeneration) {
      raise(ACTIVE_DATABASE_PUBLICATION_STALE_CODE);
    }
    if (candidateGeneration > currentGeneration) {
      raise(ACTIVE_DATABASE_PUBLICATION_RESTART_REQUIRED_CODE);
    }
    if (!samePublication(currentPublication, publication)) {
      raise(ACTIVE_DATABASE_PUBLICATION_CONFLICT_CODE);
    }
    return currentPublication;
  }

  function detachAbortListener(state) {
    if (state.abortSignal && state.abortListener) {
      try {
        state.abortSignal.removeEventListener('abort', state.abortListener);
      } catch {
        // A hostile signal cannot prevent lease revocation.
      }
      state.abortSignal = null;
      state.abortListener = null;
    }
  }

  function revokeLease(lease) {
    const state = leaseStates.get(lease);
    if (!state || !state.active) {
      return !poisoned;
    }
    state.active = false;
    activeLeases.delete(lease);
    detachAbortListener(state);
    for (const db of [...state.handles]) {
      const nativeClose = nativeCloseByHandle.get(db);
      let isOpen;
      try {
        isOpen = db.isOpen;
      } catch {
        poisonController();
        continue;
      }
      if (isOpen === false) {
        state.handles.delete(db);
        continue;
      }
      if (isOpen !== true || typeof nativeClose !== 'function') {
        poisonController();
        continue;
      }
      try {
        nativeClose();
      } catch {
        let safelyClosed = false;
        try {
          safelyClosed = db.isOpen === false;
        } catch {
          safelyClosed = false;
        }
        if (safelyClosed) {
          state.handles.delete(db);
        } else {
          poisonController();
        }
        continue;
      }
      try {
        if (db.isOpen === false) {
          state.handles.delete(db);
        } else {
          poisonController();
        }
      } catch {
        poisonController();
      }
    }
    return !poisoned;
  }

  function normalizeHandlerFailure(error) {
    if (error instanceof ActiveDatabaseAuthorityError) {
      return error;
    }
    return fail(ACTIVE_DATABASE_OPEN_FAILED_CODE);
  }

  function settleLeaseAfterRevocation(lease, outcome, value) {
    const state = leaseStates.get(lease);
    if (!state || state.settlementStarted) {
      return;
    }
    state.settlementStarted = true;
    const safelyRevoked = revokeLease(lease);
    if (!safelyRevoked || poisoned) {
      state.reject(fail(ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED_CODE));
      return;
    }
    if (outcome === 'fulfill') {
      state.resolve(value);
      return;
    }
    if (outcome === 'cancel') {
      state.reject(fail(ACTIVE_DATABASE_AUTHORITY_REVOKED_CODE));
      return;
    }
    state.reject(normalizeHandlerFailure(value));
  }

  function getActiveLeaseState() {
    assertControllerUsable();
    const lease = leaseStorage.getStore();
    if (!lease || lease.brand !== leaseBrand) {
      raise(ACTIVE_DATABASE_AUTHORITY_UNAVAILABLE_CODE);
    }
    const state = leaseStates.get(lease);
    if (!state || !state.active) {
      raise(ACTIVE_DATABASE_AUTHORITY_REVOKED_CODE);
    }
    if (currentPublication === null || !samePublication(currentPublication, lease.publication)) {
      raise(ACTIVE_DATABASE_AUTHORITY_REVOKED_CODE);
    }
    return { lease, state };
  }

  function assertActiveAtVerificationCheckpoint(stage) {
    const { lease } = getActiveLeaseState();
    verificationCheckpoint?.(stage, () => revokeLease(lease));
    return getActiveLeaseState();
  }

  function closeUnregisteredOrPoison(db) {
    let alreadyClosed = false;
    try {
      alreadyClosed = db?.isOpen === false;
    } catch {
      alreadyClosed = false;
    }
    if (alreadyClosed) {
      return;
    }

    let close;
    try {
      close = db?.close?.bind(db);
    } catch {
      close = null;
    }
    if (typeof close === 'function') {
      try {
        close();
      } catch {
        // Closure is proven independently below because a native close may
        // throw after it has already closed the handle.
      }
    }

    let safelyClosed = false;
    try {
      safelyClosed = db?.isOpen === false;
    } catch {
      safelyClosed = false;
    }
    if (!safelyClosed) {
      poisonController();
      raise(ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED_CODE);
    }
  }

  function registerDatabaseHandle(db) {
    const { state } = getActiveLeaseState();
    const nativeClose = db.close.bind(db);
    nativeCloseByHandle.set(db, nativeClose);
    state.handles.add(db);
    try {
      Object.defineProperty(db, 'close', {
        configurable: true,
        enumerable: false,
        writable: false,
        value() {
          try {
            const result = nativeClose();
            let safelyClosed = false;
            try {
              safelyClosed = db.isOpen === false;
            } catch {
              safelyClosed = false;
            }
            if (safelyClosed) {
              state.handles.delete(db);
              return result;
            }
            poisonController();
            raise(ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED_CODE);
          } catch (error) {
            let safelyClosed = false;
            try {
              safelyClosed = db.isOpen === false;
            } catch {
              safelyClosed = false;
            }
            if (safelyClosed) {
              state.handles.delete(db);
            } else {
              poisonController();
            }
            throw error;
          }
        },
      });
    } catch (error) {
      let safelyClosed = false;
      try {
        if (db.isOpen !== false) {
          nativeClose();
        }
      } catch {
        // Closure is proven below even if native close throws after closing.
      }
      try {
        safelyClosed = db.isOpen === false;
      } catch {
        safelyClosed = false;
      }
      if (safelyClosed) {
        state.handles.delete(db);
      } else {
        poisonController();
        raise(ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED_CODE);
      }
      throw wrapOpenFailure(error);
    }
    getActiveLeaseState();
  }

  function openVerifiedDatabaseForLease(options = {}) {
    const { lease } = getActiveLeaseState();
    return verifiedOpen(lease.publication.authority, options, {
      assertActive: assertActiveAtVerificationCheckpoint,
      register: registerDatabaseHandle,
      closeUnregisteredOrPoison,
    });
  }

  function normalizeLeaseOptions(rawLeaseOptions) {
    if (rawLeaseOptions === undefined) {
      return { signal: null };
    }
    if (!rawLeaseOptions || typeof rawLeaseOptions !== 'object' || Array.isArray(rawLeaseOptions)) {
      raise(ACTIVE_DATABASE_PUBLICATION_INVALID_CODE);
    }
    const keys = Reflect.ownKeys(rawLeaseOptions);
    if (keys.length > 1 || keys.some((key) => key !== 'signal')) {
      raise(ACTIVE_DATABASE_PUBLICATION_INVALID_CODE);
    }
    const descriptor = Object.getOwnPropertyDescriptor(rawLeaseOptions, 'signal');
    if (descriptor && !isDataDescriptor(descriptor)) {
      raise(ACTIVE_DATABASE_PUBLICATION_INVALID_CODE);
    }
    const signal = descriptor?.value ?? null;
    if (
      signal !== null &&
      (typeof signal !== 'object' ||
        typeof signal.aborted !== 'boolean' ||
        typeof signal.addEventListener !== 'function' ||
        typeof signal.removeEventListener !== 'function')
    ) {
      raise(ACTIVE_DATABASE_PUBLICATION_INVALID_CODE);
    }
    return { signal };
  }

  function withActiveDatabasePublicationLease(
    expectedProcessGeneration,
    rawPublication,
    fn,
    rawLeaseOptions,
  ) {
    assertMatchingProcessGeneration(expectedProcessGeneration);
    if (typeof fn !== 'function') {
      raise(ACTIVE_DATABASE_PUBLICATION_INVALID_CODE);
    }
    const publication = assertBindablePublication(rawPublication);
    const { signal } = normalizeLeaseOptions(rawLeaseOptions);
    const lease = Object.freeze({ brand: leaseBrand, publication });
    let resolveQ;
    let rejectQ;
    const settlementPromise = new IntrinsicPromise((resolve, reject) => {
      resolveQ = resolve;
      rejectQ = reject;
    });
    const state = {
      active: true,
      handles: new Set(),
      settlementStarted: false,
      resolve: resolveQ,
      reject: rejectQ,
      abortSignal: null,
      abortListener: null,
    };
    leaseStates.set(lease, state);
    activeLeases.add(lease);

    if (signal) {
      state.abortSignal = signal;
      state.abortListener = () => settleLeaseAfterRevocation(lease, 'cancel');
      if (signal.aborted) {
        settleLeaseAfterRevocation(lease, 'cancel');
        return settlementPromise;
      }
      try {
        signal.addEventListener('abort', state.abortListener, { once: true });
      } catch {
        settleLeaseAfterRevocation(lease, 'reject', fail(ACTIVE_DATABASE_PUBLICATION_INVALID_CODE));
        return settlementPromise;
      }
      if (signal.aborted) {
        settleLeaseAfterRevocation(lease, 'cancel');
        return settlementPromise;
      }
    }

    let handlerPromise;
    try {
      handlerPromise = leaseStorage.run(lease, fn, publication);
    } catch (error) {
      settleLeaseAfterRevocation(lease, 'reject', error);
      return settlementPromise;
    }
    if (!isPromise(handlerPromise)) {
      settleLeaseAfterRevocation(
        lease,
        'reject',
        fail(ACTIVE_DATABASE_PUBLICATION_INVALID_CODE),
      );
      return settlementPromise;
    }
    try {
      reflectApply(intrinsicPromiseThen, handlerPromise, [
        (value) => settleLeaseAfterRevocation(lease, 'fulfill', value),
        (error) => settleLeaseAfterRevocation(lease, 'reject', error),
      ]);
    } catch {
      settleLeaseAfterRevocation(
        lease,
        'reject',
        fail(ACTIVE_DATABASE_PUBLICATION_INVALID_CODE),
      );
    }
    return settlementPromise;
  }

  function revokeActiveDatabasePublication() {
    if (shutDown) {
      assertControllerUsable();
    }
    currentPublication = null;
    for (const lease of [...activeLeases]) {
      settleLeaseAfterRevocation(lease, 'cancel');
    }
    if (poisoned) {
      raise(ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED_CODE);
    }
  }

  function shutdown() {
    if (shutDown) {
      if (poisoned) {
        raise(ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED_CODE);
      }
      return;
    }
    shutDown = true;
    currentPublication = null;
    for (const lease of [...activeLeases]) {
      settleLeaseAfterRevocation(lease, 'cancel');
    }
    if (poisoned) {
      raise(ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED_CODE);
    }
  }

  return Object.freeze({
    schemaVersion: 1,
    installActiveDatabasePublicationAtBirth,
    withActiveDatabasePublicationLease,
    openVerifiedActiveDatabaseSync: openVerifiedDatabaseForLease,
    revokeActiveDatabasePublication,
    shutdown,
  });
}

function wrapOpenFailure(error) {
  if (error instanceof ActiveDatabaseAuthorityError) {
    return error;
  }
  return fail(ACTIVE_DATABASE_OPEN_FAILED_CODE);
}

function assertRegularFile(stat) {
  if (!stat || typeof stat.isFile !== 'function' || !stat.isFile()) {
    raise(ACTIVE_DATABASE_OPEN_FAILED_CODE, 'Active database verification failed');
  }
}

function assertPathNotSymlink(pathStat) {
  if (
    !pathStat ||
    typeof pathStat.isFile !== 'function' ||
    typeof pathStat.isSymbolicLink !== 'function' ||
    pathStat.isSymbolicLink() ||
    !pathStat.isFile()
  ) {
    raise(ACTIVE_DATABASE_OPEN_FAILED_CODE, 'Active database verification failed');
  }
}

function assertIdentity(stat, fileIdentity) {
  if (
    typeof stat?.dev !== 'bigint' ||
    typeof stat?.ino !== 'bigint' ||
    stat.dev.toString() !== fileIdentity.dev ||
    stat.ino.toString() !== fileIdentity.ino
  ) {
    raise(ACTIVE_DATABASE_OPEN_FAILED_CODE, 'Active database verification failed');
  }
}

function canonicalizeDatabasePath(authority) {
  let canonicalPath;
  try {
    canonicalPath = realpathSync(authority.databasePath);
    assertAbsolutePath(canonicalPath);
    if (canonicalPath !== authority.databasePath) {
      raise(ACTIVE_DATABASE_OPEN_FAILED_CODE, 'Active database verification failed');
    }
    const pathStat = lstatSync(authority.databasePath, { bigint: true });
    assertPathNotSymlink(pathStat);
    const fileStat = statSync(canonicalPath, { bigint: true });
    assertRegularFile(fileStat);
    assertIdentity(fileStat, authority.fileIdentity);
  } catch (error) {
    throw wrapOpenFailure(error);
  }
  return canonicalPath;
}

function buildValidationOpenFlags() {
  let flags = fsConstants.O_RDONLY;
  for (const flag of ['O_NOFOLLOW', 'O_NONBLOCK']) {
    const value = fsConstants[flag];
    if (typeof value === 'number' && value !== 0) {
      flags |= value;
    }
  }
  return flags;
}

function recheckHeldDescriptorAndPath(authority, canonicalPath, fd) {
  const descriptorStat = fstatSync(fd, { bigint: true });
  assertRegularFile(descriptorStat);
  assertIdentity(descriptorStat, authority.fileIdentity);

  const currentCanonicalPath = realpathSync(authority.databasePath);
  if (currentCanonicalPath !== canonicalPath) {
    raise(ACTIVE_DATABASE_OPEN_FAILED_CODE, 'Active database verification failed');
  }

  const pathStat = lstatSync(authority.databasePath, { bigint: true });
  assertPathNotSymlink(pathStat);
  const currentFileStat = statSync(canonicalPath, { bigint: true });
  assertRegularFile(currentFileStat);
  assertIdentity(currentFileStat, authority.fileIdentity);
}

function assertVerifiedIdentityRow(db, authority) {
  const rows = db
    .prepare('SELECT singleton, instance_id FROM main.orion_database_identity ORDER BY singleton')
    .all();
  if (
    !Array.isArray(rows) ||
    rows.length !== 1 ||
    rows[0]?.singleton !== 1 ||
    rows[0]?.instance_id !== authority.databaseInstanceId ||
    !LOWER_HEX_64.test(rows[0]?.instance_id ?? '')
  ) {
    raise(ACTIVE_DATABASE_OPEN_FAILED_CODE, 'Active database verification failed');
  }
}

function normalizeOpenOptions(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    raise(ACTIVE_DATABASE_AUTHORITY_INVALID_CODE, 'Active database authority is invalid');
  }
  const keys = Reflect.ownKeys(options);
  if (keys.length > 1 || keys.some((key) => typeof key !== 'string' || key !== 'readOnly')) {
    raise(ACTIVE_DATABASE_AUTHORITY_INVALID_CODE, 'Active database authority is invalid');
  }
  const descriptors = Object.getOwnPropertyDescriptors(options);
  for (const key of keys) {
    if (!isDataDescriptor(descriptors[key])) {
      raise(ACTIVE_DATABASE_AUTHORITY_INVALID_CODE, 'Active database authority is invalid');
    }
  }
  if (
    !Object.prototype.hasOwnProperty.call(options, 'readOnly') ||
    options.readOnly === undefined
  ) {
    return { readOnly: true };
  }
  if (typeof options.readOnly !== 'boolean') {
    raise(ACTIVE_DATABASE_AUTHORITY_INVALID_CODE, 'Active database authority is invalid');
  }
  return { readOnly: options.readOnly };
}

function openVerifiedDatabaseSync(authority, options = {}, lifecycle = null) {
  lifecycle?.assertActive('before-options');
  const { readOnly } = normalizeOpenOptions(options);
  lifecycle?.assertActive('after-options');
  const canonicalPath = canonicalizeDatabasePath(authority);
  lifecycle?.assertActive('after-canonical-path');
  const validationFlags = buildValidationOpenFlags();
  let validationFd = null;
  let db = null;
  let verifiedDb = null;
  let thrownError = null;
  let closeFailure = null;

  function closeFailedDatabase(candidate) {
    if (!candidate) {
      return null;
    }
    if (lifecycle?.closeUnregisteredOrPoison) {
      try {
        lifecycle.closeUnregisteredOrPoison(candidate);
        return null;
      } catch (error) {
        return wrapOpenFailure(error);
      }
    }
    try {
      if (candidate.isOpen !== false) {
        candidate.close();
      }
      if (candidate.isOpen !== false) {
        return fail(ACTIVE_DATABASE_OPEN_FAILED_CODE);
      }
    } catch (error) {
      try {
        if (candidate.isOpen === false) {
          return null;
        }
      } catch {
        // Fall through to the fixed failure below.
      }
      return wrapOpenFailure(error);
    }
    return null;
  }

  try {
    validationFd = openSync(canonicalPath, validationFlags);
    recheckHeldDescriptorAndPath(authority, canonicalPath, validationFd);
    lifecycle?.assertActive('after-validation-open');

    // node:sqlite does not expose SQLite's live OS file descriptor. The held
    // read-only fd + canonical path tuple + immutable main instance row close
    // practical replacement/different-database ABA windows. An exact same-user
    // clone handed to SQLite's constructor remains out of scope until a native
    // bridge can attest the real SQLite fd directly.
    const DatabaseSync = getDatabaseSync();
    let sqliteLocation = canonicalPath;
    if (!readOnly) {
      // Node v22.23.1 passes SQLITE_OPEN_URI to sqlite3_open_v2. A parsed
      // mode=rw URI therefore suppresses SQLITE_OPEN_CREATE while preserving
      // explicit read-write support. URL construction is required so spaces,
      // '#', '%', and '?' in real filenames remain path data, not URI syntax.
      const databaseUri = pathToFileURL(canonicalPath);
      databaseUri.searchParams.set('mode', 'rw');
      sqliteLocation = databaseUri.href;
    }
    db = new DatabaseSync(sqliteLocation, {
      readOnly,
      open: true,
      allowExtension: false,
    });
    lifecycle?.assertActive('after-sqlite-constructor');
    db.enableLoadExtension(false);
    lifecycle?.assertActive('after-disable-extension');
    if (db.location('main') !== canonicalPath) {
      raise(ACTIVE_DATABASE_OPEN_FAILED_CODE, 'Active database verification failed');
    }
    lifecycle?.assertActive('after-location');
    recheckHeldDescriptorAndPath(authority, canonicalPath, validationFd);
    lifecycle?.assertActive('after-file-recheck-before-identity');
    assertVerifiedIdentityRow(db, authority);
    lifecycle?.assertActive('after-identity');
    recheckHeldDescriptorAndPath(authority, canonicalPath, validationFd);
    lifecycle?.assertActive('after-final-file-recheck');
    verifiedDb = db;
    db = null;
  } catch (error) {
    if (db) {
      const cleanupFailure = closeFailedDatabase(db);
      db = null;
      if (cleanupFailure) {
        thrownError = cleanupFailure;
      }
    }
    if (!thrownError) {
      thrownError = wrapOpenFailure(error);
    }
  } finally {
    if (validationFd !== null) {
      try {
        closeSync(validationFd);
      } catch {
        closeFailure =
          closeFailedDatabase(db) ??
          closeFailedDatabase(verifiedDb) ??
          fail(ACTIVE_DATABASE_OPEN_FAILED_CODE);
        db = null;
        verifiedDb = null;
      }
    }
  }
  if (closeFailure) {
    throw closeFailure;
  }
  if (thrownError) {
    throw thrownError;
  }
  if (lifecycle) {
    try {
      lifecycle.assertActive('before-registration');
      lifecycle.register(verifiedDb);
      lifecycle.assertActive('after-registration');
      lifecycle.assertActive('before-return');
    } catch (error) {
      const cleanupFailure = closeFailedDatabase(verifiedDb);
      if (cleanupFailure) {
        throw cleanupFailure;
      }
      throw wrapOpenFailure(error);
    }
  }
  return verifiedDb;
}
