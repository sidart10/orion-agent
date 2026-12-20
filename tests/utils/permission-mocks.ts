/**
 * Permission UI Test Mocks and Factories
 *
 * Shared mock factories for permission-related component tests.
 * Used across PermissionBlock, PermissionCollapsed, PermissionExpanded, etc.
 */

import type { PermissionResponse } from '@/components/chat/permission/types'

// Combined PermissionRequest type for test mocks
// (combines fields from both IPC and streaming machine versions)
export interface PermissionRequest {
  requestId: string
  toolId: string
  toolName: string
  input: Record<string, unknown>
  dangerLevel: 'low' | 'medium' | 'high'
  dangerPatterns: string[]
  conversationId?: string
  toolKey?: string
  serverName?: string
  projectPath?: string
  accessMode?: 'sandboxed' | 'unrestricted'
}

// Re-export ToolMemoryScope as local type (not exported from permission module)
export type ToolMemoryScope = 'session' | 'permanent'

/**
 * Danger level type alias for test clarity
 */
export type DangerLevel = 'low' | 'medium' | 'high'

/**
 * Create a mock permission request with sensible defaults
 *
 * @param overrides - Partial fields to override defaults
 * @returns Complete PermissionRequest object
 *
 * @example
 * ```typescript
 * const request = createMockPermissionRequest({ dangerLevel: 'high' })
 * ```
 */
export function createMockPermissionRequest(
  overrides?: Partial<PermissionRequest>
): PermissionRequest {
  const timestamp = Date.now()
  return {
    requestId: `req_${timestamp}_${Math.random().toString(36).slice(2, 8)}`,
    toolName: 'Bash',
    toolId: `tool_${timestamp}`,
    conversationId: `conv_${timestamp}`,
    input: { command: 'ls -la' },
    dangerLevel: 'low',
    dangerPatterns: [],
    ...overrides,
  }
}

/**
 * Create a high danger permission request (rm -rf, sudo, etc.)
 *
 * @returns PermissionRequest with high danger level
 */
export function createHighDangerRequest(): PermissionRequest {
  return createMockPermissionRequest({
    toolName: 'Bash',
    input: { command: 'rm -rf /tmp/cache' },
    dangerLevel: 'high',
    dangerPatterns: ['rm -rf'],
  })
}

/**
 * Create a medium danger permission request (file writes, etc.)
 *
 * @returns PermissionRequest with medium danger level
 */
export function createMediumDangerRequest(): PermissionRequest {
  return createMockPermissionRequest({
    toolName: 'Write',
    input: {
      file_path: '/src/index.ts',
      content: 'export const app = createApp();',
    },
    dangerLevel: 'medium',
  })
}

/**
 * Create a low danger permission request (read, grep, etc.)
 *
 * @returns PermissionRequest with low danger level
 */
export function createLowDangerRequest(): PermissionRequest {
  return createMockPermissionRequest({
    toolName: 'Grep',
    input: { pattern: 'TODO', path: 'src/' },
    dangerLevel: 'low',
  })
}

/**
 * Create a Bash permission request
 *
 * @param command - The bash command
 * @param dangerLevel - Danger level (defaults to 'low')
 * @param dangerPatterns - Detected danger patterns
 * @returns PermissionRequest for Bash tool
 */
export function createBashRequest(
  command: string,
  dangerLevel: DangerLevel = 'low',
  dangerPatterns: string[] = []
): PermissionRequest {
  return createMockPermissionRequest({
    toolName: 'Bash',
    input: {
      command,
      workingDir: '/Users/example/project',
    },
    dangerLevel,
    dangerPatterns,
  })
}

/**
 * Create a Write permission request
 *
 * @param filePath - Target file path
 * @param content - File content
 * @param dangerLevel - Danger level (defaults to 'medium')
 * @returns PermissionRequest for Write tool
 */
export function createWriteRequest(
  filePath: string,
  content: string,
  dangerLevel: DangerLevel = 'medium'
): PermissionRequest {
  return createMockPermissionRequest({
    toolName: 'Write',
    input: { file_path: filePath, content },
    dangerLevel,
  })
}

