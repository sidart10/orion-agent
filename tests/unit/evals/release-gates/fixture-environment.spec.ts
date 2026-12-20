import { access, mkdtemp, rm } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

let mod: any;
let tempRoot: string;

beforeEach(async () => {
  mod = await import('../../../../evals/release-gates/lib/fixture-environment.mjs');
  tempRoot = await mkdtemp(join(tmpdir(), 'release-gates-fixture-'));
});

afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

describe('buildFixtureEnvironment', () => {
  it('creates isolated app-data, vault, and DB paths without real MCP calls', async () => {
    const fixture = await mod.buildFixtureEnvironment({
      baseDir: tempRoot,
      runId: 'run-1',
      packId: 'knowledge-para',
    });

    await access(fixture.appDataDir);
    await access(fixture.vaultRoot);
    await access(fixture.dbPath);

    expect(fixture.env.ORION_APP_DATA_DIR).toBe(fixture.appDataDir);
    expect(fixture.env.ORION_VAULT_ROOT).toBe(fixture.vaultRoot);
    expect(fixture.env.ORION_DB_PATH).toBe(fixture.dbPath);
    expect(fixture.fixtureIdentity).toEqual(expect.objectContaining({
      runId: 'run-1',
      packId: 'knowledge-para',
    }));
    expect(mod.assertFixtureEnvMatches(fixture)).toBe(true);

    await fixture.cleanup();
    await expect(access(fixture.tmpDir)).rejects.toThrow();
  });

  it('fails closed when env paths do not match the fixture identity', async () => {
    const fixture = await mod.buildFixtureEnvironment({
      baseDir: tempRoot,
      runId: 'run-2',
      packId: 'knowledge-para',
    });

    expect(() => mod.assertFixtureEnvMatches(fixture, {
      ...fixture.env,
      ORION_DB_PATH: '/tmp/wrong.sqlite',
    })).toThrow('ORION_DB_PATH must point at fixture DB');

    await fixture.cleanup();
  });
});
