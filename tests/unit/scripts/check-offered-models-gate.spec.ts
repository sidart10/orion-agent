import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const SCRIPT = join(ROOT, 'scripts', 'check-offered-models.mjs');
const CATALOG = join(ROOT, 'src', 'lib', 'generated', 'models-catalog.json');

let tempDir: string | undefined;

afterEach(() => {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = undefined;
});

function run(args: string[] = []) {
  // Pi is the only runtime: the inventory is unconditionally Pi. The legacy
  // `--pi-only` argument is an accepted no-op (the default run and the
  // `--pi-only` run produce identical output). We still strip any leaked
  // ORION_PI_ONLY from the inherited env for a hermetic spawn.
  const env = { ...process.env };
  delete env.ORION_PI_ONLY;
  return spawnSync(process.execPath, [SCRIPT, '--json', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env,
  });
}

describe('offered-model runtime and tool-capability gate', () => {
  it('AST-parses only MODEL_REGISTRY and reports the exact Pi-only inventory (0 SDK / 43 Pi)', () => {
    const result = run();
    expect(result.status, result.stderr || result.stdout).toBe(0);
    const report = JSON.parse(result.stdout);

    // Pi is the only runtime: every offered model is engine 'pi'. The claude
    // group routes through the internal orion-anthropic transport.
    expect(report).toMatchObject({ ok: true, sdkCount: 0, piCount: 43, totalCount: 43 });
    expect(report.models).toHaveLength(43);
    expect(
      report.models.filter((model: { engine: string }) => model.engine === 'sdk'),
    ).toHaveLength(0);
    expect(report.models.filter((model: { engine: string }) => model.engine === 'pi')).toHaveLength(
      43,
    );
    expect(
      report.models.some((model: { id: string }) => model.id === 'google/gemini-2.5-pro'),
    ).toBe(false);
    expect(report.models.filter((model: { engine: string }) => model.engine === 'pi')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'openai/gpt-5.4-mini',
          routeEngine: 'pi',
          apiFamily: 'openai-responses',
          toolSurface: 'proxy',
          toolCapabilitySource: 'models.dev',
        }),
        expect.objectContaining({
          id: 'openrouter/qwen/qwen3.6-plus',
          routeEngine: 'pi',
          apiFamily: 'openai-completions',
          toolSurface: 'flatten',
          toolCapabilitySource: 'models.dev',
        }),
        expect.objectContaining({
          id: 'openai-codex/gpt-5.4',
          routeEngine: 'pi',
          apiFamily: 'openai-codex-responses',
          toolSurface: 'proxy',
          toolCapabilitySource: 'cited-override',
          availability: 'enabled',
        }),
        expect.objectContaining({
          id: 'anthropic/claude-fable-5',
          routeEngine: 'pi',
          provider: 'anthropic',
          apiFamily: 'anthropic-messages',
          toolSurface: 'flatten',
          toolCapabilitySource: 'models.dev',
          availability: 'enabled',
        }),
      ]),
    );
    expect(
      report.models.filter((model: { availability: string }) => model.availability === 'contained'),
    ).toHaveLength(0);
    expect(report.runtimeOnlyModels).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'claude-haiku-4-5-20251001',
          routeEngine: 'pi',
          provider: 'orion-anthropic',
          apiFamily: 'anthropic-messages',
          runtimeSources: expect.arrayContaining(['BACKGROUND_MODEL_DEFAULTS.cron_default_model']),
        }),
        expect.objectContaining({
          id: 'google/gemini-2.5-flash',
          routeEngine: 'pi',
          apiFamily: 'google-generative-ai',
          toolCapabilitySource: 'models.dev',
          runtimeSources: expect.arrayContaining(['cron/cron-service.mjs:model']),
        }),
      ]),
    );
  });

  // ==========================================================================
  // Spec 3 follow-up (verify finding 1): every offered claude-* id must have a
  // Worker MODEL_REGISTRY rate entry (orion-worker/src/credits.ts). A missing
  // rate zero-bills silently: calculateCredits falls back to costUsd=0 and the
  // Worker skips the D1 write on credits===0 && costUsd===0 — and Invariant 4c
  // makes server metering the SOLE write path for orion-anthropic Credits
  // traffic. The gate cross-checks BOTH modes.
  // ==========================================================================

  it('fails when an offered claude id has no Worker MODEL_REGISTRY rate entry', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orion-worker-credits-'))
    // Real credits.ts minus the claude-opus-4-8 entry: the offered
    // claude-opus-4-8 / claude-opus-4-8[1m] rows must fail the cross-check.
    const creditsSource = readFileSync(join(ROOT, 'orion-worker', 'src', 'credits.ts'), 'utf8')
    const withoutOpus48 = creditsSource.replace(/^ {2}"claude-opus-4-8": \{[\s\S]*?^ {2}\},\n/m, '')
    expect(withoutOpus48).not.toContain('"claude-opus-4-8"')
    expect(withoutOpus48).toContain('"claude-opus-4-7"')
    const creditsPath = join(tempDir, 'credits.ts')
    writeFileSync(creditsPath, withoutOpus48)

    for (const modeArgs of [[], ['--pi-only']]) {
      const result = run([...modeArgs, '--worker-credits', creditsPath])
      expect(result.status, `mode=${modeArgs.join(' ') || 'default'}`).not.toBe(0)
      const report = JSON.parse(result.stdout)
      expect(report.ok).toBe(false)
      const joined = report.errors.join('\n')
      expect(joined).toContain('claude-opus-4-8')
      expect(joined).toContain('rate entry')
    }
  })

  it('normalizes date-suffixed claude ids before the rate cross-check (haiku cron default)', () => {
    // claude-haiku-4-5-20251001 (runtime-only) must map onto the Worker's
    // "claude-haiku-4-5" rate via the same date-suffix normalization the
    // Worker applies — the default run passing proves this (no error for it).
    const result = run()
    expect(result.status, result.stderr || result.stdout).toBe(0)
  })

  // ==========================================================================
  // `--pi-only` is a legacy no-op: it must produce the SAME all-Pi inventory as
  // the default run (counts DERIVED from the harvested registry, never
  // hard-coded), proving the argument changes nothing now that Pi is the only
  // runtime.
  // ==========================================================================

  it('--pi-only: every offered model routes Pi (0 SDK routes), claude ids via orion-anthropic', () => {
    const result = run(['--pi-only']);
    expect(result.status, result.stderr || result.stdout).toBe(0);
    const report = JSON.parse(result.stdout);

    expect(report.ok).toBe(true);
    // Derived, never literal: the flag-on contract is 0 SDK / all Pi.
    expect(report.totalCount).toBeGreaterThan(0);
    expect(report.routedSdkCount).toBe(0);
    expect(report.routedPiCount).toBe(report.totalCount);
    expect(report.models).toHaveLength(report.totalCount);
    expect(
      report.models.filter((model: { routeEngine: string }) => model.routeEngine !== 'pi'),
    ).toEqual([]);

    // Registry-`sdk` groups rewrite to the internal orion-anthropic provider:
    // suffix stripped off the wire modelId, wants1M mirrors the [1m] suffix,
    // tool surface stays flatten (anthropic-messages is not a strict
    // Responses-API validator). The registry's engine:'sdk' metadata is
    // intentionally NOT compared literally in this mode (store flip = Spec 9).
    expect(report.models).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'claude-sonnet-4-6[1m]',
          routeEngine: 'pi',
          provider: 'orion-anthropic',
          modelId: 'claude-sonnet-4-6',
          wants1M: true,
          toolSurface: 'flatten',
        }),
        expect.objectContaining({
          id: 'claude-sonnet-4-6',
          routeEngine: 'pi',
          provider: 'orion-anthropic',
          modelId: 'claude-sonnet-4-6',
          wants1M: false,
          toolSurface: 'flatten',
        }),
        expect.objectContaining({
          id: 'claude-opus-4-8[1m]',
          routeEngine: 'pi',
          provider: 'orion-anthropic',
          modelId: 'claude-opus-4-8',
          wants1M: true,
          toolSurface: 'flatten',
        }),
      ]),
    );

    // Pi-engine registry rows keep their exact provider/model identity.
    expect(report.models).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'openai/gpt-5.4-mini',
          routeEngine: 'pi',
          toolSurface: 'proxy',
        }),
      ]),
    );

    // Runtime-only inventory follows the same contract: the cron default
    // claude id routes orion-anthropic instead of SDK.
    expect(report.runtimeOnlyModels).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'claude-haiku-4-5-20251001',
          routeEngine: 'pi',
          provider: 'orion-anthropic',
          modelId: 'claude-haiku-4-5-20251001',
          wants1M: false,
        }),
      ]),
    );
  });

  it('fails when models.dev explicitly marks an offered Pi model tool_call=false', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orion-model-catalog-'));
    const catalog = JSON.parse(readFileSync(CATALOG, 'utf8'));
    catalog.openai.models['gpt-5.4-mini'].tool_call = false;
    const catalogPath = join(tempDir, 'models-catalog.json');
    writeFileSync(catalogPath, JSON.stringify(catalog));

    const result = run(['--catalog', catalogPath]);
    expect(result.status).not.toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.ok).toBe(false);
    expect(report.errors.join('\n')).toContain('openai/gpt-5.4-mini');
    expect(report.errors.join('\n')).toContain('tool_call=false');
  });

  it('fails when a catalog-missing offered model has no typed cited override evidence', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orion-model-overrides-'));
    const overridesPath = join(tempDir, 'empty-overrides.mjs');
    writeFileSync(
      overridesPath,
      'export const TOOL_CALL_CAPABILITY_OVERRIDES = Object.freeze({})\n',
    );

    const result = run(['--tool-overrides', overridesPath]);
    expect(result.status).not.toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.ok).toBe(false);
    expect(report.errors.join('\n')).toContain('openai-codex/gpt-5.4');
    expect(report.errors.join('\n')).toContain('cited tool-call override');
  });

  it('fails when a cited override omits typed API-family metadata', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orion-model-override-api-'));
    const overridesPath = join(tempDir, 'override.mjs');
    writeFileSync(
      overridesPath,
      `
      export const TOOL_CALL_CAPABILITY_OVERRIDES = {
        'openai-codex/gpt-5.4': {
          toolCall: true,
          source: 'https://platform.openai.com/docs/guides/function-calling',
          runtimeSource: '@earendil-works/pi-ai openai-codex-responses provider',
          evidence: 'Structured tools are supported.',
          reviewedAt: '2026-07-09',
        },
      }
    `,
    );
    const registryPath = join(tempDir, 'registry.ts');
    writeFileSync(
      registryPath,
      `
      export const MODEL_REGISTRY = {
        openaiCodex: {
          engine: 'pi',
          models: [{ id: 'openai-codex/gpt-5.4' }],
        },
      } as const
    `,
    );

    const result = run([
      '--registry',
      registryPath,
      '--tool-overrides',
      overridesPath,
      '--expected-sdk',
      '0',
      '--expected-pi',
      '1',
    ]);
    expect(result.status).not.toBe(0);
    expect(JSON.parse(result.stdout).errors.join('\n')).toContain(
      'openai-codex/gpt-5.4: cited override must declare API family openai-codex-responses',
    );
  });

  it('fails when override evidence does not use the routed provider official domain', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orion-model-override-domain-'));
    const overridesPath = join(tempDir, 'override.mjs');
    writeFileSync(
      overridesPath,
      `
      export const TOOL_CALL_CAPABILITY_OVERRIDES = {
        'openai-codex/gpt-5.4': {
          toolCall: true,
          apiFamily: 'openai-codex-responses',
          source: 'https://example.com/function-calling',
          runtimeSource: '@earendil-works/pi-ai openai-codex-responses provider',
          evidence: 'Structured tools are supported.',
          reviewedAt: '2026-07-09',
        },
      }
    `,
    );
    const registryPath = join(tempDir, 'registry.ts');
    writeFileSync(
      registryPath,
      `
      export const MODEL_REGISTRY = {
        openaiCodex: {
          engine: 'pi',
          models: [{ id: 'openai-codex/gpt-5.4' }],
        },
      } as const
    `,
    );

    const result = run([
      '--registry',
      registryPath,
      '--tool-overrides',
      overridesPath,
      '--expected-sdk',
      '0',
      '--expected-pi',
      '1',
    ]);
    expect(result.status).not.toBe(0);
    expect(JSON.parse(result.stdout).errors.join('\n')).toContain(
      'openai-codex/gpt-5.4: cited override source must use an official openai.com domain',
    );
  });

  it('fails when a production-only Pi background model lacks structured tools', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orion-runtime-model-catalog-'));
    const catalog = JSON.parse(readFileSync(CATALOG, 'utf8'));
    catalog.google.models['gemini-2.5-flash'].tool_call = false;
    const catalogPath = join(tempDir, 'models-catalog.json');
    writeFileSync(catalogPath, JSON.stringify(catalog));

    const result = run(['--catalog', catalogPath]);
    expect(result.status).not.toBe(0);
    expect(JSON.parse(result.stdout).errors.join('\n')).toContain(
      'google/gemini-2.5-flash: models.dev tool_call=false',
    );
  });

  it('fails when a model resolves through a different API family than its offered group contract', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orion-model-api-family-'));
    const registryPath = join(tempDir, 'chatSettingsStore.ts');
    writeFileSync(
      registryPath,
      `
      export const MODEL_REGISTRY = {
        xai: {
          engine: 'pi',
          models: [{ id: 'openai/gpt-5.4-mini' }],
        },
      } as const
    `,
    );

    const result = run(['--registry', registryPath, '--expected-sdk', '0', '--expected-pi', '1']);
    expect(result.status).not.toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.errors.join('\n')).toContain(
      'openai/gpt-5.4-mini: expected API family openai-completions for group xai, received openai-responses',
    );
  });
});
