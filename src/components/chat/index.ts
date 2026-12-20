/**
 * Chat Module Exports
 * Story 1.5: Main Chat Column
 * Phase 1: UI Design Template Match - Chat Header
 * Phase 2: Message Rendering
 *
 * Barrel exports for chat components.
 */

export { ChatColumn } from './ChatColumn'
export type { ChatColumnProps } from './ChatColumn'

export { MessageArea } from './MessageArea'
export type { MessageAreaProps } from './MessageArea'

export { ChatInput } from './ChatInput'
export type { ChatInputProps } from './ChatInput'

export { ChatHeader } from './ChatHeader'
export type { ChatHeaderProps } from './ChatHeader'

export { UserMessage } from './UserMessage'
export type { UserMessageProps } from './UserMessage'

export { AgentMessage } from './AgentMessage'
export type { AgentMessageProps } from './AgentMessage'

// Plan B Cleanup: ActivityIndicator archived to _archive/ActivityIndicator
// ActivityStream V3 is now the only active implementation

export { ArtifactCard } from './ArtifactCard'
export type { ArtifactCardProps } from './ArtifactCard'

// Plan B Cleanup: InlineTimeline archived to _archive/InlineTimeline.tsx
