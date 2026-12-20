import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  unlistenRestarted: vi.fn(),
  unlistenRequired: vi.fn(),
}))

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }))

import {
  CREDENTIALS_SIDECAR_RECOVERY_REQUIRED_EVENT,
  CREDENTIALS_SIDECAR_RESTARTED_EVENT,
  consumeAuthLifecycleRecoveryOutcome,
  subscribeToAuthLifecycleRecoveryEvents,
  trackAuthLifecycleRecoveryBinding,
} from '@/lib/ipc/credentials'

describe('credential auth lifecycle recovery events', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('forwards only the first exact outcome for a tracked auth binding', async () => {
    const callbacks = new Map<string, (event: { payload: unknown }) => void>()
    mocks.listen.mockImplementation(async (
      eventName: string,
      callback: (event: { payload: unknown }) => void,
    ) => {
      callbacks.set(eventName, callback)
      return eventName === CREDENTIALS_SIDECAR_RESTARTED_EVENT
        ? mocks.unlistenRestarted
        : mocks.unlistenRequired
    })
    const onRecovered = vi.fn()
    const onRecoveryRequired = vi.fn()
    const recoveredBinding = {
      attemptId: '20000000-0000-4000-8000-000000000002',
      generation: '1700000000001',
    }
    const exhaustedBinding = {
      attemptId: '30000000-0000-4000-8000-000000000003',
      generation: '1700000000002',
    }
    const releaseRecovered = trackAuthLifecycleRecoveryBinding(recoveredBinding)
    const releaseExhausted = trackAuthLifecycleRecoveryBinding(exhaustedBinding)

    const unlisten = await subscribeToAuthLifecycleRecoveryEvents({
      onRecovered,
      onRecoveryRequired,
    })

    callbacks.get(CREDENTIALS_SIDECAR_RESTARTED_EVENT)?.({
      payload: { generation: 12 },
    })
    callbacks.get(CREDENTIALS_SIDECAR_RESTARTED_EVENT)?.({
      payload: { generation: 13, recoveredCommittedGeneration: 11, extra: true },
    })
    callbacks.get(CREDENTIALS_SIDECAR_RESTARTED_EVENT)?.({
      payload: { generation: 13, recoveredCommittedGeneration: 11 },
    })
    callbacks.get(CREDENTIALS_SIDECAR_RESTARTED_EVENT)?.({
      payload: {
        attemptId: '40000000-0000-4000-8000-000000000004',
        requestedGeneration: recoveredBinding.generation,
        generation: 13,
        recoveredCommittedGeneration: 11,
      },
    })
    callbacks.get(CREDENTIALS_SIDECAR_RESTARTED_EVENT)?.({
      payload: {
        attemptId: recoveredBinding.attemptId,
        requestedGeneration: recoveredBinding.generation,
        generation: 13,
        recoveredCommittedGeneration: 11,
      },
    })
    callbacks.get(CREDENTIALS_SIDECAR_RECOVERY_REQUIRED_EVENT)?.({
      payload: {
        attemptId: recoveredBinding.attemptId,
        requestedGeneration: recoveredBinding.generation,
        committedGeneration: 11,
        degradation: {
          failedPhase: 'forwardRecovery',
          code: 'AUTH_LIFECYCLE_FORWARD_RECOVERY_EXHAUSTED',
          recoveryState: 'exhausted',
          retryable: false,
          message: 'Automatic recovery is exhausted',
        },
      },
    })
    callbacks.get(CREDENTIALS_SIDECAR_RECOVERY_REQUIRED_EVENT)?.({
      payload: {
        attemptId: exhaustedBinding.attemptId,
        requestedGeneration: exhaustedBinding.generation,
        committedGeneration: 12,
        degradation: {
          failedPhase: 'forwardRecovery',
          code: 'AUTH_LIFECYCLE_FORWARD_RECOVERY_EXHAUSTED',
          recoveryState: 'exhausted',
          retryable: false,
          message: 'Second recovery is exhausted',
        },
      },
    })

    expect(onRecovered).toHaveBeenCalledOnce()
    expect(onRecovered).toHaveBeenCalledWith({
      attemptId: recoveredBinding.attemptId,
      requestedGeneration: recoveredBinding.generation,
      generation: 13,
      recoveredCommittedGeneration: 11,
    })
    expect(onRecoveryRequired).toHaveBeenCalledOnce()
    expect(onRecoveryRequired).toHaveBeenCalledWith({
      attemptId: exhaustedBinding.attemptId,
      requestedGeneration: exhaustedBinding.generation,
      committedGeneration: 12,
      degradation: {
        failedPhase: 'forwardRecovery',
        code: 'AUTH_LIFECYCLE_FORWARD_RECOVERY_EXHAUSTED',
        recoveryState: 'exhausted',
        retryable: false,
        message: 'Second recovery is exhausted',
      },
    })

    expect(consumeAuthLifecycleRecoveryOutcome(recoveredBinding, 11)).toMatchObject({
      status: 'matched',
      outcome: { status: 'recovered' },
    })
    expect(consumeAuthLifecycleRecoveryOutcome(exhaustedBinding, 11)).toMatchObject({
      status: 'committedGenerationMismatch',
      outcome: { status: 'exhausted' },
    })
    const retrackedRecovered = trackAuthLifecycleRecoveryBinding(recoveredBinding)
    const retrackedExhausted = trackAuthLifecycleRecoveryBinding(exhaustedBinding)
    retrackedRecovered()
    retrackedExhausted()

    releaseRecovered()
    releaseExhausted()

    unlisten()
    expect(mocks.unlistenRestarted).toHaveBeenCalledOnce()
    expect(mocks.unlistenRequired).toHaveBeenCalledOnce()
  })
})