/**
 * Create an Edit permission request
 *
 * @param filePath - Target file path
 * @param oldString - String to replace
 * @param newString - Replacement string
 * @param dangerLevel - Danger level (defaults to 'medium')
 * @returns PermissionRequest for Edit tool
 */
export function createEditRequest(
  filePath: string,
  oldString: string,
  newString: string,
  dangerLevel: DangerLevel = 'medium'
): PermissionRequest {
  return createMockPermissionRequest({
    toolName: 'Edit',
    input: { file_path: filePath, old_string: oldString, new_string: newString },
    dangerLevel,
  })
}

/**
 * Create a Read permission request
 *
 * @param filePath - Target file path
 * @returns PermissionRequest for Read tool
 */
export function createReadRequest(filePath: string): PermissionRequest {
  return createMockPermissionRequest({
    toolName: 'Read',
    input: { file_path: filePath },
    dangerLevel: 'low',
  })
}

/**
 * Create a Grep permission request
 *
 * @param pattern - Search pattern
 * @param path - Search path
 * @returns PermissionRequest for Grep tool
 */
export function createGrepRequest(pattern: string, path?: string): PermissionRequest {
  return createMockPermissionRequest({
    toolName: 'Grep',
    input: { pattern, path },
    dangerLevel: 'low',
  })
}

/**
 * Create a WebFetch permission request
 *
 * @param url - URL to fetch
 * @returns PermissionRequest for WebFetch tool
 */
export function createWebFetchRequest(url: string): PermissionRequest {
  return createMockPermissionRequest({
    toolName: 'WebFetch',
    input: { url },
    dangerLevel: 'low',
  })
}

/**
 * Create a WebSearch permission request
 *
 * @param query - Search query
 * @returns PermissionRequest for WebSearch tool
 */
export function createWebSearchRequest(query: string): PermissionRequest {
  return createMockPermissionRequest({
    toolName: 'WebSearch',
    input: { query },
    dangerLevel: 'low',
  })
}

/**
 * Create a generic/custom tool permission request
 *
 * @param toolName - Custom tool name
 * @param input - Tool input object
 * @param dangerLevel - Danger level
 * @returns PermissionRequest for custom tool
 */
export function createGenericToolRequest(
  toolName: string,
  input: Record<string, unknown>,
  dangerLevel: DangerLevel = 'low'
): PermissionRequest {
  return createMockPermissionRequest({
    toolName,
    input,
    dangerLevel,
  })
}

/**
 * Create a mock permission response
 *
 * @param requestId - ID of the request being responded to
 * @param allowed - Whether permission was granted
 * @param message - Optional message
 * @returns PermissionResponse object
 */
export function createMockPermissionResponse(
  requestId: string,
  allowed: boolean,
  message?: string
): PermissionResponse {
  return {
    requestId,
    decision: allowed ? 'allow' : 'deny',
    persistence: 'once',
    message,
  }
}

/**
 * Create mock tool memory save options
 *
 * @param decision - 'allow' or 'deny'
 * @param scope - Memory scope
 * @returns Tool memory options
 */
export function createMockToolMemory(
  decision: 'allow' | 'deny',
  scope: ToolMemoryScope
): { decision: 'allow' | 'deny'; scope: ToolMemoryScope } {
  return { decision, scope }
}

/**
 * List of known sensitive keys that should be redacted
 */
export const SENSITIVE_KEYS = [
  'password',
  'api_key',
  'apiKey',
  'token',
  'secret',
  'credential',
  'auth',
  'private_key',
  'privateKey',
] as const

/**
 * List of known dangerous bash patterns
 */
export const DANGER_PATTERNS = [
  'rm -rf',
  'rm -fr',
  'sudo',
  'chmod 777',
  'git reset --hard',
  'git push --force',
  'git push -f',
  '> /dev/',
  'mkfs',
  'dd if=',
  ':(){:|:&};:',
] as const
