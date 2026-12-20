// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  HostActivationGateError,
  createHostActivationGate,
} from '../../../../src-tauri/sidecar/protocol/host-activation-gate.mjs';

const generation = 17;

function activationCommand(
  requestId = 'activate-17',
  processGeneration = generation,
) {
  return {
    type: 'activate',
    requestId,
    processGeneration,
  };
}

function gate(overrides: Record<string, unknown> = {}) {
  return createHostActivationGate({
    processGeneration: String(generation),
    onActivate: vi.fn(),
    onShutdown: vi.fn(),
    ...overrides,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('host activation gate', () => {
  it('moves Prepared to Activated and returns the exact correlated success ack', async () => {
    const onActivate = vi.fn();
    const activationGate = gate({ onActivate });

    const result = await activationGate.handleCommand(activationCommand());

    expect(result).toEqual({
      handled: true,
      response: {
        type: 'ack',
        command: 'activate',
        requestId: 'activate-17',
        ok: true,
        processGeneration: generation,
      },
    });
    expect(Object.keys(result.response!)).toEqual([
      'type',
      'command',
      'requestId',
      'ok',
      'processGeneration',
    ]);
    expect(onActivate).toHaveBeenCalledTimes(1);
    expect(onActivate).toHaveBeenCalledWith();
    expect(activationGate.phase()).toBe('activated');
    expect(activationGate.isActivated()).toBe(true);
  });

  it('coalesces concurrent and later exact duplicates without rerunning activation', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const onActivate = vi.fn(() => pending);
    const activationGate = gate({ onActivate });
    const command = activationCommand();

    const first = activationGate.handleCommand(command);
    const duplicateWhileActivating = activationGate.handleCommand({ ...command });
    expect(onActivate).toHaveBeenCalledTimes(1);

    release();
    const [firstResult, duplicateResult] = await Promise.all([
      first,
      duplicateWhileActivating,
    ]);
    const duplicateAfterActivation = await activationGate.handleCommand({ ...command });

    expect(duplicateResult.response).toBe(firstResult.response);
    expect(duplicateAfterActivation.response).toBe(firstResult.response);
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it('returns an exact negative correlated ack when activation fails', async () => {
    const onActivate = vi.fn(() => {
      throw new Error('provider token=must-not-escape');
    });
    const activationGate = gate({ onActivate });
    const command = activationCommand();

    const result = await activationGate.handleCommand(command);
    const duplicate = await activationGate.handleCommand({ ...command });

    expect(result).toEqual({
      handled: true,
      response: {
        type: 'ack',
        command: 'activate',
        requestId: 'activate-17',
        ok: false,
        processGeneration: generation,
      },
    });
    expect(Object.keys(result.response!)).toHaveLength(5);
    expect(duplicate.response).toBe(result.response);
    expect(onActivate).toHaveBeenCalledTimes(1);
    expect(activationGate.phase()).toBe('failed');
    expect(activationGate.isActivated()).toBe(false);
    await expect(
      activationGate.handleCommand({ type: 'runNow', jobId: 'job-1' }),
    ).rejects.toMatchObject({ code: 'HOST_ACTIVATION_GATE_FAILED' });
  });

  it('allows no ordinary command through before activation', async () => {
    const activationGate = gate();

    await expect(
      activationGate.handleCommand({ type: 'runNow', jobId: 'job-1' }),
    ).rejects.toMatchObject({ code: 'COMMAND_BEFORE_ACTIVATION' });
    expect(activationGate.phase()).toBe('failed');
  });

  it('passes ordinary commands through only after an exact activation', async () => {
    const activationGate = gate();
    await activationGate.handleCommand(activationCommand());

    await expect(
      activationGate.handleCommand({ type: 'runNow', jobId: 'job-1' }),
    ).resolves.toEqual({ handled: false, response: null });
  });

  it('allows only the exact uncorrelated shutdown escape hatch while prepared', async () => {
    const onShutdown = vi.fn();
    const activationGate = gate({ onShutdown });

    const first = await activationGate.handleCommand({ type: 'shutdown' });
    const duplicate = await activationGate.handleCommand({ type: 'shutdown' });

    expect(first).toEqual({ handled: true, response: null });
    expect(duplicate).toEqual(first);
    expect(onShutdown).toHaveBeenCalledTimes(1);
    expect(activationGate.phase()).toBe('shutdown');
  });

  it('rejects extra shutdown fields without exposing their values', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const secret = 'token=shutdown-secret';
    const activationGate = gate();

    const rejection = activationGate.handleCommand({
      type: 'shutdown',
      payload: secret,
    });

    await expect(rejection).rejects.toMatchObject({
      code: 'SHUTDOWN_COMMAND_MALFORMED',
    });
    await expect(rejection).rejects.not.toThrow(secret);
    expect(consoleError).not.toHaveBeenCalled();
    expect(activationGate.phase()).toBe('failed');
  });

  it.each([
    ['empty request id', activationCommand('')],
    ['missing request id', { type: 'activate', processGeneration: generation }],
    ['string generation', activationCommand('activate-17', '17' as unknown as number)],
    ['zero generation', activationCommand('activate-17', 0)],
    ['unsafe generation', activationCommand('activate-17', Number.MAX_SAFE_INTEGER + 1)],
    ['wrong generation', activationCommand('activate-17', generation + 1)],
  ])('fails closed for %s', async (_label, command) => {
    const activationGate = gate();

    await expect(activationGate.handleCommand(command)).rejects.toBeInstanceOf(
      HostActivationGateError,
    );
    expect(activationGate.phase()).toBe('failed');
    expect(activationGate.isActivated()).toBe(false);
  });

  it('rejects an activate envelope with extra fields and never logs payload secrets', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
    const onActivate = vi.fn();
    const secret = 'sk-ant-secret-payload';
    const activationGate = gate({ onActivate });

    const rejection = activationGate.handleCommand({
      ...activationCommand(),
      credential: secret,
    });

    await expect(rejection).rejects.toMatchObject({
      code: 'ACTIVATION_COMMAND_MALFORMED',
    });
    await expect(rejection).rejects.not.toThrow(secret);
    expect(onActivate).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
    expect(consoleLog).not.toHaveBeenCalled();
    expect(activationGate.phase()).toBe('failed');
  });

  it.each(['', '0', '01', '1.0', '9007199254740992'])(
    'rejects non-canonical process-generation env value %j',
    (processGeneration) => {
      expect(() =>
        createHostActivationGate({
          processGeneration,
          onActivate: vi.fn(),
          onShutdown: vi.fn(),
        }),
      ).toThrowError(
        expect.objectContaining({ code: 'PROCESS_GENERATION_INVALID' }),
      );
    },
  );

  it('makes a conflicting activation identity a sticky failure', async () => {
    const activationGate = gate();
    await activationGate.handleCommand(activationCommand());

    await expect(
      activationGate.handleCommand(activationCommand('different-request')),
    ).rejects.toMatchObject({ code: 'ACTIVATION_IDENTITY_CONFLICT' });
    expect(activationGate.phase()).toBe('failed');
    expect(activationGate.isActivated()).toBe(false);
    await expect(
      activationGate.handleCommand({ type: 'runNow' }),
    ).rejects.toMatchObject({ code: 'HOST_ACTIVATION_GATE_FAILED' });

    await expect(
      activationGate.handleCommand(activationCommand()),
    ).rejects.toMatchObject({ code: 'HOST_ACTIVATION_GATE_FAILED' });
  });

  it('never replays a positive activation ack after shutdown', async () => {
    const activationGate = gate();
    await activationGate.handleCommand(activationCommand());
    await activationGate.handleCommand({ type: 'shutdown' });

    await expect(
      activationGate.handleCommand(activationCommand()),
    ).rejects.toMatchObject({ code: 'HOST_ACTIVATION_GATE_CLOSED' });
  });

  it('installs activation single-flight before a synchronous callback can re-enter', async () => {
    let activationGate: ReturnType<typeof createHostActivationGate>;
    let reentrant: Promise<{
      handled: boolean;
      response: Record<string, unknown> | null;
    }> | null = null;
    const command = activationCommand();
    const onActivate = vi.fn(() => {
      reentrant = activationGate.handleCommand({ ...command });
    });
    activationGate = gate({ onActivate });

    const first = activationGate.handleCommand(command);
    const [firstResult, reentrantResult] = await Promise.all([
      first,
      reentrant!,
    ]);

    expect(reentrantResult.response).toBe(firstResult.response);
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it('installs shutdown single-flight before a synchronous callback can re-enter', async () => {
    let activationGate: ReturnType<typeof createHostActivationGate>;
    let reentrant: Promise<{
      handled: boolean;
      response: Record<string, unknown> | null;
    }> | null = null;
    const onShutdown = vi.fn(() => {
      reentrant = activationGate.handleCommand({ type: 'shutdown' });
    });
    activationGate = gate({ onShutdown });

    const first = activationGate.handleCommand({ type: 'shutdown' });
    const [firstResult, reentrantResult] = await Promise.all([
      first,
      reentrant!,
    ]);

    expect(reentrantResult).toBe(firstResult);
    expect(onShutdown).toHaveBeenCalledTimes(1);
  });
});
