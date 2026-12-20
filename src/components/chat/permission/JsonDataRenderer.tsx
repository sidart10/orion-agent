/**
 * JsonDataRenderer Component
 * Phase 3: Memory & State
 * Epic A2: Progressive Permission UI
 *
 * Renders JSON data with sensitive key redaction and depth limiting.
 */

export interface JsonDataRendererProps {
  data: unknown
  maxDepth?: number
  maxLineLength?: number
  maxArrayItems?: number
  isDangerous?: boolean
}

const SENSITIVE_KEYS = ['password', 'api_key', 'apikey', 'token', 'secret', 'credential']

function isSensitiveKey(key: string): boolean {
  const lowerKey = key.toLowerCase()
  return SENSITIVE_KEYS.some(sensitive => lowerKey.includes(sensitive))
}

interface RenderOptions {
  maxDepth: number
  maxLineLength?: number
  maxArrayItems?: number
  currentDepth: number
}

function truncateString(str: string, maxLength: number): { truncated: string; remaining: number } {
  if (str.length <= maxLength) {
    return { truncated: str, remaining: 0 }
  }
  return {
    truncated: str.slice(0, maxLength),
    remaining: str.length - maxLength
  }
}

function renderValue(
  value: unknown,
  key: string | null,
  options: RenderOptions
): React.ReactNode {
  const { maxDepth, maxLineLength, maxArrayItems, currentDepth } = options

  // Check if we have exceeded depth limit
  if (currentDepth > maxDepth) {
    return <span className="text-orion-text-tertiary">...</span>
  }

  // Handle null
  if (value === null) {
    return <span className="text-orion-accent">null</span>
  }

  // Handle undefined
  if (value === undefined) {
    return <span className="text-orion-text-tertiary">undefined</span>
  }

  // Handle sensitive keys - redact the value
  if (key !== null && isSensitiveKey(key)) {
    return <span className="text-orion-warning">[REDACTED]</span>
  }

  // Handle primitives
  if (typeof value === 'string') {
    let displayValue = `"${value}"`
    let moreChars = 0

    if (maxLineLength && value.length > maxLineLength) {
      const { truncated, remaining } = truncateString(value, maxLineLength)
      displayValue = `"${truncated}...`
      moreChars = remaining
    }

    return (
      <span className="text-orion-success">
        {displayValue}
        {moreChars > 0 && (
          <span className="text-orion-text-tertiary ml-1">[{moreChars} more chars]</span>
        )}
      </span>
    )
  }

  if (typeof value === 'number') {
    return <span className="text-orion-info">{value}</span>
  }

  if (typeof value === 'boolean') {
    return <span className="text-orion-accent">{value.toString()}</span>
  }

  // Handle arrays
  if (Array.isArray(value)) {
    const maxItems = maxArrayItems ?? 50
    const itemsToShow = value.slice(0, maxItems)
    const remaining = value.length - maxItems

    return (
      <span>
        <span className="text-orion-text-secondary">[</span>
        {itemsToShow.map((item, i) => (
          <span key={i}>
            {i > 0 && <span className="text-orion-text-tertiary">, </span>}
            {renderValue(item, null, { ...options, currentDepth: currentDepth + 1 })}
          </span>
        ))}
        {remaining > 0 && (
          <span className="text-orion-text-tertiary ml-1">[{remaining} more items]</span>
        )}
        <span className="text-orion-text-secondary">]</span>
      </span>
    )
  }

  // Handle objects
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)

    return (
      <span>
        <span className="text-orion-text-secondary">{'{'}</span>
        {entries.map(([k, v], i) => (
          <span key={k}>
            {i > 0 && <span className="text-orion-text-tertiary">, </span>}
            <span className="text-orion-text-primary">{k}</span>
            <span className="text-orion-text-tertiary">: </span>
            {renderValue(v, k, { ...options, currentDepth: currentDepth + 1 })}
          </span>
        ))}
        <span className="text-orion-text-secondary">{'}'}</span>
      </span>
    )
  }

  // Fallback
  return <span className="text-orion-text-tertiary">{String(value)}</span>
}

export function JsonDataRenderer({
  data,
  maxDepth = 3,
  maxLineLength = 100,
  maxArrayItems,
  isDangerous: _isDangerous,
}: JsonDataRendererProps) {
  return (
    <div
      data-testid="json-data-renderer"
      className="font-mono text-orion-sm text-orion-text-primary whitespace-pre-wrap break-all"
    >
      {renderValue(data, null, {
        maxDepth,
        maxLineLength,
        maxArrayItems,
        currentDepth: 1,
      })}
    </div>
  )
}
