'use client'

/**
 * ToolPanelView — Track C2 (2026-06-01), `diff` panel delivered in C3,
 * `background-tasks` panel delivered in C4.
 *
 * Body for a `tool-panel` canvas tab. C2 shipped the tab MODEL + launcher with
 * typed PLACEHOLDER stubs; the RICH panels arrive per milestone:
 *   - diff             → C3 (DELIVERED — renders the multi-file Diff/Approval
 *                        queue, the AI-WITH-YOU seam for staged vault writes)
 *   - background-tasks → C4 (DELIVERED — renders the run-rail + per-run live
 *                        ActivityStreamV3, the engine-agnostic Pi/Claude parity
 *                        surface)
 *   - preview          → C5 (DELIVERED — renders the LIVE localhost Browser:
 *                        address bar + nav controls loading a dev-server URL in
 *                        an iframe. NOTE: `preview` is the ToolPanelType for the
 *                        live URL browser — distinct from the `htmlpreview`
 *                        CanvasMode srcdoc renderer in editors/HtmlPreview.tsx.)
 *
 * The `diff` case renders {@link DiffApprovalPanel}; the `background-tasks` case
 * renders {@link BackgroundTasksPanel}; the `preview` case renders
 * {@link LocalhostBrowserPanel}; the remaining types render a clearly-labeled
 * stub (panel title + "coming in C{n}") so the heterogeneous tab row stays
 * functional end-to-end. Orion tokens only; sharp corners
 * (orion-component-standards).
 */

import {
  Eye,
  GitCompare,
  TerminalSquare,
  Files,
  ListChecks,
  ClipboardList,
} from 'lucide-react'
import { TOOL_PANEL_LABELS } from '@/stores/canvasStore'
import type { ToolPanelType } from '@/stores/canvasStore'
import { DiffApprovalPanel } from './DiffApprovalPanel'
import { BackgroundTasksPanel } from './background-tasks/BackgroundTasksPanel'
import { LocalhostBrowserPanel } from './browser/LocalhostBrowserPanel'

/**
 * Which milestone delivers the rich version of each panel. `diff` (C3),
 * `background-tasks` (C4), and `preview` (C5) are DELIVERED — they short-circuit
 * before this map and never render the stub; they remain here for the
 * icon/label fallback only.
 */
const TOOL_PANEL_MILESTONE: Record<ToolPanelType, string> = {
  preview: 'C5',
  diff: 'C3',
  terminal: 'C5',
  files: 'C5',
  'background-tasks': 'C4',
  plan: 'C5',
}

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

export interface ToolPanelViewProps {
  type: ToolPanelType
}

export function ToolPanelView({ type }: ToolPanelViewProps) {
  // C3: the diff panel is the live Diff/Approval queue (the AI-WITH-YOU seam).
  if (type === 'diff') {
    return (
      <div
        className="h-full"
        data-testid="tool-panel-view"
        data-tool-panel-type={type}
      >
        <DiffApprovalPanel />
      </div>
    )
  }

  // C4: the background-tasks panel is the run-rail + per-run live activity
  // (the engine-agnostic Pi/Claude parity surface). READ-ONLY — writes route
  // through the C3 diff panel's approval seam.
  if (type === 'background-tasks') {
    return (
      <div
        className="h-full"
        data-testid="tool-panel-view"
        data-tool-panel-type={type}
      >
        <BackgroundTasksPanel />
      </div>
    )
  }

  // C5: the preview panel is the LIVE localhost Browser — an address bar + nav
  // controls loading a dev-server URL in an iframe (NOT the htmlpreview srcdoc
  // renderer; see editors/HtmlPreview.tsx). v1 uses an iframe; an embedded
  // Tauri webview is the documented upgrade path (see LocalhostBrowserPanel).
  if (type === 'preview') {
    return (
      <div
        className="h-full"
        data-testid="tool-panel-view"
        data-tool-panel-type={type}
      >
        <LocalhostBrowserPanel />
      </div>
    )
  }

  const Icon = TOOL_PANEL_ICONS[type]
  const label = TOOL_PANEL_LABELS[type]
  const milestone = TOOL_PANEL_MILESTONE[type]

  return (
    <div
      className="h-full flex flex-col items-center justify-center text-center px-6"
      data-testid="tool-panel-view"
      data-tool-panel-type={type}
    >
      <Icon className="w-8 h-8 mb-3 text-orion-gold opacity-80" />
      <p className="text-sm text-orion-fg">{label}</p>
      <p className="text-xs mt-1 text-orion-fg-muted">coming in {milestone}</p>
    </div>
  )
}

export default ToolPanelView
