import { describe, expect, it } from 'vitest';

import { getToolHardDenyReason } from '../../../../src-tauri/sidecar/permissions/hard-floor.mjs';

describe('dangerous-operation hard floor', () => {
  it.each(['Bash', 'bash'])('hard-denies destructive commands through %s', (toolName) => {
    expect(
      getToolHardDenyReason(toolName, { command: 'rm -rf /tmp/data' }),
    ).toMatch(/dangerous/i);
  });

  it.each([
    'rm -f -r /tmp/data',
    'git -C /tmp/repo reset --hard HEAD~1',
    'git push -f origin main',
    'chmod 0777 /private/data',
    'dd of=/dev/disk4 if=/dev/zero',
    '/sbin/mkfs.ext4 /dev/sda1',
    'DROP DATABASE production',
  ])('hard-denies adversarial spelling %s', (command) => {
    expect(getToolHardDenyReason('bash', { command })).toMatch(/dangerous/i);
  });

  it('classifies destructive command inputs for MCP executors', () => {
    expect(
      getToolHardDenyReason('execute_command', {
        command: 'git -C /tmp/repo clean -f -d',
      }),
    ).toMatch(/dangerous/i);
  });

  it('hard-denies explicit sandbox bypass requests', () => {
    expect(
      getToolHardDenyReason('bash', {
        command: 'pwd',
        dangerouslyDisableSandbox: true,
      }),
    ).toMatch(/sandbox bypass/i);
  });

  it.each(['pwd', 'git status', 'git push origin feature'])('does not hard-deny %s', (command) => {
    expect(getToolHardDenyReason('bash', { command })).toBeNull();
  });
});
