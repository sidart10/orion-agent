import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('pre-created run access profiles', () => {
  it('removes the dead Claude helper while autopilot uses minted Pi authority', () => {
    const source = readFileSync(join(process.cwd(), 'src-tauri/sidecar/query/handler.mjs'), 'utf8');
    expect(source).not.toContain('runClaudeForPrecreatedRun');

    const dispatcher = readFileSync(
      join(process.cwd(), 'src-tauri/sidecar/autopilot/dispatcher.mjs'),
      'utf8',
    );
    expect(dispatcher).toContain('loadBackgroundRuleSnapshot');
    expect(dispatcher).toContain('mintBackgroundRunPolicyContext');
    expect(dispatcher).toContain('activeRules,');
    expect(dispatcher).toContain('preCreatedTaskRunId: taskRunId');
    expect(dispatcher).not.toContain('runClaudeForPrecreatedRun');
  });
});
