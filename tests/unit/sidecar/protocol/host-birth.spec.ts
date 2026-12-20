// @vitest-environment node

import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import {
  HostBirthAttestationError,
  createHostHello,
  createHostReady,
  emitHostHello,
  emitHostReady,
  readHostBirthAttestation,
} from '../../../../src-tauri/sidecar/protocol/host-birth.mjs';

const PUBLICATION =
  '{"schemaVersion":1,"profileGeneration":"17","authority":{"schemaVersion":1,"databasePath":"/vault/orion.db","fileIdentity":{"kind":"node-stat-v1","dev":"1","ino":"2"},"databaseInstanceId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}';

function validEnv(overrides: Record<string, string | undefined> = {}) {
  return {
    ORION_ACTIVE_DATABASE_PUBLICATION_V1: PUBLICATION,
    ORION_HOST_ROLE: 'registry',
    ORION_PROCESS_GENERATION: '42',
    ANTHROPIC_API_KEY: 'sk-secret-that-must-never-escape',
    ORION_PROXY_DEVICE_ID: 'device-secret-that-must-never-escape',
    ...overrides,
  };
}

describe('protocol 3 host birth attestation', () => {
  it('constructs the exact Rust-compatible hello and ready shapes from one birth snapshot', () => {
    const attestation = readHostBirthAttestation(validEnv());

    expect(attestation).toEqual({
      processGeneration: 42,
      profileGeneration: '17',
      hostRole: 'registry',
      activeDatabasePublicationDigest:
        '1b88b704079ea930103cda2c3c49eadb814746e1d9a54fa5361da78bd285e9b1',
    });
    expect(Object.isFrozen(attestation)).toBe(true);

    const hello = createHostHello(attestation, {
      sdkVersion: '0.2.37',
      sidecarVersion: '1.0.0',
    });
    const ready = createHostReady(attestation);

    expect(hello).toEqual({
      type: 'hello',
      protocolVersion: 3,
      processGeneration: 42,
      profileGeneration: '17',
      hostRole: 'registry',
      activeDatabasePublicationDigest:
        '1b88b704079ea930103cda2c3c49eadb814746e1d9a54fa5361da78bd285e9b1',
      sdkVersion: '0.2.37',
      sidecarVersion: '1.0.0',
    });
    expect(Object.keys(hello)).toEqual([
      'type',
      'protocolVersion',
      'processGeneration',
      'profileGeneration',
      'hostRole',
      'activeDatabasePublicationDigest',
      'sdkVersion',
      'sidecarVersion',
    ]);
    expect(ready).toEqual({
      type: 'ready',
      protocolVersion: 3,
      processGeneration: 42,
      profileGeneration: '17',
      hostRole: 'registry',
      activeDatabasePublicationDigest:
        '1b88b704079ea930103cda2c3c49eadb814746e1d9a54fa5361da78bd285e9b1',
    });
    expect(Object.keys(ready)).toEqual([
      'type',
      'protocolVersion',
      'processGeneration',
      'profileGeneration',
      'hostRole',
      'activeDatabasePublicationDigest',
    ]);
    expect(Object.isFrozen(hello)).toBe(true);
    expect(Object.isFrozen(ready)).toBe(true);
  });

  it('hashes the exact serialized publication bytes rather than a re-serialization', () => {
    const spacedPublication = PUBLICATION.replace('{"schemaVersion"', '{\n  "schemaVersion"');
    const compact = readHostBirthAttestation(validEnv());
    const spaced = readHostBirthAttestation(
      validEnv({ ORION_ACTIVE_DATABASE_PUBLICATION_V1: spacedPublication }),
    );

    expect(spaced.activeDatabasePublicationDigest).toBe(
      createHash('sha256').update(spacedPublication).digest('hex'),
    );
    expect(spaced.activeDatabasePublicationDigest).not.toBe(
      compact.activeDatabasePublicationDigest,
    );
  });

  it('emits and returns only the strict protocol shapes without leaking unrelated env', () => {
    const attestation = readHostBirthAttestation(validEnv());
    const emit = vi.fn();

    const hello = emitHostHello(emit, attestation, {
      sdkVersion: '0.2.37',
      sidecarVersion: '1.0.0',
    });
    const ready = emitHostReady(emit, attestation);

    expect(emit).toHaveBeenNthCalledWith(1, hello);
    expect(emit).toHaveBeenNthCalledWith(2, ready);
    const wire = JSON.stringify(emit.mock.calls);
    expect(wire).not.toContain('sk-secret');
    expect(wire).not.toContain('device-secret');
    expect(wire).not.toContain('databasePath');
    expect(wire).not.toContain('/vault/orion.db');
    expect(wire).not.toContain('databaseInstanceId');
  });

  it.each([
    undefined,
    '',
    '0',
    '01',
    '+1',
    '1.0',
    ' 1',
    '9007199254740992',
    'sk-secret-invalid-generation',
  ])('rejects non-canonical or unsafe process generation %j without echoing it', (value) => {
    let error: unknown;
    try {
      readHostBirthAttestation(validEnv({ ORION_PROCESS_GENERATION: value }));
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(HostBirthAttestationError);
    expect(error).toMatchObject({
      code: 'HOST_BIRTH_PROCESS_GENERATION_INVALID',
      recoverable: false,
    });
    if (value) {
      expect(JSON.stringify(error)).not.toContain(String(value));
      expect(String((error as Error).message)).not.toContain(String(value));
    }
  });

  it.each(['Registry', 'worker', '', 'registry '])(
    'rejects an unknown host role %j',
    (role) => {
      expect(() =>
        readHostBirthAttestation(validEnv({ ORION_HOST_ROLE: role })),
      ).toThrowError(
        expect.objectContaining({ code: 'HOST_BIRTH_ROLE_INVALID', recoverable: false }),
      );
    },
  );

  it.each([
    ['malformed JSON', '{secret-invalid-json'],
    [
      'extra publication field',
      JSON.stringify({ ...JSON.parse(PUBLICATION), secret: 'must-not-escape' }),
    ],
    [
      'wrong publication schema',
      JSON.stringify({ ...JSON.parse(PUBLICATION), schemaVersion: 2 }),
    ],
    [
      'non-canonical profile generation',
      JSON.stringify({ ...JSON.parse(PUBLICATION), profileGeneration: '017' }),
    ],
    [
      'zero profile generation',
      JSON.stringify({ ...JSON.parse(PUBLICATION), profileGeneration: '0' }),
    ],
    [
      'profile generation above u64',
      JSON.stringify({
        ...JSON.parse(PUBLICATION),
        profileGeneration: '18446744073709551616',
      }),
    ],
    [
      'extra authority field',
      JSON.stringify({
        ...JSON.parse(PUBLICATION),
        authority: {
          ...JSON.parse(PUBLICATION).authority,
          apiKey: 'must-not-escape',
        },
      }),
    ],
    [
      'wrong file identity kind',
      JSON.stringify({
        ...JSON.parse(PUBLICATION),
        authority: {
          ...JSON.parse(PUBLICATION).authority,
          fileIdentity: { kind: 'unknown', dev: '1', ino: '2' },
        },
      }),
    ],
  ])('rejects %s with a generic non-leaking publication error', (_label, publication) => {
    let error: unknown;
    try {
      readHostBirthAttestation(
        validEnv({ ORION_ACTIVE_DATABASE_PUBLICATION_V1: publication }),
      );
    } catch (caught) {
      error = caught;
    }

    expect(error).toMatchObject({
      code: 'HOST_BIRTH_PUBLICATION_INVALID',
      recoverable: false,
    });
    expect(String((error as Error).message)).toBe('Host birth publication is invalid');
    expect(JSON.stringify(error)).not.toContain('must-not-escape');
    expect(String((error as Error).message)).not.toContain('secret-invalid-json');
  });

  it('accepts every exact Rust role and the full u64 profile generation range', () => {
    const maxProfilePublication = JSON.stringify({
      ...JSON.parse(PUBLICATION),
      profileGeneration: '18446744073709551615',
    });

    for (const role of ['registry', 'manager', 'cron', 'bot']) {
      expect(
        readHostBirthAttestation(
          validEnv({
            ORION_ACTIVE_DATABASE_PUBLICATION_V1: maxProfilePublication,
            ORION_HOST_ROLE: role,
            ORION_PROCESS_GENERATION: '9007199254740991',
          }),
        ),
      ).toMatchObject({
        processGeneration: 9_007_199_254_740_991,
        profileGeneration: '18446744073709551615',
        hostRole: role,
      });
    }
  });

  it('rejects invalid version inputs and untrusted attestation objects', () => {
    const attestation = readHostBirthAttestation(validEnv());

    expect(() =>
      createHostHello(attestation, { sdkVersion: '', sidecarVersion: '1.0.0' }),
    ).toThrowError(expect.objectContaining({ code: 'HOST_BIRTH_VERSION_INVALID' }));
    expect(() => createHostReady({ ...attestation })).toThrowError(
      expect.objectContaining({ code: 'HOST_BIRTH_ATTESTATION_INVALID' }),
    );
    expect(() => emitHostReady(null, attestation)).toThrowError(
      expect.objectContaining({ code: 'HOST_BIRTH_EMITTER_INVALID' }),
    );
  });
});
