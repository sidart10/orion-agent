'use client'

import { useState, useCallback, useMemo } from 'react'
import type { MarketplaceItem } from '@/lib/plugins/types'
import { InstallDialogFlow, type GithubInstallSource } from './install-dialog'

/** GitHub mark (rendered as-shipped — currentColor, never recolored). */
function GithubMark() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="w-[13px] h-[13px] shrink-0 text-orion-fg-subtle"
      aria-hidden="true"
    >
      <path d="M9 19c-5 1.5-5-2.5-7-3m14 6v-3.9a3.4 3.4 0 0 0-1-2.6c3-.3 6-1.5 6-6.5a5 5 0 0 0-1.4-3.5 4.7 4.7 0 0 0-.1-3.5s-1.1-.3-3.5 1.3a12 12 0 0 0-6.5 0C6.1.7 5 1 5 1a4.7 4.7 0 0 0-.1 3.5A5 5 0 0 0 3.5 8c0 5 3 6.2 6 6.5a3.4 3.4 0 0 0-1 2.6V21" />
    </svg>
  )
}

/**
 * Parse a GitHub input string into repo and optional ref.
 *
 * Accepts:
 * - `owner/repo` (short form)
 * - `owner/repo@branch` (short form with ref)
 * - `https://github.com/owner/repo` (full URL)
 * - `https://github.com/owner/repo.git` (full URL with .git)
 * - `https://github.com/owner/repo@branch` (full URL with ref)
 *
 * Returns null if input cannot be parsed.
 */
export function parseGithubInput(input: string): { repo: string; ref?: string } | null {
  const trimmed = input.trim()
  if (!trimmed) return null

  // Full URL: https://github.com/owner/repo (optionally with .git and @ref)
  const urlMatch = trimmed.match(/github\.com\/([^/]+\/[^/]+?)(?:\.git)?(?:@(.+))?$/)
  if (urlMatch) return { repo: urlMatch[1], ref: urlMatch[2] || undefined }

  // Short form: owner/repo or owner/repo@branch
  const shortMatch = trimmed.match(/^([^/]+\/[^/@]+)(?:@(.+))?$/)
  if (shortMatch) return { repo: shortMatch[1], ref: shortMatch[2] || undefined }

  return null
}

/**
 * Build a minimal synthetic MarketplaceItem for a BYO GitHub repo so the shared
 * install dialog can render. It carries NO marketplace coordinates (so the dialog
 * derives `verified=false` and uses the github install path) and NO fabricated
 * counts/connectors — the disclosure shows only what is actually known.
 */
function githubItem(repo: string): MarketplaceItem {
  return {
    id: repo,
    kind: 'plugin',
    name: repo.split('/').pop() || repo,
    description: `GitHub plugin from ${repo}`,
    creator: { name: repo.split('/')[0] || repo },
    pricing: { display: 'FREE', priceCents: 0, variant: 'free' },
    installCount: 0,
    categories: [],
    keywords: [],
    isInstalled: false,
    isFeatured: false,
  }
}

/**
 * "Bring your own" GitHub install block.
 *
 * A first-class but deliberately SECONDARY path next to curated plugins:
 * install any plugin straight from a GitHub repo, pinned to the exact commit
 * with capability disclosure before anything runs. Curated stays the safe
 * default — this is the explicit unverified-source entry point (P4-c).
 *
 * "Add plugin" does NOT install inline. It opens the shared InstallDialogFlow in
 * its UNVERIFIED state (provenance banner + UnverifiedOptIn + capability
 * disclosure) — the AI-WITH-YOU seam. The dialog owns the `installPluginGithub
 * (..., allowUnverifiedSource=true)` call AFTER the user's explicit opt-in.
 */
export function GithubInstallInput() {
  const [inputValue, setInputValue] = useState('')
  // The github source to install; non-null while the install dialog is open.
  const [pendingSource, setPendingSource] = useState<GithubInstallSource | null>(null)

  const parsed = useMemo(() => parseGithubInput(inputValue), [inputValue])

  const openDialog = useCallback(() => {
    if (!parsed || pendingSource) return
    // Route to the unverified-install dialog instead of installing directly.
    // The dialog handles the opt-in, the github install, loadPlugins, and toasts.
    setPendingSource({ repo: parsed.repo, ref: parsed.ref })
  }, [parsed, pendingSource])

  const handleClose = useCallback(() => {
    setPendingSource(null)
    setInputValue('')
  }, [])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' && parsed && !pendingSource) {
        e.preventDefault()
        openDialog()
      }
    },
    [parsed, pendingSource, openDialog],
  )

  return (
    <div
      data-testid="github-install-input"
      className="rounded-10 bg-orion-bg-secondary border border-orion-border px-[18px] py-4 flex flex-col gap-4 md:flex-row md:items-center md:gap-4"
    >
      <div className="flex-1 min-w-0">
        <div className="text-[10px] font-semibold uppercase tracking-luxury text-orion-fg-subtle mb-1">
          Bring your own
        </div>
        <p className="text-[12px] text-orion-fg-subtle leading-relaxed">
          Install any plugin straight from a GitHub repo. Orion pins the exact
          commit and shows you what it accesses before anything runs.
        </p>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <div className="flex items-center gap-1.5 rounded-card bg-orion-bg-tertiary border border-orion-border px-3 py-1.5 min-w-[200px] md:min-w-[260px]">
          <GithubMark />
          <input
            type="text"
            placeholder="owner/repo"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={Boolean(pendingSource)}
            className="flex-1 bg-transparent border-none outline-hidden text-[12px] text-orion-fg placeholder:text-orion-fg-faint"
          />
        </div>
        <button
          onClick={openDialog}
          disabled={!parsed || Boolean(pendingSource)}
          className="rounded-card whitespace-nowrap text-[12px] text-orion-fg-muted bg-transparent border border-orion-border px-3.5 py-2 transition-colors hover:text-orion-fg hover:border-orion-fg-subtle disabled:opacity-50 disabled:cursor-not-allowed"
        >
          Add plugin
        </button>
      </div>

      {/* Unverified install dialog (the opt-in seam) — owns the github install. */}
      {pendingSource && (
        <InstallDialogFlow
          item={githubItem(pendingSource.repo)}
          open
          onClose={handleClose}
          githubSource={pendingSource}
        />
      )}
    </div>
  )
}
