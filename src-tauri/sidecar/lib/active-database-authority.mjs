import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';

const ACTIVE_DATABASE_AUTHORITY_KEYS = Object.freeze([
  'schemaVersion',
  'databasePath',
  'fileIdentity',
  'databaseInstanceId',
]);
const FILE_IDENTITY_KEYS = Object.freeze(['kind', 'dev', 'ino']);
const ACTIVE_DATABASE_AUTHORITY_SLOT = Symbol.for('orion.active-database-authority.als.v1');
const DECIMAL_STRING = /^(0|[1-9][0-9]*)$/;
const LOWER_HEX_64 = /^[a-f0-9]{64}$/;

const ACTIVE_DATABASE_ERROR_MESSAGES = Object.freeze({
  ACTIVE_DATABASE_AUTHORITY_UNAVAILABLE: 'Active database authority is unavailable',
  ACTIVE_DATABASE_AUTHORITY_INVALID: 'Active database authority is invalid',
  ACTIVE_DATABASE_AUTHORITY_SLOT_INVALID: 'Active database authority runtime is invalid',
});

export class ActiveDatabaseAuthorityError extends Error {
  constructor(code) {
    const safeCode = Object.hasOwn(ACTIVE_DATABASE_ERROR_MESSAGES, code)
      ? code
      : 'ACTIVE_DATABASE_AUTHORITY_INVALID';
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

export function isActiveDatabaseAuthorityError(error) {
  return error instanceof ActiveDatabaseAuthorityError;
}

function raise(code) {
  throw new ActiveDatabaseAuthorityError(code);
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
    raise('ACTIVE_DATABASE_AUTHORITY_INVALID');
  }
  let prototype;
  let ownKeys;
  let descriptors;
  try {
    prototype = Object.getPrototypeOf(value);
    ownKeys = Reflect.ownKeys(value);
    descriptors = Object.getOwnPropertyDescriptors(value);
  } catch {
    raise('ACTIVE_DATABASE_AUTHORITY_INVALID');
  }
  if (
    prototype !== Object.prototype ||
    ownKeys.length !== keys.length ||
    ownKeys.some((key) => typeof key !== 'string') ||
    keys.some((key) => !ownKeys.includes(key)) ||
    keys.some((key) => !isDataDescriptor(descriptors[key]))
  ) {
    raise('ACTIVE_DATABASE_AUTHORITY_INVALID');
  }
  return descriptors;
}

function assertCanonicalUnsignedDecimalString(value) {
  if (typeof value !== 'string' || !DECIMAL_STRING.test(value)) {
    raise('ACTIVE_DATABASE_AUTHORITY_INVALID');
  }
  try {
    if (BigInt(value).toString() !== value) raise('ACTIVE_DATABASE_AUTHORITY_INVALID');
  } catch {
    raise('ACTIVE_DATABASE_AUTHORITY_INVALID');
  }
  return value;
}

function normalizeFileIdentity(rawIdentity) {
  const descriptors = assertExactPlainObject(rawIdentity, FILE_IDENTITY_KEYS);
  if (descriptors.kind.value !== 'node-stat-v1') {
    raise('ACTIVE_DATABASE_AUTHORITY_INVALID');
  }
  return Object.freeze({
    kind: 'node-stat-v1',
    dev: assertCanonicalUnsignedDecimalString(descriptors.dev.value),
    ino: assertCanonicalUnsignedDecimalString(descriptors.ino.value),
  });
}

function normalizeActiveDatabaseAuthority(rawAuthority) {
  const descriptors = assertExactPlainObject(rawAuthority, ACTIVE_DATABASE_AUTHORITY_KEYS);
  if (descriptors.schemaVersion.value !== 1) {
    raise('ACTIVE_DATABASE_AUTHORITY_INVALID');
  }
  const databasePath = descriptors.databasePath.value;
  const databaseInstanceId = descriptors.databaseInstanceId.value;
  if (
    typeof databasePath !== 'string' ||
    databasePath.length === 0 ||
    databasePath.includes('\0') ||
    !path.isAbsolute(databasePath) ||
    typeof databaseInstanceId !== 'string' ||
    !LOWER_HEX_64.test(databaseInstanceId)
  ) {
    raise('ACTIVE_DATABASE_AUTHORITY_INVALID');
  }
  return Object.freeze({
    schemaVersion: 1,
    databasePath,
    fileIdentity: normalizeFileIdentity(descriptors.fileIdentity.value),
    databaseInstanceId,
  });
}

function getAuthorityStorage() {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, ACTIVE_DATABASE_AUTHORITY_SLOT);
  if (!descriptor) {
    const storage = new AsyncLocalStorage();
    Object.defineProperty(globalThis, ACTIVE_DATABASE_AUTHORITY_SLOT, {
      value: storage,
      enumerable: false,
      writable: false,
      configurable: false,
    });
    return storage;
  }
  if (
    descriptor.enumerable !== false ||
    descriptor.writable !== false ||
    descriptor.configurable !== false ||
    !(descriptor.value instanceof AsyncLocalStorage)
  ) {
    raise('ACTIVE_DATABASE_AUTHORITY_SLOT_INVALID');
  }
  return descriptor.value;
}

const authorityStorage = getAuthorityStorage();

export function withActiveDatabaseAuthority(rawAuthority, fn) {
  if (typeof fn !== 'function') raise('ACTIVE_DATABASE_AUTHORITY_INVALID');
  const authority = normalizeActiveDatabaseAuthority(rawAuthority);
  return authorityStorage.run(authority, fn, authority);
}

export function withUnboundActiveDatabaseAuthority(fn) {
  if (typeof fn !== 'function') raise('ACTIVE_DATABASE_AUTHORITY_INVALID');
  return authorityStorage.run(null, fn);
}
