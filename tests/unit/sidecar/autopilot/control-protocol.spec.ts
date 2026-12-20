import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const runnerSource = readFileSync(
  join(repoRoot, 'src-tauri/sidecar/sdk-runner.mjs'),
  'utf8',
);
const routingSource = readFileSync(
  join(repoRoot, 'src-tauri/src/sidecar/registry/routing.rs'),
  'utf8',
);

function commandCase(type: string, nextType: string): string {
  const start = runnerSource.indexOf(`case "${type}":`);
  const end = runnerSource.indexOf(`case "${nextType}":`, start + 1);
  expect(start, `missing ${type} command case`).toBeGreaterThan(-1);
  expect(end, `missing ${nextType} command case after ${type}`).toBeGreaterThan(start);
  return runnerSource.slice(start, end);
}

describe('autopilot control acknowledgment protocol', () => {
  it.each([
    ['fireAutopilot', 'acceptAutopilotProposal', 'autopilotFired'],
    [
      'acceptAutopilotProposal',
      'dismissAutopilotProposal',
      'autopilotProposalAccepted',
    ],
    ['dismissAutopilotProposal', 'plugin_install', 'autopilotProposalDismissed'],
  ])('%s emits one correlated success or failure receipt', (type, nextType, eventType) => {
    const source = commandCase(type, nextType);
    expect(source).toContain(`type: "${eventType}"`);
    expect(source).toContain('id: cmdId || null');
    expect(source).toContain('success: true');
    expect(source).toContain('success: false');
    expect(source).toContain('error: String(err?.message ?? err)');
  });

  it('routes all three receipts to the pending control waiter', () => {
    const start = routingSource.indexOf('SidecarEvent::AutopilotFired { id, .. }');
    const end = routingSource.indexOf('SidecarEvent::PermissionPrepared', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const source = routingSource.slice(start, end);
    expect(source).toContain('SidecarEvent::AutopilotProposalAccepted { id, .. }');
    expect(source).toContain('SidecarEvent::AutopilotProposalDismissed { id, .. }');
    expect(source).toContain('handle.route_response(id, response_json).await');
  });

  it('uses the global app handle for windowless task-run lifecycle events', () => {
    const createdStart = routingSource.indexOf('SidecarEvent::TaskRunCreated {');
    const statusStart = routingSource.indexOf(
      'SidecarEvent::TaskRunStatusChanged {',
      createdStart,
    );
    const messagesStart = routingSource.indexOf(
      'SidecarEvent::TaskRunMessageAppended {',
      statusStart,
    );
    const created = routingSource.slice(createdStart, statusStart);
    const status = routingSource.slice(statusStart, messagesStart);

    expect(created).toContain('resolve_app_handle(sidecars).await');
    expect(status).toContain('resolve_app_handle(sidecars).await');
    expect(created).not.toContain('find_map(|h| h.get_window()');
    expect(status).not.toContain('find_map(|h| h.get_window()');
  });
});
