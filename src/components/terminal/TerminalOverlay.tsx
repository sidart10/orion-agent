/**
 * TerminalOverlay
 *
 * Bottom-sheet overlay containing one or more terminal tabs.
 * Renders inside ChatColumn's <main> (which has `position: relative`).
 *
 * Key behaviours:
 *  - Absolute-positioned at the bottom of the chat area
 *  - Default 45% height, draggable 20-80% via the drag handle
 *  - Up to 8 tabs, each with its own PTY (hidden tabs stay alive)
 *  - Escape already wired in KeyboardShortcutProvider (Phase 1)
 *  - Height persisted in layoutStore.terminalHeight
 */

'use client'

import { useState, useCallback, useEffect, useRef } from 'react'
import { useLayoutStore } from '@/stores/layoutStore'
import { useProjectStore } from '@/stores/projectStore'
import { getDefaultShell } from '@/lib/terminal/shell'
import { getOrionRoot, isPathServiceReady } from '@/lib/path-service'
import { TerminalTabBar, type Tab } from './TerminalTabBar'
import { TerminalInstance } from './TerminalInstance'

// ---------- helpers ----------

function makeTabId(): string {
  return crypto.randomUUID()
}

/** Extract shell name from path (e.g., '/bin/zsh' → 'zsh', 'pwsh.exe' → 'pwsh') */
function getShellName(): string {
  const { shell } = getDefaultShell()
  const name = shell.split('/').pop() ?? shell
  return name.replace(/\.exe$/i, '')
}

function defaultTab(): Tab {
  return { id: makeTabId(), label: getShellName() }
}

// ---------- component ----------

export function TerminalOverlay() {
  const terminalHeight = useLayoutStore((s) => s.terminalHeight)
  const isTerminalOpen = useLayoutStore((s) => s.isTerminalOpen)
  const closeTerminal = useLayoutStore((s) => s.closeTerminal)
  const setTerminalHeight = useLayoutStore((s) => s.setTerminalHeight)

  // Resolve cwd: active project path → vault root → $HOME (useTerminal fallback)
  // The vault root goes through Rust's normalize_vault_cwd() which creates a
  // ~/Orion/Home symlink so the prompt shows "Home" instead of the Firebase UID.
  const currentProjectId = useProjectStore((s) => s.currentProjectId)
  const allProjects = useProjectStore((s) => s.allProjects)
  const terminalCwd = (() => {
    if (currentProjectId) {
      const proj = allProjects.find((p) => p.id === currentProjectId)
      if (proj?.path) return proj.path
    }
    try {
      if (isPathServiceReady()) return getOrionRoot()
    } catch {
      // Path service not ready — fall through to undefined
    }
    return undefined
  })()

  // Tab state (internal -- not persisted)
  const [tabs, setTabs] = useState<Tab[]>(() => [defaultTab()])
  const [activeTabId, setActiveTabId] = useState(() => tabs[0].id)

  // ---- Tab actions ----

  const handleNewTab = useCallback(() => {
    const tab = defaultTab()
    setTabs((prev) => [...prev, tab])
    setActiveTabId(tab.id)
  }, [])

  const handleCloseTab = useCallback(
    (id: string) => {
      setTabs((prev) => {
        const next = prev.filter((t) => t.id !== id)
        if (next.length === 0) {
          // Last tab closed -- close the entire overlay
          closeTerminal()
          return prev // state won't matter since overlay unmounts
        }
        // If the closed tab was active, switch to the nearest neighbour
        if (id === activeTabId) {
          const oldIdx = prev.findIndex((t) => t.id === id)
          const newIdx = Math.min(oldIdx, next.length - 1)
          setActiveTabId(next[newIdx].id)
        }
        return next
      })
    },
    [activeTabId, closeTerminal]
  )

  const handleSelectTab = useCallback((id: string) => {
    setActiveTabId(id)
  }, [])

  // ---- Drag-to-resize ----

  const isDraggingRef = useRef(false)
  const overlayRef = useRef<HTMLDivElement | null>(null)

  const handleDragStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      isDraggingRef.current = true

      const onMouseMove = (ev: MouseEvent) => {
        if (!isDraggingRef.current) return
        const parent = overlayRef.current?.parentElement
        if (!parent) return

        const parentRect = parent.getBoundingClientRect()
        const offsetFromBottom = parentRect.bottom - ev.clientY
        const pct = (offsetFromBottom / parentRect.height) * 100
        setTerminalHeight(pct)
      }

      const onMouseUp = () => {
        isDraggingRef.current = false
        document.removeEventListener('mousemove', onMouseMove)
        document.removeEventListener('mouseup', onMouseUp)
      }

      document.addEventListener('mousemove', onMouseMove)
      document.addEventListener('mouseup', onMouseUp)
    },
    [setTerminalHeight]
  )

  // Cleanup drag listeners on unmount
  useEffect(() => {
    return () => {
      isDraggingRef.current = false
    }
  }, [])

  // Cmd+W closes active tab (or entire terminal if last tab)
  useEffect(() => {
    if (!isTerminalOpen) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey && e.key === 'w') {
        e.preventDefault()
        e.stopPropagation()
        handleCloseTab(activeTabId)
      }
    }

    document.addEventListener('keydown', handleKeyDown, true)
    return () => document.removeEventListener('keydown', handleKeyDown, true)
  }, [isTerminalOpen, activeTabId, handleCloseTab])

  return (
    <div
      ref={overlayRef}
      className="absolute bottom-0 left-0 right-0 z-30 flex flex-col border-t border-[#2D2D2D]"
      style={{ height: `${terminalHeight}%` }}
    >
      {/* Drag handle */}
      <div
        onMouseDown={handleDragStart}
        className="h-1.5 cursor-row-resize bg-[#1A1A1A] hover:bg-orion-gold/20 transition-colors flex items-center justify-center"
      >
        <div className="w-8 h-0.5 bg-[#555]" />
      </div>

      {/* Tab bar */}
      <TerminalTabBar
        tabs={tabs}
        activeTabId={activeTabId}
        onSelectTab={handleSelectTab}
        onNewTab={handleNewTab}
        onCloseTab={handleCloseTab}
        onMinimize={closeTerminal}
        onClose={closeTerminal}
      />

      {/* Terminal instances — flex-col so children can use h-full */}
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden" style={{ backgroundColor: '#0D0D0D' }}>
        {tabs.map((tab) => (
          <TerminalInstance
            key={tab.id}
            cwd={terminalCwd}
            isVisible={tab.id === activeTabId}
          />
        ))}
      </div>
    </div>
  )
}
