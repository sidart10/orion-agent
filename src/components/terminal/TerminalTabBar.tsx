/**
 * TerminalTabBar
 *
 * Tab bar for the terminal overlay. Gold accent follows the Orion design
 * language. Supports up to 8 simultaneous tabs.
 */

'use client'

interface Tab {
  id: string
  label: string
}

interface TerminalTabBarProps {
  tabs: Tab[]
  activeTabId: string
  onSelectTab: (id: string) => void
  onNewTab: () => void
  onCloseTab: (id: string) => void
  onMinimize: () => void
  onClose: () => void
}

export function TerminalTabBar({
  tabs,
  activeTabId,
  onSelectTab,
  onNewTab,
  onCloseTab,
  onMinimize,
  onClose,
}: TerminalTabBarProps) {
  return (
    <div className="flex items-center h-9 bg-[#1A1A1A] border-b border-[#2D2D2D] px-3 select-none">
      {/* Gold label */}
      <span className="text-xs font-semibold uppercase tracking-wider text-orion-gold mr-3">
        Terminal
      </span>

      {/* Tabs */}
      <div className="flex items-center gap-1 flex-1 min-w-0 overflow-x-auto">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            onClick={() => onSelectTab(tab.id)}
            className={`flex items-center gap-1.5 px-2 py-1 text-xs transition-colors ${
              tab.id === activeTabId
                ? 'text-orion-gold border-b-2 border-orion-gold'
                : 'text-orion-fg-muted hover:text-orion-fg'
            }`}
          >
            <span className="truncate max-w-[100px]">{tab.label}</span>
            {tabs.length > 1 && (
              <span
                onClick={(e) => {
                  e.stopPropagation()
                  onCloseTab(tab.id)
                }}
                className="text-orion-fg-subtle hover:text-orion-fg ml-1 cursor-pointer"
              >
                x
              </span>
            )}
          </button>
        ))}
        {tabs.length < 8 && (
          <button
            onClick={onNewTab}
            className="text-orion-fg-subtle hover:text-orion-fg-muted text-xs px-1.5 py-1 transition-colors"
            aria-label="New terminal tab"
          >
            +
          </button>
        )}
      </div>

      {/* Controls */}
      <div className="flex items-center gap-1 ml-2">
        <button
          onClick={onMinimize}
          className="text-orion-fg-muted hover:text-orion-fg p-1 transition-colors text-xs"
          aria-label="Minimize terminal"
        >
          &#x2014;
        </button>
        <button
          onClick={onClose}
          className="text-orion-fg-muted hover:text-orion-fg p-1 transition-colors text-xs"
          aria-label="Close terminal"
        >
          x
        </button>
      </div>
    </div>
  )
}

export type { Tab }
