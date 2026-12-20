import { createHash } from 'node:crypto';
import path from 'node:path';

export const HOST_PROTOCOL_VERSION = 3;

const MAX_SAFE_PROCESS_GENERATION = 9_007_199_254_740_991;
const U64_MAX = 18_446_744_073_709_551_615n;
const HOST_ROLES = new Set(['registry', 'manager', 'cron', 'bot']);
const POSITIVE_DECIMAL = /^[1-9][0-9]*$/;
const UNSIGNED_DECIMAL = /^(0|[1-9][0-9]*)$/;
const LOWER_HEX_64 = /^[a-f0-9]{64}$/;
const PUBLICATION_KEYS = Object.freeze([
  'schemaVersion',
  'profileGeneration',
  'authority',
]);
const AUTHORITY_KEYS = Object.freeze([
  'schemaVersion',
  'databasePath',
  'fileIdentity',
  'databaseInstanceId',
]);
const FILE_IDENTITY_KEYS = Object.freeze(['kind', 'dev', 'ino']);
const VERSION_KEYS = Object.freeze(['sdkVersion', 'sidecarVersion']);
const trustedAttestations = new WeakSet();

const ERROR_MESSAGES = Object.freeze({
  HOST_BIRTH_PUBLICATION_INVALID: 'Host birth publication is invalid',
  HOST_BIRTH_PROCESS_GENERATION_INVALID: 'Host birth process generation is invalid',
  HOST_BIRTH_ROLE_INVALID: 'Host birth role is invalid',
  HOST_BIRTH_ATTESTATION_INVALID: 'Host birth attestation is invalid',
  HOST_BIRTH_VERSION_INVALID: 'Host birth version is invalid',
  HOST_BIRTH_EMITTER_INVALID: 'Host birth emitter is invalid',
});

