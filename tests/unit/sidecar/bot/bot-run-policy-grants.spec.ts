/**
 * 2026-11 permission audit, item 6: bot (Telegram/Discord) runs must load the
 * user's GLOBAL path grants exactly like cron and autopilot do. Before the
 * fix `buildBotQueryCommand` loaded the global rule snapshot but passed no
 * pathGrants, so "Always allow this folder everywhere" never reached a bot
 * run while it did reach every other background run.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mocks = vi.hoisted(() => ({
  loadBackgroundRuleSnapshot: vi.fn(() => [] as unknown[]),
  loadBackgroundPathGrantSnapshot: vi.fn(() => [] as unknown[]),
}));

vi.mock('../../../../src-tauri/sidecar/permissions/rule-snapshot-store.mjs', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadBackgroundRuleSnapshot: mocks.loadBackgroundRuleSnapshot,
  loadBackgroundPathGrantSnapshot: mocks.loadBackgroundPathGrantSnapshot,
}));

import { buildBotQueryCommand } from '../../../../src-tauri/sidecar/bot/bot-service.mjs';
import { createRunPolicyContext } from '../../../../src-tauri/sidecar/permissions/run-policy-context.mjs';

const roots: string[] = [];
afterAll(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});
function makeRoot() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orion-bot-grants-')));
  roots.push(root);
  return root;
}

describe('bot run authority — path grants', () => {
  beforeEach(() => {
    mocks.loadBackgroundRuleSnapshot.mockReset().mockReturnValue([]);
    mocks.loadBackgroundPathGrantSnapshot.mockReset().mockReturnValue([]);
  });

  it('loads the global path-grant snapshot (same scope as the rules) and carries it', () => {
    const root = makeRoot();
    const grant = {
      resourcePath: join(root, 'shared'),
      capability: 'read',
      kind: 'directory',
      recursive: true,
      scopeKind: 'global',
      projectPath: '__global__',
    };
    mocks.loadBackgroundPathGrantSnapshot.mockReturnValue([grant]);

    const command = buildBotQueryCommand({
      prompt: 'hello',
      conversationId: 'bot_telegram_1_2',
      platform: 'telegram',
      vaultRoot: root,
    });

    expect(mocks.loadBackgroundPathGrantSnapshot).toHaveBeenCalledWith({ projectPath: null });
    expect(command.options.runPolicyContext.pathGrants).toEqual([grant]);
    // The child re-brands the raw authority: the grant must survive it.
    const branded = createRunPolicyContext(command.options.runPolicyContext);
    expect(branded.pathGrants).toEqual([grant]);
  });

  it('with no grants the authority still brands (fresh profile)', () => {
    const root = makeRoot();
    const command = buildBotQueryCommand({
      prompt: 'hello',
      conversationId: 'bot_discord_1_2',
      platform: 'discord',
      vaultRoot: root,
    });
    expect(command.options.runPolicyContext.pathGrants).toEqual([]);
    expect(() => createRunPolicyContext(command.options.runPolicyContext)).not.toThrow();
  });
});
