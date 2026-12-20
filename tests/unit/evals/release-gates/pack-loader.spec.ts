import { mkdtemp, mkdir, rm, writeFile } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

let mod: any;
let tempRoot: string;

async function writePack(packsDir: string, id: string, manifest: Record<string, any>) {
  const packDir = join(packsDir, id);
  await mkdir(join(packDir, 'fixtures'), { recursive: true });
  await mkdir(join(packDir, 'scenarios'), { recursive: true });
  await mkdir(join(packDir, 'graders'), { recursive: true });
  await writeFile(join(packDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8');
  return packDir;
}

function validManifest(id: string, overrides: Record<string, any> = {}) {
  return {
    id,
    name: `${id} pack`,
    owner: 'runtime',
    modes: ['ci', 'deterministic'],
    requires: {
      sidecar: true,
      fixtureVault: true,
      network: false,
      realVault: false,
    },
    allowedModels: ['claude-default'],
    costClass: 'low',
    scenarios: [
      {
        id: 'smoke',
        name: 'Smoke',
        modes: ['ci'],
      },
    ],
    ...overrides,
  };
}

beforeEach(async () => {
  mod = await import('../../../../evals/release-gates/lib/pack-loader.mjs');
  tempRoot = await mkdtemp(join(tmpdir(), 'release-gates-pack-loader-'));
});

afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

describe('release-gates pack discovery', () => {
  it('discovers packs from manifest files without hardcoded pack ids', async () => {
    const packsDir = join(tempRoot, 'packs');
    await writePack(packsDir, 'alpha', validManifest('alpha'));
    await writePack(packsDir, 'beta', validManifest('beta'));

    const packs = await mod.discoverPacks({ packsDir });

    expect(packs.map((pack: any) => pack.id)).toEqual(['alpha', 'beta']);
    expect(packs[0].scenarios).toHaveLength(1);
    expect(packs[0].manifestPath).toContain('manifest.json');
  });

  it('selects packs and scenarios by mode and id', async () => {
    const packsDir = join(tempRoot, 'packs');
    await writePack(packsDir, 'alpha', validManifest('alpha'));
    const packs = await mod.discoverPacks({ packsDir });

    const selectedPacks = mod.selectPacks(packs, { pack: 'alpha', mode: 'ci' });
    const scenarios = mod.selectScenarios(selectedPacks, { scenario: 'smoke', mode: 'ci' });

    expect(selectedPacks).toHaveLength(1);
    expect(scenarios).toEqual([
      expect.objectContaining({
        id: 'smoke',
        packId: 'alpha',
      }),
    ]);
  });
});

describe('release-gates manifest validation', () => {
  it('fails closed with a clear error for malformed manifests', async () => {
    const packsDir = join(tempRoot, 'packs');
    await writePack(packsDir, 'bad-pack', validManifest('bad-pack', {
      requires: {
        sidecar: true,
        fixtureVault: true,
        network: false,
      },
    }));

    await expect(mod.discoverPacks({ packsDir })).rejects.toThrow(
      'requires.realVault must be a boolean',
    );
  });

  it('rejects invalid JSON before returning any packs', async () => {
    const packsDir = join(tempRoot, 'packs');
    const packDir = join(packsDir, 'broken');
    await mkdir(join(packDir, 'fixtures'), { recursive: true });
    await mkdir(join(packDir, 'scenarios'), { recursive: true });
    await mkdir(join(packDir, 'graders'), { recursive: true });
    await writeFile(join(packDir, 'manifest.json'), '{ not json', 'utf-8');

    await expect(mod.discoverPacks({ packsDir })).rejects.toThrow(
      'manifest.json contains invalid JSON',
    );
  });

  it('requires skeleton pack directories', async () => {
    const packsDir = join(tempRoot, 'packs');
    const packDir = join(packsDir, 'missing-dirs');
    await mkdir(packDir, { recursive: true });
    await writeFile(
      join(packDir, 'manifest.json'),
      `${JSON.stringify(validManifest('missing-dirs'), null, 2)}\n`,
      'utf-8',
    );

    await expect(mod.discoverPacks({ packsDir })).rejects.toThrow(
      'missing required directories fixtures/, scenarios/, graders/',
    );
  });
});
