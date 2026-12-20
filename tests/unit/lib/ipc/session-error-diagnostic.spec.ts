import { describe, expect, it } from 'vitest'

import { buildStreamingErrorTelemetry } from '@/lib/sdk/streaming-session/tauri-event-handlers'

const diagnostic = {
  registrationVersion: 1,
  stage: 'pi-session:fresh',
  route: 'openai/gpt-5.4',
  apiFamily: 'openai-responses',
  expectedToolCount: 3,
  registeredToolCount: 0,
  activeToolCount: 0,
  sdkToolCount: 0,
  toolNameFingerprint: 'abc123',
  toolNames: ['read', 'mcp__orion__query_para'],
  cacheReuse: false,
}

describe('Pi tool-surface error diagnostics', () => {
  it('omits user/session identifiers and raw messages from mismatch telemetry', () => {
    const telemetry = buildStreamingErrorTelemetry({
      requestId: 'req_secret',
      code: 'PI_TOOL_SURFACE_MISMATCH',
      message: 'raw secret should not be copied',
      recoverable: false,
      diagnostic,
    }, 'conversation_secret')

    expect(telemetry.tags).not.toHaveProperty('conversation_id')
    expect(telemetry.extra).not.toHaveProperty('requestId')
    expect(telemetry.extra).not.toHaveProperty('rawMessage')
    expect(telemetry.extra).not.toHaveProperty('toolNames')
    expect(telemetry.extra).toMatchObject({
      expectedToolCount: 3,
      toolNameFingerprint: 'abc123',
    })
  })
})
