/**
 * CommandAutocomplete Container Component
 * Epic A5: Slash Commands
 *
 * Mode router:
 * - `mode='browse'` → V4 two-column hierarchical layout
 * - `mode='filter'` → V4 flat filtered list with breadcrumbs
 * - fallback → null
 */

import { PaletteContainer } from './PaletteContainer'
import { PaletteCategoryColumn } from './PaletteCategoryColumn'
import { PaletteContentColumn } from './PaletteContentColumn'
import { PaletteFilterList } from './PaletteFilterList'
import type { CommandAutocompleteProps } from './types'

/**
 * Autocomplete palette container for slash commands.
 * Routes between V3 and V4 layouts based on `mode` prop.
 */
export function CommandAutocomplete(props: CommandAutocompleteProps) {
  const {
    inputValue,
    onSelect,
    isOpen,
    items,
    selectedIndex,
    setSelectedIndex,
    // V4 props
    mode,
    activeCategory,
    activeGroup,
    focusColumn,
    leftIndex,
    browseItems,
    onCategorySelect,
    onGroupClick,
    onBreadcrumbBack: _onBreadcrumbBack,
    onItemHover,
    getBreadcrumb,
    agentCount,
    skillCount,
    commandCount,
    pluginCount,
    className,
    style,
    detailLoading,
    maxHeight,
  } = props

  if (!isOpen) {
    return null
  }

  // V4 Mode: Two/three-column browse layout
  if (mode === 'browse' && activeCategory && onCategorySelect && browseItems) {
    const { pluginPacks } = props
    const isDrilledIntoPlugin = activeCategory === 'plugins' && activeGroup !== null

    return (
      <PaletteContainer
        mode="browse"
        className={className}
        style={style}
        wide={isDrilledIntoPlugin}
        maxHeight={maxHeight}
      >
        <PaletteCategoryColumn
          activeCategory={activeCategory}
          onCategorySelect={onCategorySelect}
          focusColumn={focusColumn ?? 'left'}
          leftIndex={leftIndex ?? 0}
          agentCount={agentCount ?? 0}
          skillCount={skillCount ?? 0}
          commandCount={commandCount ?? 0}
          pluginCount={pluginCount ?? 0}
        />

        {/* Three-column: plugin pack list (middle) + pack contents (right) */}
        {isDrilledIntoPlugin && pluginPacks ? (
          <>
            {/* Middle column: pack list with active pack highlighted */}
            <div className="w-[180px] shrink-0 border-r border-orion-border overflow-y-auto palette-scrollbar py-1">
              {pluginPacks.map((pack) => (
                <div
                  key={pack.id}
                  onClick={() => onGroupClick?.(pack.id)}
                  className={`
                    flex items-center h-[38px] px-4 cursor-pointer
                    transition-[background,color] duration-[50ms] ease-linear
                    ${pack.id === activeGroup
                      ? 'bg-orion-gold/[0.08] text-orion-gold'
                      : 'text-orion-fg-muted hover:text-orion-fg'
                    }
                  `.trim().replace(/\s+/g, ' ')}
                >
                  <span className="text-[13px] font-medium tracking-[0.01em] truncate">
                    {pack.label}
                  </span>
                </div>
              ))}
            </div>
            {/* Right column: pack contents */}
            <PaletteContentColumn
              browseItems={browseItems}
              selectedIndex={selectedIndex}
              focusColumn={focusColumn}
              onItemSelect={(index) => {
                const item = browseItems[index]
                if (item?.command) {
                  onSelect(item.command.name)
                }
              }}
              onItemHover={onItemHover ?? setSelectedIndex}
              loading={detailLoading && browseItems.length === 0}
            />
          </>
        ) : (
          /* Standard two-column: single content column */
          <PaletteContentColumn
            browseItems={browseItems}
            selectedIndex={selectedIndex}
            focusColumn={focusColumn}
            onItemSelect={(index) => {
              const item = browseItems[index]
              if (item?.command) {
                onSelect(item.command.name)
              } else if (item?.type === 'plugin' && onGroupClick) {
                onGroupClick(item.id)
              }
            }}
            onItemHover={onItemHover ?? setSelectedIndex}
            emptyMessage={activeCategory === 'plugins' ? 'No agent packs installed' : undefined}
            emptyHint={activeCategory === 'plugins' ? 'Browse the Marketplace to install packs' : undefined}
          />
        )}
      </PaletteContainer>
    )
  }

  // V4 Mode: Flat filtered list
  if (mode === 'filter') {
    return (
      <PaletteContainer mode="filter" className={className} style={style} maxHeight={maxHeight}>
        <PaletteFilterList
          items={items}
          selectedIndex={selectedIndex}
          onSelect={onSelect}
          onHover={onItemHover ?? setSelectedIndex}
          searchQuery={inputValue}
          getBreadcrumb={getBreadcrumb ?? (() => '')}
        />
      </PaletteContainer>
    )
  }

  return null
}
