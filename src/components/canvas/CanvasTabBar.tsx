'use client'

import { useEffect, useRef, useState } from 'react'
import {
  Plus,
  Eye,
  GitCompare,
  TerminalSquare,
  Files,
  ListChecks,
  ClipboardList,
  Maximize2,
  Minimize2,
  Save,
  Clock,
  Loader2,
  X,
} from 'lucide-react'
import { motion, AnimatePresence, useReducedMotion, DURATION, EASE } from '@/lib/motion'
import { Button } from '@/components/ui'
import { useCanvasStore, isBufferPath, TOOL_PANEL_LABELS } from '@/stores/canvasStore'
import type { TabState, ToolPanelType } from '@/stores/canvasStore'

interface TabLabel {
  /** Always the bare fileName */
  primary: string
  /** Disambiguating parent folder(s) — only set when colliding */
  secondary?: string
}

/**
 * Compute display labels for tabs with collision disambiguation.
 * When 2+ tabs share the same fileName, progressively prepend parent
 * directory segments until each label is unique (VS Code algorithm).
 *
 * Returns structured labels: primary (fileName) + optional secondary
 * (parent folder path) for two-line tab rendering.
 *
 * Track C2: tool-panel tabs (kind === 'tool-panel') are NOT path-backed, so
 * they short-circuit to their bare fileName (the panel-type label) and never
 * participate in the artifact-tab path-disambiguation walk.
 */
export function getTabDisplayLabels(tabs: TabState[]): Map<string, TabLabel> {
  const labels = new Map<string, TabLabel>()

  // Tool-panel tabs: bare label, excluded from path disambiguation.
  const artifactTabs = tabs.filter((t) => t.kind !== 'tool-panel')
  for (const tab of tabs) {
    if (tab.kind === 'tool-panel') {
      labels.set(tab.id, { primary: tab.fileName })
    }
  }

  // Group artifact tabs by fileName to find collisions
  const nameGroups = new Map<string, TabState[]>()
  for (const tab of artifactTabs) {
    const group = nameGroups.get(tab.fileName) ?? []
    group.push(tab)
    nameGroups.set(tab.fileName, group)
  }

  for (const tab of artifactTabs) {
    const group = nameGroups.get(tab.fileName)!

    if (group.length <= 1) {
      labels.set(tab.id, { primary: tab.fileName })
    } else {
      // Walk up path segments until this tab's label is unique
      const segments = tab.filePath.split('/')
      let depth = 1
      let fullLabel = tab.fileName

      while (depth < segments.length) {
        depth++
        fullLabel = segments.slice(-depth).join('/')

        const matchCount = group.filter((t) => {
          const tSegments = t.filePath.split('/')
          return tSegments.slice(-depth).join('/') === fullLabel
        }).length

        if (matchCount <= 1) break
      }

      // Extract the disambiguating prefix (everything before /fileName)
      const secondary =
        depth > 1
          ? segments.slice(-depth, -1).join('/')
          : undefined

      labels.set(tab.id, { primary: tab.fileName, secondary })
    }
  }

  return labels
}

/**
 * Launcher menu ordering.
 * WORKING PANELS ONLY (visual-pass decision 2026-06-05): terminal/files/plan
 * are unbuilt stubs ("coming in C5") — re-add here when each panel is built.
 */
const TOOL_PANEL_ORDER: ToolPanelType[] = [
  'preview',
  'diff',
  'background-tasks',
]

const TOOL_PANEL_ICONS: Record<
  ToolPanelType,
  React.ComponentType<{ className?: string }>
> = {
  preview: Eye,
  diff: GitCompare,
  terminal: TerminalSquare,
  files: Files,
  'background-tasks': ListChecks,
  plan: ClipboardList,
}

/**
 * The `+`/launcher menu (Track C2). A `+` button in the tab row opens a popover
 * listing the typed panel types; selecting one calls `openToolPanel(type)`.
 * Sharp corners + orion tokens (orion-component-standards). The popover entrance
 * is `motion/react`, gated by useReducedMotion + DURATION/EASE tokens
 * (motion-conventions Rule 3/4).
 */
