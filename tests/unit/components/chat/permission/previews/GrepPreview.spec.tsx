/**
 * GrepPreview Component Tests
 * Phase 2: Preview Components for Permission UI
 * Epic A2: Progressive Permission UI
 *
 * Test IDs: GREP-PREV-001 through GREP-PREV-012
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { GrepPreview } from '@/components/chat/permission/previews/GrepPreview'

describe('GrepPreview Component', () => {
  describe('Layout', () => {
    it('GREP-PREV-001: renders search icon', () => {
      render(<GrepPreview pattern="TODO" />)

      const icon = screen.getByTestId('search-icon')
      expect(icon).toBeInTheDocument()
    })

    it('GREP-PREV-002: shows "Search for" label', () => {
      render(<GrepPreview pattern="FIXME" />)

      expect(screen.getByText('Search for')).toBeInTheDocument()
    })

    it('GREP-PREV-003: shows search pattern in code styling', () => {
      render(<GrepPreview pattern="useEffect" />)

      const pattern = screen.getByTestId('grep-pattern')
      expect(pattern).toBeInTheDocument()
      expect(pattern).toHaveTextContent('useEffect')
    })
  })

  describe('Path Context', () => {
    it('GREP-PREV-004: shows search path when provided', () => {
      render(<GrepPreview pattern="TODO" path="src/" />)

      expect(screen.getByText(/in src\//)).toBeInTheDocument()
    })

    it('GREP-PREV-005: shows "in current directory" when no path provided', () => {
      render(<GrepPreview pattern="console.log" />)

      expect(screen.getByText(/in current directory/i)).toBeInTheDocument()
    })
  })

  describe('Pattern Display', () => {
    it('GREP-PREV-006: pattern has monospace font', () => {
      render(<GrepPreview pattern="function\\s+\\w+" />)

      const pattern = screen.getByTestId('grep-pattern')
      expect(pattern).toHaveClass('font-mono')
    })

    it('GREP-PREV-007: pattern has code background', () => {
      render(<GrepPreview pattern="async.*await" />)

      const pattern = screen.getByTestId('grep-pattern')
      expect(pattern).toHaveClass('bg-orion-fg-muted/10')
    })

    it('GREP-PREV-008: displays regex special characters correctly', () => {
      const regexPattern = '\\d+\\.\\w+'
      render(<GrepPreview pattern={regexPattern} />)

      const pattern = screen.getByTestId('grep-pattern')
      // Should display the pattern with escapes visible
      expect(pattern).toHaveTextContent('\\d+\\.\\w+')
    })
  })

  describe('Styling', () => {
    it('GREP-PREV-009: icon has muted color (safe operation)', () => {
      render(<GrepPreview pattern="test" />)

      const icon = screen.getByTestId('search-icon')
      expect(icon).toHaveClass('text-orion-fg-muted')
    })

    it('GREP-PREV-010: icon container has muted background', () => {
      render(<GrepPreview pattern="search" />)

      const iconContainer = screen.getByTestId('icon-container')
      expect(iconContainer).toHaveClass('bg-orion-fg-muted/10')
    })
  })

  describe('Additional Options', () => {
    it('GREP-PREV-011: shows file type filter when provided', () => {
      render(<GrepPreview pattern="interface" fileType="ts" />)

      expect(screen.getByText(/in \.ts files/i)).toBeInTheDocument()
    })

    it('GREP-PREV-012: shows case sensitivity indicator when specified', () => {
      render(<GrepPreview pattern="MyComponent" caseSensitive={true} />)

      expect(screen.getByText(/case-sensitive/i)).toBeInTheDocument()
    })
  })
})
