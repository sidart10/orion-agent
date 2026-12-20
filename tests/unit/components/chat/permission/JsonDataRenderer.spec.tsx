/**
 * JsonDataRenderer Component Tests
 * Phase 3: Memory & State Tests
 * Epic A2: Progressive Permission UI
 *
 * Test IDs: JSON-REND-001 through JSON-REND-025
 *
 * NOTE: RED PHASE - These tests are expected to FAIL.
 * The component does not exist yet.
 */

import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { JsonDataRenderer } from '@/components/chat/permission'

describe('JsonDataRenderer Component', () => {
  describe('Basic Rendering', () => {
    it('JSON-REND-001: renders string values', () => {
      render(<JsonDataRenderer data="hello" />)

      // String should be displayed in quotes
      expect(screen.getByText(/"hello"/)).toBeInTheDocument()
    })

    it('JSON-REND-002: renders number values', () => {
      render(<JsonDataRenderer data={42} />)

      // Number should be displayed without quotes
      expect(screen.getByText('42')).toBeInTheDocument()
    })

    it('JSON-REND-003: renders boolean true', () => {
      render(<JsonDataRenderer data={true} />)

      expect(screen.getByText('true')).toBeInTheDocument()
    })

    it('JSON-REND-004: renders boolean false', () => {
      render(<JsonDataRenderer data={false} />)

      expect(screen.getByText('false')).toBeInTheDocument()
    })

    it('JSON-REND-005: renders null', () => {
      render(<JsonDataRenderer data={null} />)

      expect(screen.getByText('null')).toBeInTheDocument()
    })

    it('JSON-REND-006: renders arrays', () => {
      render(<JsonDataRenderer data={[1, 2, 3]} />)

      // Array format should be displayed
      expect(screen.getByText('[')).toBeInTheDocument()
      expect(screen.getByText('1')).toBeInTheDocument()
      expect(screen.getByText('2')).toBeInTheDocument()
      expect(screen.getByText('3')).toBeInTheDocument()
      expect(screen.getByText(']')).toBeInTheDocument()
    })

    it('JSON-REND-007: renders objects', () => {
      render(<JsonDataRenderer data={{ key: 'value' }} />)

      // Object format should be displayed
      expect(screen.getByText('{')).toBeInTheDocument()
      expect(screen.getByText(/key/)).toBeInTheDocument()
      expect(screen.getByText(/"value"/)).toBeInTheDocument()
      expect(screen.getByText('}')).toBeInTheDocument()
    })
  })

  describe('Sensitive Key Redaction', () => {
    it('JSON-REND-008: redacts "password" key', () => {
      render(<JsonDataRenderer data={{ password: 'secret123' }} />)

      expect(screen.getByText(/\[REDACTED\]/)).toBeInTheDocument()
      expect(screen.queryByText('secret123')).not.toBeInTheDocument()
    })

    it('JSON-REND-009: redacts "api_key" key', () => {
      render(<JsonDataRenderer data={{ api_key: 'sk-12345' }} />)

      expect(screen.getByText(/\[REDACTED\]/)).toBeInTheDocument()
      expect(screen.queryByText('sk-12345')).not.toBeInTheDocument()
    })

    it('JSON-REND-010: redacts "apiKey" key (camelCase)', () => {
      render(<JsonDataRenderer data={{ apiKey: 'test-key' }} />)

      expect(screen.getByText(/\[REDACTED\]/)).toBeInTheDocument()
      expect(screen.queryByText('test-key')).not.toBeInTheDocument()
    })

    it('JSON-REND-011: redacts "token" key', () => {
      render(<JsonDataRenderer data={{ token: 'bearer-xyz' }} />)

      expect(screen.getByText(/\[REDACTED\]/)).toBeInTheDocument()
      expect(screen.queryByText('bearer-xyz')).not.toBeInTheDocument()
    })

    it('JSON-REND-012: redacts "secret" key', () => {
      render(<JsonDataRenderer data={{ secret: 'my-secret' }} />)

      expect(screen.getByText(/\[REDACTED\]/)).toBeInTheDocument()
      expect(screen.queryByText('my-secret')).not.toBeInTheDocument()
    })

    it('JSON-REND-013: redacts "credential" key', () => {
      render(<JsonDataRenderer data={{ credential: 'cred-abc' }} />)

      expect(screen.getByText(/\[REDACTED\]/)).toBeInTheDocument()
      expect(screen.queryByText('cred-abc')).not.toBeInTheDocument()
    })

    it('JSON-REND-014: redacts case-insensitively', () => {
      render(<JsonDataRenderer data={{ PASSWORD: 'secret1', ApiKey: 'key1' }} />)

      // Both should be redacted
      const redacted = screen.getAllByText(/\[REDACTED\]/)
      expect(redacted).toHaveLength(2)
      expect(screen.queryByText('secret1')).not.toBeInTheDocument()
      expect(screen.queryByText('key1')).not.toBeInTheDocument()
    })

    it('JSON-REND-015: preserves non-sensitive keys', () => {
      render(<JsonDataRenderer data={{ command: 'ls', password: 'secret' }} />)

      // Command value should be shown
      expect(screen.getByText(/"ls"/)).toBeInTheDocument()
      // Password should be redacted
      expect(screen.queryByText('secret')).not.toBeInTheDocument()
      expect(screen.getByText(/\[REDACTED\]/)).toBeInTheDocument()
    })
  })

  describe('Depth Limiting', () => {
    it('JSON-REND-016: truncates deeply nested objects', () => {
      const deepData = {
        a: {
          b: {
            c: {
              d: {
                e: 'deep'
              }
            }
          }
        }
      }
      render(<JsonDataRenderer data={deepData} />)

      // Should show truncation indicator like "..." or "[nested]" after max depth
      expect(screen.getByText(/\.\.\.|nested|\[object\]/i)).toBeInTheDocument()
      // The deepest value should NOT be displayed
      expect(screen.queryByText(/"deep"/)).not.toBeInTheDocument()
    })

    it('JSON-REND-017: respects maxDepth prop', () => {
      const data = {
        level1: {
          level2: {
            level3: 'value'
          }
        }
      }
      render(<JsonDataRenderer data={data} maxDepth={2} />)

      // At depth 2, level3 should be truncated
      expect(screen.getByText(/level1/)).toBeInTheDocument()
      expect(screen.getByText(/level2/)).toBeInTheDocument()
      // level3's value should be truncated
      expect(screen.queryByText(/"value"/)).not.toBeInTheDocument()
    })

    it('JSON-REND-018: default maxDepth is 3', () => {
      const data = {
        l1: {
          l2: {
            l3: {
              l4: 'hidden'
            }
          }
        }
      }
      render(<JsonDataRenderer data={data} />)

      // l1, l2, l3 should be visible
      expect(screen.getByText(/l1/)).toBeInTheDocument()
      expect(screen.getByText(/l2/)).toBeInTheDocument()
      expect(screen.getByText(/l3/)).toBeInTheDocument()
      // l4 value should be truncated (beyond depth 3)
      expect(screen.queryByText(/"hidden"/)).not.toBeInTheDocument()
    })
  })

  describe('Line Truncation', () => {
    it('JSON-REND-019: truncates long strings', () => {
      const longString = 'a'.repeat(500)
      render(<JsonDataRenderer data={{ text: longString }} />)

      // String should be truncated with "..."
      expect(screen.getByText(/\.\.\./)).toBeInTheDocument()
      // Full string should not be visible
      expect(screen.queryByText(`"${longString}"`)).not.toBeInTheDocument()
    })

    it('JSON-REND-020: respects maxLineLength prop', () => {
      const longString = 'abcdefghijklmnopqrstuvwxyz1234567890'
      render(<JsonDataRenderer data={{ long: longString }} maxLineLength={20} />)

      // Should truncate at approximately 20 chars
      expect(screen.getByText(/\.\.\./)).toBeInTheDocument()
    })

    it('JSON-REND-021: shows "[X more chars]" indicator', () => {
      const longString = 'a'.repeat(200)
      render(<JsonDataRenderer data={{ text: longString }} maxLineLength={50} />)

      // Should show indicator for remaining chars
      expect(screen.getByText(/\d+ more chars/i)).toBeInTheDocument()
    })
  })

  describe('Array Handling', () => {
    it('JSON-REND-022: truncates large arrays', () => {
      const largeArray = Array(100).fill('item')
      render(<JsonDataRenderer data={largeArray} />)

      // Should show first N items + "[X more items]"
      expect(screen.getByText(/more items/i)).toBeInTheDocument()
    })

    it('JSON-REND-023: respects maxArrayItems prop', () => {
      const items = Array(20).fill(0).map((_, i) => `item${i}`)
      render(<JsonDataRenderer data={items} maxArrayItems={5} />)

      // Should show first 5 items
      expect(screen.getByText(/"item0"/)).toBeInTheDocument()
      expect(screen.getByText(/"item4"/)).toBeInTheDocument()
      // Item 5 should not be visible
      expect(screen.queryByText(/"item5"/)).not.toBeInTheDocument()
      // Should show indicator
      expect(screen.getByText(/15 more items/i)).toBeInTheDocument()
    })
  })

  describe('Styling', () => {
    it('JSON-REND-024: uses monospace font', () => {
      render(<JsonDataRenderer data={{ key: 'value' }} />)

      const container = screen.getByTestId('json-data-renderer')
      expect(container).toHaveClass('font-mono')
    })

    it('JSON-REND-025: has correct text sizing', () => {
      render(<JsonDataRenderer data={{ key: 'value' }} />)

      const container = screen.getByTestId('json-data-renderer')
      // Should have text-orion-sm or similar small sizing
      const hasCorrectSize =
        container.classList.contains('text-orion-sm') ||
        container.classList.contains('text-xs')
      expect(hasCorrectSize).toBe(true)
    })
  })

  describe('Immutability', () => {
    it('JSON-REND-026: does NOT mutate input data', () => {
      const originalData = {
        name: 'test',
        password: 'secret',
        nested: { key: 'value' }
      }
      // Deep clone to compare
      const dataCopy = JSON.parse(JSON.stringify(originalData))

      render(<JsonDataRenderer data={originalData} />)

      // Original data should be unchanged
      expect(originalData).toEqual(dataCopy)
      expect(originalData.password).toBe('secret')
      expect(originalData.nested.key).toBe('value')
    })
  })
})
