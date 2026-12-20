/**
 * ResourcePreview (#587 Phase C, D2 / user stories 11 & 26).
 *
 * Preview for a local-filesystem prompt: every resource obligation the call
 * carries (exact operation capability + the canonical path), and why the
 * runtime is asking. A multi-resource call (copy, move) shows every side.
 */

'use client'

import { memo } from 'react'
import { FileText, FolderOpen } from 'lucide-react'
import type { ResourceObligation } from '../types'

export interface ResourcePreviewProps {
  obligations: ResourceObligation[]
  /** The runtime's reason (e.g. "path outside the Sandboxed access roots"). */
  reason?: string
  /**
   * #587 Phase C2: true when the runtime offers a durable scope, i.e. the
   * ▾ menu can save an operation-bound grant for this file or its folder.
   */
  durable?: boolean
}

const CAPABILITY_LABEL: Record<ResourceObligation['capability'], string> = {
  read: 'Read',
  write: 'Write',
  delete: 'Delete',
}

function looksLikeDirectory(o: ResourceObligation): boolean {
  if (o.kind) return o.kind === 'directory'
  return o.resolvedPath.endsWith('/') || o.resolvedPath.endsWith('\\')
}

function ResourcePreviewComponent({ obligations, reason, durable = false }: ResourcePreviewProps) {
  return (
    <div data-testid="resource-preview" className="flex flex-col gap-2">
      <ul className="flex flex-col gap-2">
        {obligations.map((o, index) => {
          const Icon = looksLikeDirectory(o) ? FolderOpen : FileText
          return (
            <li key={`${o.capability}:${o.resolvedPath}:${index}`} className="flex items-start gap-3">
              <div className="mt-0.5 shrink-0 text-orion-fg-muted">
                <Icon size={16} />
              </div>
              <div className="flex-1 min-w-0">
                <span
                  data-testid="resource-capability"
                  className="px-2 py-0.5 text-[11px] font-medium bg-orion-fg-muted/8 text-orion-fg-muted tracking-wide"
                >
                  {CAPABILITY_LABEL[o.capability]}
                </span>
                <div data-testid="resource-path" title={o.resolvedPath} className="mt-1 text-sm text-orion-fg break-all">
                  {o.resolvedPath}
                </div>
                {o.presentedPath !== o.resolvedPath && (
                  <div data-testid="resource-presented-path" className="text-xs text-orion-fg-subtle break-all">
                    requested as {o.presentedPath}
                  </div>
                )}
              </div>
            </li>
          )
        })}
      </ul>
      <p data-testid="resource-reason" className="text-xs text-orion-fg-muted">
        {reason ? `${reason}. ` : ''}
        Outside your workspace and the folders Orion can use without asking.{' '}
        {durable
          ? 'Allow once covers this one action; Always allow saves access to this file or its folder for exactly this operation, and you can revoke it in Settings.'
          : 'Allowing applies to this one action only.'}
      </p>
    </div>
  )
}

export const ResourcePreview = memo(ResourcePreviewComponent)
