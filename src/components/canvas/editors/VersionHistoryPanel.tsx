/**
 * VersionHistoryPanel — Side panel showing page version history.
 *
 * Displays a list of saved versions with relative timestamps, optional labels,
 * a diff viewer comparing a selected version to current content, and one-click
 * restore. Manual snapshots can be created with an optional label.
 *
 * Uses the 'diff' package for unified diff computation.
 * All orion-* design tokens, non-technical language.
 */

'use client'

import { useCallback, useEffect, useState } from 'react'
import { Bookmark, ChevronLeft, RotateCcw, Save } from 'lucide-react'
import { createPatch } from 'diff'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui'
import {
  saveVersion,
  listVersions,
  getVersion,
} from '@/lib/canvas/version-history'
import type { PageVersion } from '@/db/schema/pageVersions'

// ─── Types ───────────────────────────────────────────────────────────────────

type VersionSummary = Omit<PageVersion, 'content'>

interface VersionHistoryPanelProps {
  /** PARA entity ID for the current page */
  entityId: string
  /** PARA entity type (project, area, resource, etc.) */
  entityType: string
  /** Current editor content for diff comparison */
  currentContent: string
  /** Callback when user restores a version */
  onRestore: (content: string) => void
  /** Close the panel */
  onClose: () => void
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function formatRelativeTime(timestampMs: number): string {
  const now = Date.now()
  const diffMs = now - timestampMs
  const diffSeconds = Math.floor(diffMs / 1000)
  const diffMinutes = Math.floor(diffSeconds / 60)
  const diffHours = Math.floor(diffMinutes / 60)
  const diffDays = Math.floor(diffHours / 24)

  if (diffSeconds < 60) return 'just now'
  if (diffMinutes === 1) return '1 minute ago'
  if (diffMinutes < 60) return `${diffMinutes} minutes ago`
  if (diffHours === 1) return '1 hour ago'
  if (diffHours < 24) return `${diffHours} hours ago`
  if (diffDays === 1) return 'yesterday'
  if (diffDays < 7) return `${diffDays} days ago`
  if (diffDays < 30) {
    const weeks = Math.floor(diffDays / 7)
    return weeks === 1 ? '1 week ago' : `${weeks} weeks ago`
  }
  if (diffDays < 365) {
    const months = Math.floor(diffDays / 30)
    return months === 1 ? '1 month ago' : `${months} months ago`
  }
  const years = Math.floor(diffDays / 365)
  return years === 1 ? '1 year ago' : `${years} years ago`
}

/**
 * Parse a unified diff string into line-by-line entries for rendering.
 */
interface DiffLine {
  type: 'added' | 'removed' | 'context' | 'header'
  text: string
}

function parseDiffLines(patch: string): DiffLine[] {
  const lines = patch.split('\n')
  const result: DiffLine[] = []

  for (const line of lines) {
    // Skip the diff header lines (---, +++, Index, ===)
    if (line.startsWith('Index:') || line.startsWith('===') || line.startsWith('---') || line.startsWith('+++')) {
      continue
    }
    if (line.startsWith('@@')) {
      result.push({ type: 'header', text: line })
    } else if (line.startsWith('+')) {
      result.push({ type: 'added', text: line.slice(1) })
    } else if (line.startsWith('-')) {
      result.push({ type: 'removed', text: line.slice(1) })
    } else if (line.startsWith(' ')) {
      result.push({ type: 'context', text: line.slice(1) })
    }
  }

  return result
}

// ─── Component ───────────────────────────────────────────────────────────────

export function VersionHistoryPanel({
  entityId,
  entityType,
  currentContent,
  onRestore,
  onClose,
}: VersionHistoryPanelProps) {
  const [versions, setVersions] = useState<VersionSummary[]>([])
  const [selectedVersion, setSelectedVersion] = useState<PageVersion | null>(null)
  const [diffLines, setDiffLines] = useState<DiffLine[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [labelInput, setLabelInput] = useState('')
  const [showLabelInput, setShowLabelInput] = useState(false)

  // Load version list on mount and when entityId changes
  const loadVersions = useCallback(async () => {
    setIsLoading(true)
    try {
      const list = await listVersions(entityId)
      setVersions(list)
    } catch {
      // Silently handle — empty list is fine
      setVersions([])
    } finally {
      setIsLoading(false)
    }
  }, [entityId])

  useEffect(() => {
    loadVersions()
  }, [loadVersions])

  // Select a version and compute diff
  const handleSelectVersion = useCallback(async (versionId: string) => {
    try {
      const version = await getVersion(versionId)
      if (!version) return

      setSelectedVersion(version)

      // Compute diff: version content (old) vs current content (new)
      const patch = createPatch(
        'page',
        version.content,
        currentContent,
        'Saved version',
        'Current',
        { context: 3 },
      )
      setDiffLines(parseDiffLines(patch))
    } catch {
      // Handle error silently
    }
  }, [currentContent])

  // Restore selected version
  const handleRestore = useCallback(async () => {
    if (!selectedVersion) return
    onRestore(selectedVersion.content)
    setSelectedVersion(null)
  }, [selectedVersion, onRestore])

  // Manual save with optional label
  const handleManualSave = useCallback(async () => {
    setIsSaving(true)
    try {
      const label = labelInput.trim() || undefined
      await saveVersion(entityId, entityType, currentContent, label, true)
      setLabelInput('')
      setShowLabelInput(false)
      // Refresh list
      await loadVersions()
    } catch {
      // Handle error silently
    } finally {
      setIsSaving(false)
    }
  }, [entityId, entityType, currentContent, labelInput, loadVersions])

  // ── Diff detail view ──
  if (selectedVersion) {
    return (
      <div className="h-full flex flex-col bg-orion-bg border-l border-orion-border">
        {/* Header */}
        <div className="h-[52px] px-4 flex items-center justify-between border-b border-orion-border shrink-0">
          <button
            onClick={() => setSelectedVersion(null)}
            className="flex items-center gap-1.5 text-sm text-orion-fg-muted hover:text-orion-fg transition-colors"
          >
            <ChevronLeft className="w-4 h-4" />
            Back
          </button>
          <Button
            variant="default"
            size="sm"
            onClick={handleRestore}
            className="gap-1.5"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Restore this version
          </Button>
        </div>

        {/* Version info */}
        <div className="px-4 py-3 border-b border-orion-border-muted">
          <p className="text-sm text-orion-fg">
            {formatRelativeTime(selectedVersion.createdAt)}
          </p>
          {selectedVersion.label && (
            <p className="text-xs text-orion-gold mt-0.5">{selectedVersion.label}</p>
          )}
          <p className="text-xs text-orion-fg-muted mt-1">
            Changes between this saved version and the current page
          </p>
        </div>

        {/* Diff viewer */}
        <div className="flex-1 overflow-y-auto">
          {diffLines.length === 0 ? (
            <div className="flex items-center justify-center h-full text-sm text-orion-fg-muted">
              No differences found
            </div>
          ) : (
            <div className="font-mono text-xs leading-relaxed">
              {diffLines.map((line, i) => {
                if (line.type === 'header') {
                  return (
                    <div
                      key={i}
                      className="px-4 py-1 bg-orion-bg-tertiary text-orion-fg-muted border-y border-orion-border-subtle"
                    >
                      {line.text}
                    </div>
                  )
                }
                return (
                  <div
                    key={i}
                    className={cn(
                      'px-4 py-0.5 whitespace-pre-wrap break-words',
                      line.type === 'added' && 'bg-orion-success/10 text-orion-fg',
                      line.type === 'removed' && 'bg-orion-error/10 text-orion-fg',
                      line.type === 'context' && 'text-orion-fg-muted',
                    )}
                  >
                    <span className="inline-block w-4 shrink-0 text-orion-fg-subtle select-none">
                      {line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' '}
                    </span>
                    {line.text}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    )
  }

  // ── Version list view ──
  return (
    <div className="h-full flex flex-col bg-orion-bg border-l border-orion-border">
      {/* Header */}
      <div className="h-[52px] px-4 flex items-center justify-between border-b border-orion-border shrink-0">
        <span className="text-sm font-medium text-orion-fg">History</span>
        <button
          onClick={onClose}
          className="text-xs text-orion-fg-muted hover:text-orion-fg transition-colors"
        >
          Close
        </button>
      </div>

      {/* Manual save section */}
      <div className="px-4 py-3 border-b border-orion-border-muted">
        {showLabelInput ? (
          <div className="flex flex-col gap-2">
            <input
              type="text"
              value={labelInput}
              onChange={(e) => setLabelInput(e.target.value)}
              placeholder="Add a label (optional)"
              className="w-full px-3 py-1.5 text-sm bg-orion-bg-tertiary border border-orion-border text-orion-fg placeholder:text-orion-fg-subtle focus:outline-none focus:border-orion-gold"
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleManualSave()
                if (e.key === 'Escape') setShowLabelInput(false)
              }}
              autoFocus
            />
            <div className="flex items-center gap-2">
              <Button
                variant="default"
                size="sm"
                onClick={handleManualSave}
                disabled={isSaving}
                className="gap-1.5"
              >
                <Save className="w-3.5 h-3.5" />
                {isSaving ? 'Saving...' : 'Save snapshot'}
              </Button>
              <button
                onClick={() => { setShowLabelInput(false); setLabelInput('') }}
                className="text-xs text-orion-fg-muted hover:text-orion-fg transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setShowLabelInput(true)}
            className="w-full gap-1.5"
          >
            <Bookmark className="w-3.5 h-3.5" />
            Save a snapshot
          </Button>
        )}
      </div>

      {/* Version list */}
      <div className="flex-1 overflow-y-auto">
        {isLoading ? (
          <div className="flex items-center justify-center py-8 text-sm text-orion-fg-muted">
            Loading history...
          </div>
        ) : versions.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-8 text-center px-4">
            <p className="text-sm text-orion-fg-muted">No saved versions yet</p>
            <p className="text-xs text-orion-fg-subtle mt-1">
              Versions are saved automatically as you edit
            </p>
          </div>
        ) : (
          <div className="flex flex-col">
            {versions.map((version) => (
              <button
                key={version.id}
                onClick={() => handleSelectVersion(version.id)}
                className="w-full text-left px-4 py-3 border-b border-orion-border-subtle hover:bg-orion-gold/[0.04] transition-colors duration-100"
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm text-orion-fg">
                    {formatRelativeTime(version.createdAt)}
                  </span>
                  {version.isManual === 1 && (
                    <span className="flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-medium text-orion-gold bg-orion-gold/20">
                      <Bookmark className="w-2.5 h-2.5" />
                      Saved
                    </span>
                  )}
                </div>
                {version.label && (
                  <p className="text-xs text-orion-fg-muted mt-0.5 truncate">
                    {version.label}
                  </p>
                )}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