export class HostBirthAttestationError extends Error {
  constructor(code) {
    const safeCode = Object.hasOwn(ERROR_MESSAGES, code)
      ? code
      : 'HOST_BIRTH_ATTESTATION_INVALID';
    super(ERROR_MESSAGES[safeCode]);
    this.name = 'HostBirthAttestationError';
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

function raise(code) {
  throw new HostBirthAttestationError(code);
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

function assertExactPlainObject(value, keys, code) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) raise(code);

  let prototype;
  let ownKeys;
  let descriptors;
  try {
    prototype = Object.getPrototypeOf(value);
    ownKeys = Reflect.ownKeys(value);
    descriptors = Object.getOwnPropertyDescriptors(value);
  } catch {
    raise(code);
  }

  if (
    prototype !== Object.prototype ||
    ownKeys.length !== keys.length ||
    ownKeys.some((key) => typeof key !== 'string') ||
    keys.some((key) => !ownKeys.includes(key)) ||
    keys.some((key) => !isDataDescriptor(descriptors[key]))
  ) {
    raise(code);
  }
  return descriptors;
}

function readEnvString(env, key, code) {
  let value;
  try {
    value = env?.[key];
  } catch {
    raise(code);
  }
  if (typeof value !== 'string' || value.length === 0) raise(code);
  return value;
}

function assertCanonicalUnsignedDecimal(value) {
  if (typeof value !== 'string' || !UNSIGNED_DECIMAL.test(value)) {
    raise('HOST_BIRTH_PUBLICATION_INVALID');
  }
  try {
    if (BigInt(value).toString() !== value) {
      raise('HOST_BIRTH_PUBLICATION_INVALID');
    }
  } catch {
    raise('HOST_BIRTH_PUBLICATION_INVALID');
  }
  return value;
}

function validateFileIdentity(rawIdentity) {
  const fields = assertExactPlainObject(
    rawIdentity,
    FILE_IDENTITY_KEYS,
    'HOST_BIRTH_PUBLICATION_INVALID',
  );
  if (fields.kind.value !== 'node-stat-v1') {
    raise('HOST_BIRTH_PUBLICATION_INVALID');
  }
  assertCanonicalUnsignedDecimal(fields.dev.value);
  assertCanonicalUnsignedDecimal(fields.ino.value);
}

function validateAuthority(rawAuthority) {
  const fields = assertExactPlainObject(
    rawAuthority,
    AUTHORITY_KEYS,
    'HOST_BIRTH_PUBLICATION_INVALID',
  );
  if (fields.schemaVersion.value !== 1) {
    raise('HOST_BIRTH_PUBLICATION_INVALID');
  }

  const databasePath = fields.databasePath.value;
  const databaseInstanceId = fields.databaseInstanceId.value;
  if (
    typeof databasePath !== 'string' ||
    databasePath.length === 0 ||
    databasePath.includes('\0') ||
    !path.isAbsolute(databasePath) ||
    typeof databaseInstanceId !== 'string' ||
    !LOWER_HEX_64.test(databaseInstanceId)
  ) {
    raise('HOST_BIRTH_PUBLICATION_INVALID');
  }
  validateFileIdentity(fields.fileIdentity.value);
}

function readProfileGeneration(serializedPublication) {
  let rawPublication;
  try {
    rawPublication = JSON.parse(serializedPublication);
  } catch {
    raise('HOST_BIRTH_PUBLICATION_INVALID');
  }

  try {
    const fields = assertExactPlainObject(
      rawPublication,
      PUBLICATION_KEYS,
      'HOST_BIRTH_PUBLICATION_INVALID',
    );
    if (fields.schemaVersion.value !== 1) {
      raise('HOST_BIRTH_PUBLICATION_INVALID');
    }
    const profileGeneration = fields.profileGeneration.value;
    if (typeof profileGeneration !== 'string' || !POSITIVE_DECIMAL.test(profileGeneration)) {
      raise('HOST_BIRTH_PUBLICATION_INVALID');
    }
    const numericProfileGeneration = BigInt(profileGeneration);
    if (
      numericProfileGeneration < 1n ||
      numericProfileGeneration > U64_MAX ||
      numericProfileGeneration.toString() !== profileGeneration
    ) {
      raise('HOST_BIRTH_PUBLICATION_INVALID');
    }
    validateAuthority(fields.authority.value);
    return profileGeneration;
  } catch {
    // Never surface JSON/parser/proxy details: the publication can contain paths
    // and persistent database identifiers that must not cross the birth wire.
    raise('HOST_BIRTH_PUBLICATION_INVALID');
  }
}

function readProcessGeneration(env) {
  const rawGeneration = readEnvString(
    env,
    'ORION_PROCESS_GENERATION',
    'HOST_BIRTH_PROCESS_GENERATION_INVALID',
  );
  if (!POSITIVE_DECIMAL.test(rawGeneration)) {
    raise('HOST_BIRTH_PROCESS_GENERATION_INVALID');
  }
  const numericGeneration = Number(rawGeneration);
  if (
    !Number.isSafeInteger(numericGeneration) ||
    numericGeneration < 1 ||
    numericGeneration > MAX_SAFE_PROCESS_GENERATION ||
    String(numericGeneration) !== rawGeneration
  ) {
    raise('HOST_BIRTH_PROCESS_GENERATION_INVALID');
  }
  return numericGeneration;
}

function readHostRole(env) {
  const hostRole = readEnvString(env, 'ORION_HOST_ROLE', 'HOST_BIRTH_ROLE_INVALID');
  if (!HOST_ROLES.has(hostRole)) raise('HOST_BIRTH_ROLE_INVALID');
  return hostRole;
}

/**
 * Captures the nonsecret, immutable fields needed for protocol-3 birth.
 * The serialized publication is validated and hashed but is never retained.
 */
export function readHostBirthAttestation(env = process.env) {
  const serializedPublication = readEnvString(
    env,
    'ORION_ACTIVE_DATABASE_PUBLICATION_V1',
    'HOST_BIRTH_PUBLICATION_INVALID',
  );
  const profileGeneration = readProfileGeneration(serializedPublication);
  const attestation = Object.freeze({
    processGeneration: readProcessGeneration(env),
    profileGeneration,
    hostRole: readHostRole(env),
    activeDatabasePublicationDigest: createHash('sha256')
      .update(serializedPublication)
      .digest('hex'),
  });
  trustedAttestations.add(attestation);
  return attestation;
}

function assertTrustedAttestation(attestation) {
  if (
    !attestation ||
    typeof attestation !== 'object' ||
    !trustedAttestations.has(attestation)
  ) {
    raise('HOST_BIRTH_ATTESTATION_INVALID');
  }
  return attestation;
}

function readVersions(rawVersions) {
  const fields = assertExactPlainObject(
    rawVersions,
    VERSION_KEYS,
    'HOST_BIRTH_VERSION_INVALID',
  );
  const sdkVersion = fields.sdkVersion.value;
  const sidecarVersion = fields.sidecarVersion.value;
  if (
    typeof sdkVersion !== 'string' ||
    sdkVersion.length === 0 ||
    sdkVersion.includes('\0') ||
    typeof sidecarVersion !== 'string' ||
    sidecarVersion.length === 0 ||
    sidecarVersion.includes('\0')
  ) {
    raise('HOST_BIRTH_VERSION_INVALID');
  }
  return { sdkVersion, sidecarVersion };
}

export function createHostHello(attestation, versions) {
  const birth = assertTrustedAttestation(attestation);
  const { sdkVersion, sidecarVersion } = readVersions(versions);
  return Object.freeze({
    type: 'hello',
    protocolVersion: HOST_PROTOCOL_VERSION,
    processGeneration: birth.processGeneration,
    profileGeneration: birth.profileGeneration,
    hostRole: birth.hostRole,
    activeDatabasePublicationDigest: birth.activeDatabasePublicationDigest,
    sdkVersion,
    sidecarVersion,
  });
}

export function createHostReady(attestation) {
  const birth = assertTrustedAttestation(attestation);
  return Object.freeze({
    type: 'ready',
    protocolVersion: HOST_PROTOCOL_VERSION,
    processGeneration: birth.processGeneration,
    profileGeneration: birth.profileGeneration,
    hostRole: birth.hostRole,
    activeDatabasePublicationDigest: birth.activeDatabasePublicationDigest,
  });
}

function assertEmitter(emitEvent) {
  if (typeof emitEvent !== 'function') raise('HOST_BIRTH_EMITTER_INVALID');
  return emitEvent;
}

export function emitHostHello(emitEvent, attestation, versions) {
  const event = createHostHello(attestation, versions);
  assertEmitter(emitEvent)(event);
  return event;
}

export function emitHostReady(emitEvent, attestation) {
  const event = createHostReady(attestation);
  assertEmitter(emitEvent)(event);
  return event;
}
