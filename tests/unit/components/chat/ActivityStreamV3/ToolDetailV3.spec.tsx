/**
 * ToolDetailV3 Component Tests — Input / Output / Elapsed flat blocks (S2).
 *
 * The detail view was reshaped from Request/Response dark code cards to flat
 * Input/Output/Elapsed blocks (bg-orion-bg-secondary, no border, Inter value).
 */

import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ToolDetailV3 } from '@/components/chat/ActivityStreamV3/ToolDetailV3'

describe('ToolDetailV3', () => {
  it('renders the Input block when request provided', () => {
    render(<ToolDetailV3 request='{"query": "test"}' />)

    expect(screen.getByTestId('tool-input')).toBeInTheDocument()
    expect(screen.getByText('Input')).toBeInTheDocument()
  })

  it('renders the Output block when response provided', () => {
    render(<ToolDetailV3 response='{"result": "success"}' />)

    expect(screen.getByTestId('tool-output')).toBeInTheDocument()
    expect(screen.getByText('Output')).toBeInTheDocument()
  })

  it('renders the Elapsed block when elapsedMs provided', () => {
    render(<ToolDetailV3 elapsedMs={2500} />)

    expect(screen.getByTestId('tool-elapsed')).toBeInTheDocument()
    expect(screen.getByText('Elapsed')).toBeInTheDocument()
    expect(screen.getByTestId('tool-elapsed')).toHaveTextContent('2.5s')
  })

  it('formats sub-second elapsed in ms', () => {
    render(<ToolDetailV3 elapsedMs={500} />)

    expect(screen.getByTestId('tool-elapsed')).toHaveTextContent('500ms')
  })

  it('renders all three blocks when all provided', () => {
    render(<ToolDetailV3 request='{"q": 1}' response='{"r": 2}' elapsedMs={1200} />)

    expect(screen.getByTestId('tool-input')).toBeInTheDocument()
    expect(screen.getByTestId('tool-output')).toBeInTheDocument()
    expect(screen.getByTestId('tool-elapsed')).toBeInTheDocument()
  })

  it('returns null when nothing provided', () => {
    const { container } = render(<ToolDetailV3 />)

    expect(container.firstChild).toBeNull()
  })

  it('formats JSON with indentation', () => {
    render(<ToolDetailV3 request='{"query":"test","limit":10}' />)

    const block = screen.getByTestId('tool-input')
    expect(block.textContent).toContain('"query": "test"')
    expect(block.textContent).toContain('"limit": 10')
  })

  it('handles invalid JSON gracefully (shows raw string)', () => {
    render(<ToolDetailV3 request="not valid json" />)

    expect(screen.getByTestId('tool-input')).toHaveTextContent('not valid json')
  })

  it('uses the flat secondary background — NO code-bg, NO border (NO_LINES)', () => {
    render(<ToolDetailV3 request='{"test": 1}' />)

    const block = screen.getByTestId('tool-input')
    expect(block.className).toContain('bg-orion-bg-secondary')
    expect(block.className).not.toContain('bg-orion-code-bg')
    expect(block.className).not.toContain('border-orion-code-border')
  })

  it('renders the value in Inter (not mono) with preserved whitespace', () => {
    render(<ToolDetailV3 request='{"test": 1}' />)

    const value = screen.getByTestId('tool-input').querySelector('.whitespace-pre-wrap')
    expect(value).not.toBeNull()
    expect(value?.className).toContain('font-sans')
    expect(value?.className).not.toContain('font-mono')
  })

  it('caps Input/Output value height for long content', () => {
    render(<ToolDetailV3 request='{"test": 1}' response='{"r": 1}' />)

    const inputVal = screen.getByTestId('tool-input').querySelector('.whitespace-pre-wrap')
    const outputVal = screen.getByTestId('tool-output').querySelector('.whitespace-pre-wrap')
    expect(inputVal?.className).toContain('max-h-[120px]')
    expect(outputVal?.className).toContain('max-h-[150px]')
  })

  it('applies custom className to the container', () => {
    render(<ToolDetailV3 request='{"test": 1}' className="ml-[27px]" />)

    expect(screen.getByTestId('tool-detail-v3')).toHaveClass('ml-[27px]')
  })

  it('returns null for an empty-string request', () => {
    const { container } = render(<ToolDetailV3 request="" />)

    expect(container.firstChild).toBeNull()
  })
})