function CanvasLauncher() {
  const openToolPanel = useCanvasStore((s) => s.openToolPanel)
  const openTabs = useCanvasStore((s) => s.openTabs)
  const [open, setOpen] = useState(false)
  const reduce = useReducedMotion()
  const anchorRef = useRef<HTMLDivElement>(null)

  // Display-only: a panel type already open in this canvas renders as
  // active (gold icon + active-dot in the hint column).
  const openPanelTypes = new Set(
    openTabs
      .filter((t) => t.kind === 'tool-panel' && t.toolPanelType)
      .map((t) => t.toolPanelType),
  )

  // Dismiss on outside-click / Escape.
  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <div ref={anchorRef} className="relative">
      <button
        type="button"
        aria-label="Open panel"
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="canvas-launcher"
        className="rounded-6 flex items-center justify-center px-2 text-orion-fg-subtle hover:text-orion-fg hover:bg-orion-gold/[0.06] focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold transition-colors"
        style={{ height: 30, minWidth: 26 }}
        onClick={() => setOpen((v) => !v)}
      >
        <Plus className="w-4 h-4" />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            role="menu"
            aria-label="Open panel"
            data-testid="canvas-launcher-menu"
            className="rounded-6 absolute top-full left-0 z-50 mt-1 p-2 bg-orion-bg-tertiary border border-orion-border"
            style={{ width: 270, boxShadow: '0 16px 42px rgba(0,0,0,0.45)' }}
            initial={reduce ? false : { opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: -4 }}
            transition={
              reduce
                ? { duration: 0 }
                : { duration: DURATION.entrance, ease: EASE.luxury }
            }
          >
            {TOOL_PANEL_ORDER.map((type) => {
              const Icon = TOOL_PANEL_ICONS[type]
              const isOpenPanel = openPanelTypes.has(type)
              return (
                <button
                  key={type}
                  type="button"
                  role="menuitem"
                  data-testid={`launcher-item-${type}`}
                  className={`rounded-6 w-full items-center px-2 text-left transition-colors focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold hover:bg-orion-gold/[0.06] hover:text-orion-fg ${
                    isOpenPanel
                      ? 'bg-orion-gold/[0.06] text-orion-fg'
                      : 'text-orion-fg-muted'
                  }`}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '22px 1fr auto',
                    gap: 8,
                    height: 34,
                    fontSize: 12,
                  }}
                  onClick={() => {
                    openToolPanel(type)
                    setOpen(false)
                  }}
                >
                  <Icon
                    className={`w-3.5 h-3.5 shrink-0 ${
                      isOpenPanel ? 'text-orion-gold' : 'text-orion-fg-faint'
                    }`}
                  />
                  <span className="truncate">{TOOL_PANEL_LABELS[type]}</span>
                  {/* Shortcut-hint column — cosmetic display-only. No real
                      keybindings exist for panels today; open panels show an
                      active-dot instead. */}
                  {isOpenPanel ? (
                    <span className="rounded-dot w-1.5 h-1.5 bg-orion-gold" />
                  ) : (
                    <span />
                  )}
                </button>
              )
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

export interface CanvasTabBarProps {
  /**
   * Tool-panel chrome mode (visual-pass 2026-06-05): the tab-row is the SOLE
   * top chrome — always rendered (even at 1 tab) with a right cluster of
   * Fullscreen + Close reusing the CanvasPanelHeader control treatment.
   * `onClose` is the same close handler CanvasPanelHeader received.
   */
  onClose?: () => void
  isDirty?: boolean
  isSaving?: boolean
  onSave?: () => void
  onToggleHistory?: () => void
  showHistory?: boolean
}

export default function CanvasTabBar({
  onClose,
  isDirty,
  isSaving,
  onSave,
  onToggleHistory,
  showHistory,
}: CanvasTabBarProps = {}) {
  const openTabs = useCanvasStore((s) => s.openTabs)
  const activeTabId = useCanvasStore((s) => s.activeTabId)
  const switchTab = useCanvasStore((s) => s.switchTab)
  const removeTab = useCanvasStore((s) => s.removeTab)
  const isFullscreen = useCanvasStore((s) => s.isCanvasFullscreen)
  const toggleFullscreen = useCanvasStore((s) => s.toggleCanvasFullscreen)

  const withChrome = onClose !== undefined

  // Artifact composition: hide when 0/1 tabs unless this row is the top chrome.
  // Chrome mode is the single visible navigation surface for artifact files:
  // tabs + launcher + save/history/fullscreen/close.
  if (!withChrome && openTabs.length <= 1) return null

  const displayLabels = getTabDisplayLabels(openTabs)

  return (
    <div
      role="tablist"
      className="flex items-center gap-0.5 px-3 shrink-0 border-b border-orion-border bg-orion-bg"
      style={{ height: 42 }}
    >
      {openTabs.map((tab) => {
        const isActive = tab.id === activeTabId
        const isToolPanel = tab.kind === 'tool-panel'
        const { primary, secondary } = displayLabels.get(tab.id) ?? {
          primary: tab.fileName,
        }
        const PanelIcon = isToolPanel && tab.toolPanelType
          ? TOOL_PANEL_ICONS[tab.toolPanelType]
          : null
        return (
          <div
            key={tab.id}
            role="tab"
            aria-selected={isActive ? 'true' : 'false'}
            data-tab-kind={isToolPanel ? 'tool-panel' : 'artifact'}
            tabIndex={isActive ? 0 : -1}
            title={
              isToolPanel
                ? primary
                : isBufferPath(tab.filePath)
                  ? tab.fileName
                  : tab.filePath
            }
            className={`rounded-6 group relative flex items-center gap-[7px] px-2.5 text-[12px] cursor-pointer transition-colors focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold ${
              isActive
                ? 'bg-orion-bg-tertiary text-orion-fg'
                : 'text-orion-fg-subtle hover:text-orion-fg'
            }`}
            style={{ height: 30, minWidth: 96 }}
            onClick={() => switchTab(tab.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                switchTab(tab.id)
              } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                e.preventDefault()
                const currentIndex = openTabs.findIndex((t) => t.id === tab.id)
                const nextIndex = e.key === 'ArrowRight'
                  ? (currentIndex + 1) % openTabs.length
                  : (currentIndex - 1 + openTabs.length) % openTabs.length
                const nextTab = e.currentTarget.parentElement?.children[nextIndex] as HTMLElement
                nextTab?.focus()
              } else if (e.key === 'Delete' || e.key === 'Backspace') {
                e.preventDefault()
                removeTab(tab.id)
              }
            }}
          >
            {PanelIcon && (
              <PanelIcon
                data-testid="tool-panel-icon"
                className="w-3.5 h-3.5 shrink-0 text-orion-gold"
              />
            )}
            {(tab.isDirty || (withChrome && isActive && isDirty)) && (
              <span
                data-testid="dirty-indicator"
                className="rounded-dot w-2 h-2 bg-orion-gold"
              />
            )}
            <span className="flex flex-col min-w-0 max-w-[180px]">
              <span className="truncate">{primary}</span>
              {secondary && (
                <span className="truncate text-xs text-orion-fg-muted leading-tight">
                  {secondary}
                </span>
              )}
            </span>
            <button
              tabIndex={-1}
              aria-label={`Close ${primary}${secondary ? ` (${secondary})` : ''}`}
              className="rounded-dot ml-1 inline-flex h-[14px] w-[14px] shrink-0 items-center justify-center bg-orion-bg-tertiary text-[9px] leading-none text-orion-fg-faint opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-orion-fg"
              onClick={(e) => {
                e.stopPropagation()
                removeTab(tab.id)
              }}
            >
              &times;
            </button>
          </div>
        )
      })}
      <CanvasLauncher />
      {withChrome && (
        <>
          <div className="flex-1" />
          {onSave && (
            <Button
              type="button"
              size="icon"
              variant="tertiary"
              onClick={onSave}
              disabled={!isDirty}
              className={`no-underline h-auto w-auto p-1.5 ${
                isDirty
                  ? 'text-orion-fg-muted hover:text-orion-fg'
                  : 'text-orion-fg-muted/40'
              }`}
              title="Save (Cmd+S)"
              aria-label="Save file"
              data-testid="save-button"
            >
              <Save className="w-4 h-4" />
            </Button>
          )}
          {isSaving && (
            <Loader2
              className="w-3 h-3 animate-spin text-orion-fg-muted shrink-0"
              data-testid="saving-indicator"
            />
          )}
          {onToggleHistory && (
            <Button
              type="button"
              size="icon"
              variant="tertiary"
              onClick={onToggleHistory}
              className={`no-underline h-auto w-auto p-1.5 ${
                showHistory
                  ? 'text-orion-gold'
                  : 'text-orion-fg-muted hover:text-orion-fg'
              }`}
              title="Version history"
              aria-label="Version history"
              data-testid="history-button"
            >
              <Clock className="w-4 h-4" />
            </Button>
          )}
          <Button
            type="button"
            size="icon"
            variant="tertiary"
            onClick={toggleFullscreen}
            className="no-underline h-auto w-auto p-1.5 text-orion-fg-muted hover:text-orion-fg"
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            data-testid="fullscreen-button"
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </Button>
          <Button
            type="button"
            size="icon"
            variant="tertiary"
            onClick={onClose}
            className="no-underline h-auto w-auto p-1.5 text-orion-fg-muted hover:text-orion-fg"
            aria-label="Close canvas"
            data-testid="close-button"
          >
            <X className="w-4 h-4" />
          </Button>
        </>
      )}
    </div>
  )
}
