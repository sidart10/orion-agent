/**
 * CanvasPanelHeader — Header bar for the canvas panel.
 * Supports file editing and generated HTML artifact layouts.
 */

'use client'

import { useState } from 'react'
import {
  FileText, Maximize2, Minimize2, Save, X, Loader2,
  Eye, Code2, ArrowDown, FileDown,
  Clock,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui'
import { useCanvasStore } from '@/stores/canvasStore'

export interface CanvasPanelHeaderProps {
  fileName?: string
  isDirty?: boolean
  isSaving?: boolean
  onSave?: () => void
  onClose: () => void
  // Version history controls
  onToggleHistory?: () => void
  showHistory?: boolean
  // Widget mode controls
  isWidgetMode?: boolean
  showViewToggle?: boolean
  showDownload?: boolean
  headerView?: 'preview' | 'code'
  onToggleHeaderView?: (view: 'preview' | 'code') => void
  onDownloadMain?: () => void
  onDownloadPng?: () => void
  onDownloadMd?: () => void
}

export function CanvasPanelHeader({
  fileName,
  isDirty,
  isSaving,
  onSave,
  onClose,
  onToggleHistory,
  showHistory,
  isWidgetMode,
  showViewToggle,
  showDownload,
  headerView,
  onToggleHeaderView,
  onDownloadMain,
  onDownloadPng,
  onDownloadMd,
}: CanvasPanelHeaderProps) {
  const isFullscreen = useCanvasStore((s) => s.isCanvasFullscreen)
  const toggleFullscreen = useCanvasStore((s) => s.toggleCanvasFullscreen)
  const [isDownloadOpen, setIsDownloadOpen] = useState(false)

  // ── Widget mode header ──
  if (isWidgetMode) {
    return (
      <div className="h-[52px] px-4 flex items-center justify-between border-b border-orion-border bg-orion-bg shrink-0">
        {/* LEFT: Title + Tab Toggle */}
        <div className="flex items-center h-full gap-4">
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-orion-gold shrink-0" />
            <span className="text-[14px] font-medium text-orion-fg truncate">{fileName || 'AI Widget'}</span>
          </div>

          {/* Tab-style Preview/Code toggle — only for generated artifacts
              (media has no meaningful "Code" view). The raw <button>s here are
              an accepted exception: this is a tab-underline affordance, not the
              icon-button pattern, so it intentionally is NOT a <Button>. */}
          {showViewToggle && (
            <div className="flex items-center h-full ml-2">
              <button
                onClick={() => onToggleHeaderView?.('preview')}
                className={cn(
                  'h-full flex items-center justify-center px-3 transition-all',
                  headerView === 'preview'
                    ? 'text-orion-gold border-b-2 border-orion-gold'
                    : 'text-orion-fg-muted hover:text-orion-fg'
                )}
                aria-label="Preview mode"
              >
                <Eye className="w-4 h-4" />
              </button>
              <div className="h-4 w-px bg-orion-border-muted mx-1" />
              <button
                onClick={() => onToggleHeaderView?.('code')}
                className={cn(
                  'h-full flex items-center justify-center px-3 transition-all',
                  headerView === 'code'
                    ? 'text-orion-gold border-b-2 border-orion-gold'
                    : 'text-orion-fg-muted hover:text-orion-fg'
                )}
                aria-label="Code mode"
              >
                <Code2 className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>

        {/* RIGHT: Actions */}
        <div className="flex items-center gap-3">
          {/* Download — only for generated artifacts (media is already a file
              on disk, so re-exporting it is redundant / strictly worse). */}
          {showDownload && (
            <div className="relative">
              <Button
                type="button"
                size="icon"
                variant="tertiary"
                onClick={() => setIsDownloadOpen(!isDownloadOpen)}
                className="no-underline h-7 w-7 p-0 border border-orion-border text-orion-fg-muted hover:text-orion-fg hover:border-orion-gold"
                aria-label="Download options"
              >
                <ArrowDown className="w-3.5 h-3.5" />
              </Button>

              {/* Download dropdown */}
              {isDownloadOpen && (
                <div className="absolute right-0 top-[calc(100%+8px)] w-48 bg-orion-surface border border-orion-border shadow-luxury z-50 flex flex-col">
                  <button
                    onClick={() => { onDownloadMain?.(); setIsDownloadOpen(false) }}
                    className="flex items-center gap-3 py-2.5 px-3 text-[12px] text-orion-fg hover:bg-orion-gold/[0.04] transition-colors"
                  >
                    <FileDown className="w-3.5 h-3.5 text-orion-fg-muted" />
                    Download as PDF
                  </button>
                  <button
                    onClick={() => { onDownloadPng?.(); setIsDownloadOpen(false) }}
                    className="flex items-center gap-3 py-2.5 px-3 text-[12px] text-orion-fg hover:bg-orion-gold/[0.04] transition-colors"
                  >
                    <FileDown className="w-3.5 h-3.5 text-orion-fg-muted" />
                    Download as PNG
                  </button>
                  <button
                    onClick={() => { onDownloadMd?.(); setIsDownloadOpen(false) }}
                    className="flex items-center gap-3 py-2.5 px-3 text-[12px] text-orion-fg hover:bg-orion-gold/[0.04] transition-colors"
                  >
                    <FileText className="w-3.5 h-3.5 text-orion-fg-muted" />
                    Download as Markdown
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Window controls */}
          <div className="flex items-center gap-1 ml-1">
            <Button
              type="button"
              size="icon"
              variant="tertiary"
              onClick={toggleFullscreen}
              className="no-underline h-auto w-auto p-1.5 text-orion-fg-muted hover:text-orion-fg"
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </Button>
            <Button
              type="button"
              size="icon"
              variant="tertiary"
              onClick={onClose}
              className="no-underline h-auto w-auto p-1.5 text-orion-fg-muted hover:text-orion-fg"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </Button>
          </div>
        </div>
      </div>
    )
  }

  // ── Standard file header ──
  return (
    <div className="h-[52px] px-4 flex items-center justify-between border-b border-orion-border bg-orion-bg shrink-0">
      <div className="flex items-center gap-2 min-w-0">
        {fileName && (
          <>
            <FileText className="w-4 h-4 text-orion-gold shrink-0" />
            <span className="text-sm font-medium text-orion-fg truncate">
              {fileName}
            </span>
          </>
        )}
        {isDirty && (
          <span
            className="w-2 h-2 rounded-full bg-orion-gold shrink-0"
            title="Unsaved changes"
            data-testid="dirty-indicator"
          />
        )}
        {isSaving && (
          <Loader2 className="w-3 h-3 animate-spin text-orion-fg-muted shrink-0" />
        )}
      </div>
      <div className="flex items-center gap-1">
        {onSave && (
          <Button
            type="button"
            size="icon"
            variant="tertiary"
            onClick={onSave}
            disabled={!isDirty}
            className={cn(
              'no-underline h-auto w-auto p-1.5',
              isDirty
                ? 'text-orion-fg-muted hover:text-orion-fg'
                : 'text-orion-fg-muted/40'
            )}
            title="Save (Cmd+S)"
            aria-label="Save file"
            data-testid="save-button"
          >
            <Save className="w-4 h-4" />
          </Button>
        )}
        {onToggleHistory && (
          <Button
            type="button"
            size="icon"
            variant="tertiary"
            onClick={onToggleHistory}
            className={cn(
              'no-underline h-auto w-auto p-1.5',
              showHistory
                ? 'text-orion-gold'
                : 'text-orion-fg-muted hover:text-orion-fg'
            )}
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
      </div>
    </div>
  )
}
