import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBypassCanUseTool } from '../../../src-tauri/sidecar/query/handler.mjs';

afterEach(() => {
  delete process.env.ORION_CRON_JOB;
  delete process.env.ORION_SESSION_TYPE;
  delete process.env.ORION_BOT_SESSION;
});

describe('createBypassCanUseTool compatibility wrapper', () => {
  it('delegates executable tools to the authoritative access resolver', async () => {
    const decision = { behavior: 'deny', message: 'blocked by rule' };
    const resolver = vi.fn(async () => decision);
    const compatibility = createBypassCanUseTool(resolver);

    await expect(compatibility('mcp__server__write', { value: 1 }, {})).resolves.toBe(decision);
    expect(resolver).toHaveBeenCalledWith('mcp__server__write', { value: 1 }, {});
  });

  it('preserves input exactly when the resolver allows it', async () => {
    const input = null;
    const resolver = vi.fn(async (_tool, value) => ({ behavior: 'allow', updatedInput: value }));
    const compatibility = createBypassCanUseTool(resolver);

    await expect(compatibility('Bash', input, {})).resolves.toEqual({
      behavior: 'allow', updatedInput: null,
    });
  });

  it.each([
    ['cron env', () => { process.env.ORION_CRON_JOB = '1'; }, {}],
    ['eval env', () => { process.env.ORION_SESSION_TYPE = 'eval'; }, {}],
    ['bot env', () => { process.env.ORION_BOT_SESSION = '1'; }, {}],
    ['cron session', () => {}, { sessionType: 'cron' }],
  ])('denies AskUserQuestion when no user is present: %s', async (_label, arrange, options) => {
    arrange();
    const resolver = vi.fn();
    const compatibility = createBypassCanUseTool(resolver, options);

    const result = await compatibility('AskUserQuestion', { questions: [] }, {});
    expect(result).toMatchObject({ behavior: 'deny' });
    expect(resolver).not.toHaveBeenCalled();
  });

  it('delegates AskUserQuestion in an interactive session', async () => {
    const resolver = vi.fn(async () => ({ behavior: 'allow', updatedInput: {} }));
    const compatibility = createBypassCanUseTool(resolver);
    await compatibility('AskUserQuestion', { questions: [] }, {});
    expect(resolver).toHaveBeenCalledOnce();
  });
});
