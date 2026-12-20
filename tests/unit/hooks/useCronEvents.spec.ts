import { describe, expect, it } from 'vitest'

import {
  isKnownCronSideChannelEvent,
  normalizeCronUpdateEventPayload,
} from '@/hooks/useCronEvents'

describe('useCronEvents event normalization', () => {
  it('maps cron-service job event names to cronStore event names', () => {
    expect(
      normalizeCronUpdateEventPayload({
        type: 'cronJobFailed',
        jobId: 'cjob_1',
        error: 'spawn EBADF',
      }),
    ).toEqual({
      type: 'jobFailed',
      jobId: 'cjob_1',
      error: 'spawn EBADF',
    })

    expect(
      normalizeCronUpdateEventPayload({
        type: 'cronJobAutoDisabled',
        jobId: 'cjob_1',
      })?.type,
    ).toBe('jobAutoDisabled')
  })

  it('preserves existing cronStore event names', () => {
    expect(
      normalizeCronUpdateEventPayload({
        type: 'jobCompleted',
        jobId: 'cjob_2',
      })?.type,
    ).toBe('jobCompleted')
  })

  it('ignores known side-channel events handled by other listeners', () => {
    expect(normalizeCronUpdateEventPayload({ type: 'heartbeatError' })).toBeNull()
    expect(normalizeCronUpdateEventPayload({ type: 'heartbeatStatus' })).toBeNull()
    expect(normalizeCronUpdateEventPayload({ type: 'heartbeatCompleted' })).toBeNull()
    expect(normalizeCronUpdateEventPayload({ type: 'cronRunEvent' })).toBeNull()
    expect(normalizeCronUpdateEventPayload({ type: 'paraSync' })).toBeNull()
    expect(normalizeCronUpdateEventPayload({ type: 'memoryScanCompleted' })).toBeNull()

    expect(isKnownCronSideChannelEvent('heartbeatError')).toBe(true)
    expect(isKnownCronSideChannelEvent('heartbeatStatus')).toBe(true)
    expect(isKnownCronSideChannelEvent('heartbeatCompleted')).toBe(true)
    expect(isKnownCronSideChannelEvent('cronRunEvent')).toBe(true)
    expect(isKnownCronSideChannelEvent('paraSync')).toBe(true)
    expect(isKnownCronSideChannelEvent('memoryScanCompleted')).toBe(true)
  })
})
