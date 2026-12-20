/**
 * CommandAutocompleteItem Component (V3 Visual Redesign)
 * Epic A5: Slash Commands - Phase 2
 *
 * Individual command row in the palette.
 * V3 Design: Gold slash prefix, dot separator, gold left bar on active,
 * white bar on hover, no source badges, 38px height.
 */

import type { CommandAutocompleteItemProps } from './types'

/**
 * Highlight matching substring in text with gold color.
 * Returns JSX with highlighted spans.
 */
function highlightMatches(
  text: string,
  query: string
): React.ReactNode {
  if (!query) {
    return text
  }

  const lowerText = text.toLowerCase()
  const lowerQuery = query.toLowerCase()

  // Check for substring match
  const startIndex = lowerText.indexOf(lowerQuery)
  if (startIndex !== -1) {
    const before = text.slice(0, startIndex)
    const match = text.slice(startIndex, startIndex + query.length)
    const after = text.slice(startIndex + query.length)

    return (
      <>
        {before}
        <span
          className="text-orion-gold font-medium"
          data-testid="highlight-match"
        >
          {match}
        </span>
        {after}
      </>
    )
  }

  // Fuzzy match: highlight individual matching characters
  const queryChars = lowerQuery.split('')
  let queryIndex = 0
  const parts: React.ReactNode[] = []
  let currentPart = ''

  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (queryIndex < queryChars.length && char.toLowerCase() === queryChars[queryIndex]) {
      if (currentPart) {
        parts.push(currentPart)
        currentPart = ''
      }
      parts.push(
        <span
          key={i}
          className="text-orion-gold font-medium"
          data-testid="highlight-match"
        >
          {char}
        </span>
      )
      queryIndex++
    } else {
      currentPart += char
    }
  }

  if (currentPart) {
    parts.push(currentPart)
  }

  return parts.length > 0 ? parts : text
}

/**
 * Individual command row in the v3 palette.
 */
export function CommandAutocompleteItem({
  command,
  isSelected,
  onSelect,
  onHover,
  searchQuery = '',
  breadcrumb,
}: CommandAutocompleteItemProps) {
  // Defensive: Early return if command is invalid
  if (!command || typeof command.name !== 'string' || !command.name) {
    return null
  }

  // Remove leading slash from search query for highlighting
  const query = searchQuery.startsWith('/') ? searchQuery.slice(1) : searchQuery

  // Name without leading slash
  const nameWithoutSlash = command.name.startsWith('/')
    ? command.name.slice(1)
    : command.name

  const nameContent = highlightMatches(nameWithoutSlash, query)

  // Generate unique ID for aria-activedescendant
  const itemId = `command-option-${nameWithoutSlash}`

  return (
    <div
      id={itemId}
      role="option"
      aria-selected={isSelected}
      data-active={isSelected ? 'true' : undefined}
      onClick={onSelect}
      onMouseEnter={onHover}
      className={`
        relative flex items-center h-[38px] px-4 mx-1.5 my-px cursor-pointer
        transition-[background] duration-[50ms] ease-linear
        ${isSelected ? 'bg-orion-bg-tertiary' : ''}
        hover:bg-orion-bg-tertiary
        group
      `.trim().replace(/\s+/g, ' ')}
    >
      {/* Left bar indicator (pseudo-element replacement) */}
      <div
        className={`
          absolute left-0 top-1.5 bottom-1.5 w-0.5 transition-[background] duration-[50ms] ease-linear
          ${isSelected ? 'bg-orion-gold' : 'group-hover:bg-[rgba(255,255,255,0.08)]'}
        `.trim().replace(/\s+/g, ' ')}
        aria-hidden="true"
      />

      {/* Breadcrumb path prefix (filter mode) */}
      {breadcrumb && (
        <span className="text-[10px] text-orion-fg-subtle mr-2 whitespace-nowrap shrink-0">
          {breadcrumb}
        </span>
      )}

      {/* Command name with gold slash prefix */}
      <span className="text-[13px] font-[450] text-orion-fg whitespace-nowrap shrink-0 tracking-[0.01em]">
        <span
          data-testid="command-slash"
          className="text-orion-gold/60 font-normal"
        >
          /
        </span>
        <span data-testid="command-name-text">
          {nameContent}
        </span>
      </span>

      {/* Dot separator */}
      <span
        data-testid="command-separator"
        className="w-[3px] h-[3px] bg-orion-fg-subtle mx-3 shrink-0"
        aria-hidden="true"
      />

      {/* Description */}
      <span
        data-testid="command-description"
        className={`
          text-[12px] font-normal tracking-[0.01em] whitespace-nowrap overflow-hidden text-ellipsis
          ${isSelected ? 'text-orion-fg-muted' : 'text-orion-fg-subtle group-hover:text-orion-fg-muted'}
        `.trim().replace(/\s+/g, ' ')}
      >
        {command.description}
      </span>

      {/* Plugin namespace badge (Phase 4) */}
      {command.source === 'plugin' && command.namespace && (
        <span
          data-testid="plugin-namespace-badge"
          className="ml-2 text-[10px] text-orion-fg-subtle px-1 bg-orion-bg-tertiary shrink-0"
        >
          {command.namespace}
        </span>
      )}
    </div>
  )
}
