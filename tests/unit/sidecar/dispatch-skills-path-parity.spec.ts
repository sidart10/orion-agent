import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { buildAutopilotSkillsPaths } from '../../../src-tauri/sidecar/autopilot/skill-paths.mjs';
import { skillDiscoveryRootsFor, userSkillsDirFor } from '../../../src-tauri/sidecar/lib/paths.mjs';

function sourceFile(...segments: string[]) {
  return readFileSync(join(__dirname, '../../..', ...segments), 'utf8');
}

describe('Pi dispatch user-skills path parity', () => {
  it('chat, cron, and autopilot derive user skills from userSkillsDirFor', () => {
    const orionDir = '/app/orion';
    const vaultRoot = '/vault';
    const canonicalUserSkillsDir = userSkillsDirFor(vaultRoot);

    expect(skillDiscoveryRootsFor(orionDir, vaultRoot)).toContain(canonicalUserSkillsDir);
    expect(buildAutopilotSkillsPaths(orionDir, vaultRoot)).toContain(canonicalUserSkillsDir);

    const chatSource = sourceFile('src-tauri/sidecar/engine/pi-session-host.mjs');
    const cronSource = sourceFile('src-tauri/sidecar/cron/cron-service.mjs');
    const autopilotDispatcherSource = sourceFile('src-tauri/sidecar/autopilot/dispatcher.mjs');
    const autopilotPathSource = sourceFile('src-tauri/sidecar/autopilot/skill-paths.mjs');

    expect(chatSource).toContain('skillDiscoveryRootsFor(ctx.orionDir, ctx.orionHome)');
    expect(cronSource).toContain('skillDiscoveryRootsFor(');
    expect(autopilotDispatcherSource).toContain('buildAutopilotSkillsPaths(orionDir, vaultRoot)');
    expect(autopilotPathSource).toContain('skillDiscoveryRootsFor(orionDir, vaultRoot)');

    const oldBareUserSkillsPattern =
      /join\((?:ctx\.orionHome|vaultRoot|getOrionHome\(\))\s*,\s*["']skills["']\)/;
    expect(chatSource).not.toMatch(oldBareUserSkillsPattern);
    expect(cronSource).not.toMatch(oldBareUserSkillsPattern);
    expect(autopilotDispatcherSource).not.toMatch(oldBareUserSkillsPattern);
    expect(autopilotPathSource).not.toMatch(oldBareUserSkillsPattern);
  });
});
