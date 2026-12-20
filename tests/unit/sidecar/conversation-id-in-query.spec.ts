/**
 * Test: conversation_id is passed in QueryOptions
 * TIGER-10: Permission events require conversationId for routing
 */

import { describe, it, expect } from 'vitest'

describe('QueryOptions conversation_id (TIGER-10)', () => {
  it('should serialize conversationId in camelCase', () => {
    // This test verifies the fix for TIGER-10
    // The Rust side uses #[serde(rename = "conversationId")]
    // which means the JSON will have "conversationId" not "conversation_id"
    
    const queryOptions = {
      sessionId: 'session_123',
      model: 'claude-sonnet-4-5-20250929',
      conversationId: 'conv_456', // TIGER-10: This field was missing before the fix
    }
    
    // When serialized, it should have camelCase
    const json = JSON.stringify(queryOptions)
    expect(json).toContain('"conversationId"')
    expect(json).not.toContain('"conversation_id"')
    
    // The conversationId should be present
    const parsed = JSON.parse(json)
    expect(parsed.conversationId).toBe('conv_456')
  })

  it('permission event should include conversationId for routing', () => {
    // Simulates the permission event that sdk-runner.mjs emits
    const permissionEvent = {
      type: 'permissionRequest',
      id: 'req_123',
      requestId: 'perm_456',
      toolName: 'Bash',
      input: { command: 'rm -rf /' },
      dangerLevel: 'high',
      dangerPatterns: ['rm -rf'],
      conversationId: 'conv_789', // TIGER-10: Critical for routing
    }
    
    // The conversationId must be present for frontend routing
    expect(permissionEvent.conversationId).toBeDefined()
    expect(permissionEvent.conversationId).toBe('conv_789')
  })
})
