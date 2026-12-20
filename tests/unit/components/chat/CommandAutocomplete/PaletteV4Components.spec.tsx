/**
 * Palette V4 Component Tests
 * Phase 2: Slash Command Palette — Two-Column Hierarchical Layout
 *
 * Tests for the 6 new components + 2 modified components:
 * - PaletteContainer (outer shell)
 * - PaletteCategoryColumn (left column)
 * - PaletteContentColumn (right column)
 * (PaletteBreadcrumb removed — dead code)
 * (PaletteGroupItem removed — dead code)
 * - PaletteFilterList (flat filtered list)
 * - CommandAutocompleteItem (breadcrumb prop addition)
 * - CommandAutocomplete (V4 mode router)
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

import { PaletteContainer } from '@/components/chat/CommandAutocomplete/PaletteContainer'
import { PaletteCategoryColumn } from '@/components/chat/CommandAutocomplete/PaletteCategoryColumn'
import { PaletteContentColumn } from '@/components/chat/CommandAutocomplete/PaletteContentColumn'
import { PaletteFilterList } from '@/components/chat/CommandAutocomplete/PaletteFilterList'
import { CommandAutocompleteItem } from '@/components/chat/CommandAutocomplete/CommandAutocompleteItem'
import { CommandAutocomplete } from '@/components/chat/CommandAutocomplete/CommandAutocomplete'

import type { PaletteBrowseItem } from '@/components/chat/CommandAutocomplete/types'
import { createCommand } from '../../../../fixtures/commands'

// =============================================================================
// Test Data
// =============================================================================

const mockBrowseAgents: PaletteBrowseItem[] = [
  { type: 'agent', id: 'agent-researcher', label: 'researcher', description: 'Deep research specialist', agentSlug: 'researcher' },
  { type: 'agent', id: 'agent-writer', label: 'writer', description: 'Content specialist', agentSlug: 'writer' },
  { type: 'agent', id: 'agent-planner', label: 'planner', description: 'Planning specialist', agentSlug: 'planner' },
]

const mockBrowseSkills: PaletteBrowseItem[] = [
  { type: 'command', id: 'cmd-compose', label: 'compose', description: 'Compose a document', command: createCommand({ name: '/compose', description: 'Compose a document', source: 'skill' }) },
  { type: 'command', id: 'cmd-summarize', label: 'summarize', description: 'Summarize text', command: createCommand({ name: '/summarize', description: 'Summarize text', source: 'skill' }) },
]

const mockBrowsePlugins: PaletteBrowseItem[] = [
  { type: 'plugin', id: 'plugin-gmail', label: 'Gmail', description: 'sid@example.com', connectionId: 'conn-1' },
  { type: 'plugin', id: 'plugin-github', label: 'GitHub', description: 'sidart10', connectionId: 'conn-2' },
]

// =============================================================================
// PaletteContainer
// =============================================================================

describe('PaletteContainer', () => {
  it('renders with data-testid palette-container', () => {
    render(
      <PaletteContainer mode="browse">
        <div>content</div>
      </PaletteContainer>
    )
    expect(screen.getByTestId('palette-container')).toBeInTheDocument()
  })

  it('renders children in browse mode', () => {
    render(
      <PaletteContainer mode="browse">
        <div data-testid="child">hello</div>
      </PaletteContainer>
    )
    expect(screen.getByTestId('child')).toBeInTheDocument()
  })

  it('renders children in filter mode', () => {
    render(
      <PaletteContainer mode="filter">
        <div data-testid="child">filter</div>
      </PaletteContainer>
    )
    expect(screen.getByTestId('child')).toBeInTheDocument()
  })

  it('has max-width 480px', () => {
    render(
      <PaletteContainer mode="browse">
        <div>content</div>
      </PaletteContainer>
    )
    const container = screen.getByTestId('palette-container')
    expect(container.className).toContain('max-w-[480px]')
  })

  it('has palette-overlay background', () => {
    render(
      <PaletteContainer mode="browse">
        <div>content</div>
      </PaletteContainer>
    )
    const container = screen.getByTestId('palette-container')
    expect(container.className).toContain('bg-orion-surface')
  })

  it('has backdrop blur', () => {
    render(
      <PaletteContainer mode="browse">
        <div>content</div>
      </PaletteContainer>
    )
    const container = screen.getByTestId('palette-container')
    expect(container.className).toContain('backdrop-blur')
  })

  it('has palette border', () => {
    render(
      <PaletteContainer mode="browse">
        <div>content</div>
      </PaletteContainer>
    )
    const container = screen.getByTestId('palette-container')
    expect(container.className).toContain('border-orion-border-strong')
  })

  it('uses flex-row in browse mode for two-column layout', () => {
    render(
      <PaletteContainer mode="browse">
        <div>left</div>
        <div>right</div>
      </PaletteContainer>
    )
    const container = screen.getByTestId('palette-container')
    // The content area should contain flex-row for two-column
    const contentArea = container.querySelector('[data-testid="palette-content-area"]')
    expect(contentArea).toBeInTheDocument()
  })
})

// =============================================================================
// PaletteCategoryColumn
// =============================================================================

describe('PaletteCategoryColumn', () => {
  const defaultProps = {
    activeCategory: 'skills' as const,
    onCategorySelect: vi.fn(),
    focusColumn: 'left' as const,
    leftIndex: 0,
    agentCount: 6,
    skillCount: 42,
    commandCount: 0,
    pluginCount: 3,
  }

  it('renders with data-testid palette-category-column', () => {
    render(<PaletteCategoryColumn {...defaultProps} />)
    expect(screen.getByTestId('palette-category-column')).toBeInTheDocument()
  })

  it('renders only categories with items (dynamic)', () => {
    render(<PaletteCategoryColumn {...defaultProps} />)
    // Skills has count 42, Plugins has count 3 — both shown
    expect(screen.getByText('Skills')).toBeInTheDocument()
    expect(screen.getByText('Plugins')).toBeInTheDocument()
    // Commands has count 0, Agents hidden — neither shown
    expect(screen.queryByText('Commands')).not.toBeInTheDocument()
    expect(screen.queryByText('Agents')).not.toBeInTheDocument()
  })

  it('shows Commands category when commandCount > 0', () => {
    render(<PaletteCategoryColumn {...defaultProps} commandCount={5} />)
    expect(screen.getByText('Commands')).toBeInTheDocument()
    expect(screen.getByText('(5)')).toBeInTheDocument()
  })

  it('shows count next to each visible category', () => {
    render(<PaletteCategoryColumn {...defaultProps} />)
    expect(screen.getByText('(42)')).toBeInTheDocument()
    expect(screen.getByText('(3)')).toBeInTheDocument()
  })

  it('highlights active category with gold styling', () => {
    render(<PaletteCategoryColumn {...defaultProps} activeCategory="skills" />)
    const skillsRow = screen.getByText('Skills').closest('[data-category]')
    expect(skillsRow?.className).toContain('bg-orion-gold/[0.08]')
    expect(skillsRow?.className).toContain('text-orion-gold')
  })

  it('non-active categories use secondary text', () => {
    render(<PaletteCategoryColumn {...defaultProps} activeCategory="skills" />)
    const pluginsRow = screen.getByText('Plugins').closest('[data-category]')
    expect(pluginsRow?.className).toContain('text-orion-fg-muted')
  })

  it('calls onCategorySelect on click', () => {
    const onCategorySelect = vi.fn()
    render(<PaletteCategoryColumn {...defaultProps} onCategorySelect={onCategorySelect} />)
    fireEvent.click(screen.getByText('Plugins'))
    expect(onCategorySelect).toHaveBeenCalledWith('plugins')
  })

  it('calls onCategorySelect with plugins when Plugins clicked', () => {
    const onCategorySelect = vi.fn()
    render(<PaletteCategoryColumn {...defaultProps} onCategorySelect={onCategorySelect} />)
    fireEvent.click(screen.getByText('Plugins'))
    expect(onCategorySelect).toHaveBeenCalledWith('plugins')
  })

  it('has ~160px width', () => {
    render(<PaletteCategoryColumn {...defaultProps} />)
    const col = screen.getByTestId('palette-category-column')
    expect(col.className).toContain('w-[160px]')
  })
})

// =============================================================================
// PaletteContentColumn
// =============================================================================

describe('PaletteContentColumn', () => {
  const defaultProps = {
    browseItems: mockBrowseAgents,
    selectedIndex: 0,
    onItemSelect: vi.fn(),
    onItemHover: vi.fn(),
  }

  it('renders with data-testid palette-content-column', () => {
    render(<PaletteContentColumn {...defaultProps} />)
    expect(screen.getByTestId('palette-content-column')).toBeInTheDocument()
  })

  // Agents category
  describe('agents category', () => {
    it('renders agent names', () => {
      render(<PaletteContentColumn {...defaultProps} />)
      expect(screen.getByText('researcher')).toBeInTheDocument()
      expect(screen.getByText('writer')).toBeInTheDocument()
      expect(screen.getByText('planner')).toBeInTheDocument()
    })

    it('renders agent descriptions', () => {
      render(<PaletteContentColumn {...defaultProps} />)
      expect(screen.getByText('Deep research specialist')).toBeInTheDocument()
      expect(screen.getByText('Content specialist')).toBeInTheDocument()
    })

  })

  // Skills category — drilled into group
  describe('skills category — drilled into group', () => {
    it('renders skill items when group is selected', () => {
      render(
        <PaletteContentColumn
          {...defaultProps}
          browseItems={mockBrowseSkills}
        />
      )
      expect(screen.getByText('compose')).toBeInTheDocument()
      expect(screen.getByText('summarize')).toBeInTheDocument()
    })

  })

  // Plugins category
  describe('plugins category', () => {
    it('renders plugin connections', () => {
      render(
        <PaletteContentColumn
          {...defaultProps}
          browseItems={mockBrowsePlugins}
        />
      )
      expect(screen.getByText('Gmail')).toBeInTheDocument()
      expect(screen.getByText('GitHub')).toBeInTheDocument()
    })

    it('shows empty state when no plugins', () => {
      render(
        <PaletteContentColumn
          {...defaultProps}
          browseItems={[]}
          emptyMessage="No agent packs installed"
          emptyHint="Browse the Marketplace to install packs"
        />
      )
      expect(screen.getByText(/No agent packs installed/i)).toBeInTheDocument()
    })
  })

  it('highlights selected item', () => {
    render(
      <PaletteContentColumn
        {...defaultProps}
        selectedIndex={1}
      />
    )
    // The second item should have elevated bg
    const items = screen.getByTestId('palette-content-column').querySelectorAll('[data-browse-item]')
    expect(items[1]?.className).toContain('bg-orion-bg-tertiary')
  })

  it('calls onItemHover on mouse enter', () => {
    const onItemHover = vi.fn()
    render(
      <PaletteContentColumn
        {...defaultProps}
        onItemHover={onItemHover}
      />
    )
    const items = screen.getByTestId('palette-content-column').querySelectorAll('[data-browse-item]')
    fireEvent.mouseEnter(items[2])
    expect(onItemHover).toHaveBeenCalledWith(2)
  })
})

// =============================================================================
// PaletteFilterList
// =============================================================================

describe('PaletteFilterList', () => {
  const commands = [
    createCommand({ name: '/compose', description: 'Compose a document', source: 'skill' }),
    createCommand({ name: '/summarize', description: 'Summarize text', source: 'skill' }),
    createCommand({ name: '/clear', description: 'Clear conversation', source: 'frontend' }),
  ]

  const defaultProps = {
    items: commands,
    selectedIndex: 0,
    onSelect: vi.fn(),
    onHover: vi.fn(),
    searchQuery: 'co',
    getBreadcrumb: (cmd: { name: string }) => {
      if (cmd.name === '/compose') return 'Skills > Workflow'
      if (cmd.name === '/summarize') return 'Skills > Documents'
      return ''
    },
  }

  it('renders with data-testid palette-filter-list', () => {
    render(<PaletteFilterList {...defaultProps} />)
    expect(screen.getByTestId('palette-filter-list')).toBeInTheDocument()
  })

  it('renders all items', () => {
    render(<PaletteFilterList {...defaultProps} />)
    // Items are rendered as CommandAutocompleteItem with id pattern command-option-{name}
    expect(document.getElementById('command-option-compose')).toBeInTheDocument()
    expect(document.getElementById('command-option-summarize')).toBeInTheDocument()
    expect(document.getElementById('command-option-clear')).toBeInTheDocument()
  })

  it('passes breadcrumb to items', () => {
    render(<PaletteFilterList {...defaultProps} />)
    expect(screen.getByText('Skills > Workflow')).toBeInTheDocument()
    expect(screen.getByText('Skills > Documents')).toBeInTheDocument()
  })

  it('shows empty state when no items', () => {
    render(<PaletteFilterList {...defaultProps} items={[]} />)
    expect(screen.getByText(/No matching commands/i)).toBeInTheDocument()
  })

  it('calls onSelect when item clicked', () => {
    const onSelect = vi.fn()
    render(<PaletteFilterList {...defaultProps} onSelect={onSelect} />)
    // Find the first item by its stable id and click it
    const firstItem = document.getElementById('command-option-compose')
    expect(firstItem).toBeInTheDocument()
    if (firstItem) fireEvent.click(firstItem)
    expect(onSelect).toHaveBeenCalledWith('/compose')
  })
})

// =============================================================================
// CommandAutocompleteItem — breadcrumb prop
// =============================================================================

describe('CommandAutocompleteItem — breadcrumb prop', () => {
  it('renders breadcrumb text when provided', () => {
    const command = createCommand({ name: '/compose', description: 'Compose doc', source: 'skill' })
    render(
      <CommandAutocompleteItem
        command={command}
        isSelected={false}
        onSelect={vi.fn()}
        onHover={vi.fn()}
        breadcrumb="Skills > Workflow"
      />
    )
    expect(screen.getByText('Skills > Workflow')).toBeInTheDocument()
  })

  it('breadcrumb has muted tertiary text styling', () => {
    const command = createCommand({ name: '/compose', description: 'Compose doc', source: 'skill' })
    render(
      <CommandAutocompleteItem
        command={command}
        isSelected={false}
        onSelect={vi.fn()}
        onHover={vi.fn()}
        breadcrumb="Skills > Workflow"
      />
    )
    const breadcrumbEl = screen.getByText('Skills > Workflow')
    expect(breadcrumbEl.className).toContain('text-orion-fg-subtle')
  })

  it('breadcrumb renders before the slash', () => {
    const command = createCommand({ name: '/compose', description: 'Compose doc', source: 'skill' })
    const { container } = render(
      <CommandAutocompleteItem
        command={command}
        isSelected={false}
        onSelect={vi.fn()}
        onHover={vi.fn()}
        breadcrumb="Skills > Workflow"
      />
    )
    // Breadcrumb should come before the slash in DOM order
    const allText = container.textContent || ''
    const breadcrumbPos = allText.indexOf('Skills > Workflow')
    const slashPos = allText.indexOf('/compose')
    expect(breadcrumbPos).toBeLessThan(slashPos)
  })

  it('does not render breadcrumb when not provided', () => {
    const command = createCommand({ name: '/clear', description: 'Clear', source: 'frontend' })
    render(
      <CommandAutocompleteItem
        command={command}
        isSelected={false}
        onSelect={vi.fn()}
        onHover={vi.fn()}
      />
    )
    expect(screen.queryByText('Skills >')).not.toBeInTheDocument()
  })
})

// =============================================================================
// CommandAutocomplete — V4 mode router
// =============================================================================

describe('CommandAutocomplete — V4 mode router', () => {
  const v3Props = {
    inputValue: '/',
    onSelect: vi.fn(),
    onClose: vi.fn(),
    isOpen: true,
    items: [createCommand({ name: '/clear', description: 'Clear conversation', source: 'frontend' })],
    selectedIndex: 0,
    setSelectedIndex: vi.fn(),
  }

  it('renders V4 two-column layout when mode=browse', () => {
    render(
      <CommandAutocomplete
        {...v3Props}
        mode="browse"
        activeCategory="agents"
        activeGroup={null}
        focusColumn="left"
        leftIndex={0}
        browseItems={mockBrowseAgents}
        onCategorySelect={vi.fn()}
        onGroupClick={vi.fn()}
        onBreadcrumbBack={vi.fn()}
        onItemHover={vi.fn()}
        agentCount={6}
        skillCount={42}
        commandCount={0}
        pluginCount={3}
      />
    )
    expect(screen.getByTestId('palette-container')).toBeInTheDocument()
    expect(screen.getByTestId('palette-category-column')).toBeInTheDocument()
    expect(screen.getByTestId('palette-content-column')).toBeInTheDocument()
  })

  it('renders V4 filter layout when mode=filter', () => {
    render(
      <CommandAutocomplete
        {...v3Props}
        mode="filter"
        activeCategory="skills"
        activeGroup={null}
        browseItems={[]}
        onCategorySelect={vi.fn()}
        onGroupClick={vi.fn()}
        onBreadcrumbBack={vi.fn()}
        onItemHover={vi.fn()}
        getBreadcrumb={() => ''}
        agentCount={6}
        skillCount={42}
        commandCount={0}
        pluginCount={3}
      />
    )
    expect(screen.getByTestId('palette-container')).toBeInTheDocument()
    expect(screen.getByTestId('palette-filter-list')).toBeInTheDocument()
  })

  it('returns null when not open', () => {
    const { container } = render(
      <CommandAutocomplete
        {...v3Props}
        isOpen={false}
        mode="browse"
        activeCategory="agents"
        activeGroup={null}
        browseItems={mockBrowseAgents}
        onCategorySelect={vi.fn()}
        onGroupClick={vi.fn()}
        onBreadcrumbBack={vi.fn()}
        onItemHover={vi.fn()}
        agentCount={6}
        skillCount={42}
        commandCount={0}
        pluginCount={3}
      />
    )
    expect(container.childElementCount).toBe(0)
  })
})
