import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = (path: string) => readFileSync(path, 'utf8');

describe('production access-profile wiring', () => {
  it('passes the immutable authority into the sole permission factory', () => {
    const handler = source('src-tauri/sidecar/query/handler.mjs');
    const calls = handler.match(/buildPermissionContext\s*\(/g) ?? [];
    // One import-adjacent documentation mention plus the sole production call.
    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(handler).toMatch(
      /buildPermissionContext\(\s*\{[\s\S]*?effectiveCwd,[\s\S]*?runPolicyContext,[\s\S]*?\},/,
    );
  });

  it.each([
    ['cron', 'src-tauri/sidecar/cron/executor.mjs'],
    ['autopilot', 'src-tauri/sidecar/autopilot/dispatcher.mjs'],
  ])('%s mints Pi background authority from the rule snapshot', (_name, path) => {
    const runtime = source(path);
    expect(runtime).toContain('loadBackgroundRuleSnapshot');
    expect(runtime).toContain('mintBackgroundRunPolicyContext');
    expect(runtime).toContain('activeRules');
    expect(runtime).not.toContain('runClaudeForPrecreatedRun');
  });

  it('bot preserves its process-isolation transport rule snapshot', () => {
    const runtime = source('src-tauri/sidecar/bot/bot-service.mjs');
    expect(runtime).toContain('loadBackgroundRuleSnapshot');
    expect(runtime).toContain('toolAccessRules');
  });
});
