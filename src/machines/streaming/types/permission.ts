/**
 * Permission Types
 * Extracted from streamingMachine.ts (TD-007)
 *
 * Permission request and history type definitions.
 */

// =============================================================================
// Permission Types (Phase 5: Epic A2)
// =============================================================================

/**
 * #587 Phase C (D2): one local-filesystem obligation a prompt covers.
 * `scopes` is what the runtime OFFERS for this resource; Phase C1 offers
 * `once` only, so the UI renders no "Always allow" for path prompts.
 */
export interface ResourceObligation {
  capability: 'read' | 'write' | 'delete'
  presentedPath: string
  resolvedPath: string
  scopes: Array<'once' | 'project' | 'global'>
}

export interface PermissionRequest {
  requestId: string
  toolId: string
  /** #587 Phase C: present only for local-filesystem prompts. */
  resourceObligations?: ResourceObligation[] | null
  toolName: string
  toolKey?: string
  serverName?: string
  projectPath?: string
  /** Access profile the session was in when it asked (B6, #587) */
  accessMode?: 'sandboxed' | 'unrestricted'
  input: unknown
  dangerLevel: 'low' | 'medium' | 'high'
  dangerPatterns: string[]
  /** Conversation ID for filtering in FloatingPermissionOverlay */
  conversationId?: string
}

export interface PermissionHistoryEntry {
  requestId: string
  toolName: string
  decision: 'allow' | 'deny' | 'memory_hit'
  timestamp: number
  memorySource?: 'project' | 'global'
}
