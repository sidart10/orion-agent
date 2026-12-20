// @vitest-environment node
/**
 * Secret-path deny floor — engine-shared hard-block list.
 *
 * Guards two invariants:
 *  1. matchesSecretPathFloor() blocks credential/secret/Orion-state paths
 *     and passes ordinary project files.
 *  2. The Pi sandbox denyWrite floor and the shared module are the SAME
 *     list (no drift between engines).
 */

import { describe, it, expect } from 'vitest';
import { homedir } from 'os';
import { join } from 'path';

import {
  CREDENTIAL_PATH_FLOOR,
  SECRET_PATH_FLOOR,
  matchesCredentialPathFloor,
  matchesSecretPathFloor,
} from '../../../../src-tauri/sidecar/config/secret-path-floor.mjs';

describe('matchesSecretPathFloor', () => {
  const home = homedir();

  it.each([
    ['/some/vault/.env'],
    ['/some/vault/.env.production'],
    ['/tmp/deploy/server.pem'],
    ['/tmp/keys/signing.key'],
    [join(home, '.ssh', 'config')],
    [join(home, '.ssh', 'id_ed25519')],
    ['/backup/id_rsa_old'],
    [join(home, '.netrc')],
    [join(home, '.aws', 'credentials')],
    [join(home, '.kube', 'config')],
    [join(home, '.docker', 'config.json')],
    [join(home, '.config', 'gh', 'hosts.yml')],
    ['/data/orion.db'],
    ['/data/orion.db-wal'],
    [join(home, 'Library', 'Application Support', 'com.orion.butler', 'anything.json')],
    ['/repo/prompts/projects/session.jsonl'],
    ['/vault/.orion/mcp-oauth/linear/tokens.json'],
  ])('blocks %s', (p) => {
    expect(matchesSecretPathFloor(p)).toBe(true);
  });

  it.each([
    ['/some/vault/Projects/launch/notes.md'],
    ['/repo/src/index.ts'],
    ['/tmp/report.html'],
    ['/repo/src/lib/keyboard.ts'], // 'key' substring must not match *.key
    ['/repo/docs/environment.md'],
  ])('allows %s', (p) => {
    expect(matchesSecretPathFloor(p)).toBe(false);
  });

  it('rejects junk input without throwing', () => {
    expect(matchesSecretPathFloor(undefined as unknown as string)).toBe(false);
    expect(matchesSecretPathFloor(null as unknown as string)).toBe(false);
    expect(matchesSecretPathFloor('')).toBe(false);
  });
});

describe('matchesCredentialPathFloor', () => {
  it.each([
    ['/work/.env'],
    ['/work/.env.production'],
    ['/work/deploy.pem'],
    ['/home/test/.ssh/id_rsa'],
    ['/home/test/.config/gh/hosts.yml'],
    ['/vault/.orion/mcp-oauth/slack/tokens.json'],
  ])('hard-blocks credential reads at %s', (p) => {
    expect(matchesCredentialPathFloor(p)).toBe(true);
  });

  it.each([
    ['/work/.env.example'],
    ['/work/.env.sample'],
    ['/work/.env.template'],
    ['/work/orion.db'],
    ['/work/notes.md'],
  ])('does not classify non-credential read %s', (p) => {
    expect(matchesCredentialPathFloor(p)).toBe(false);
  });
});

describe('engine parity — Pi denyWrite floor === shared floor', () => {
  it('buildPolicy denyWrite is exactly SECRET_PATH_FLOOR (no user override)', async () => {
    const { buildPolicy } =
      await import('../../../../src-tauri/sidecar/engine/pi-sandbox/policy-loader.mjs');
    const policy = buildPolicy({ log: () => {} });
    expect(policy.filesystem.denyWrite).toEqual(expect.arrayContaining(SECRET_PATH_FLOOR));
    // No extra entries beyond the shared floor when no user override is set.
    expect(policy.filesystem.denyWrite.length).toBe(SECRET_PATH_FLOOR.length);
    expect(policy.filesystem.hardDenyRead).toEqual(CREDENTIAL_PATH_FLOOR);
    expect(policy.filesystem.hardDenyWrite).toEqual(SECRET_PATH_FLOOR);
  });
});
