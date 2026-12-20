/**
 * SectionHeader
 *
 * Shared presentational component for project context sidebar sections.
 * Renders an icon, uppercase label, and a gradient divider line.
 */

import type { LucideIcon } from 'lucide-react'

interface SectionHeaderProps {
  icon: LucideIcon
  label: string
}

export function SectionHeader({ icon: Icon, label }: SectionHeaderProps) {
  return (
    <div className="flex items-center gap-2 mb-4">
      <Icon className="w-3.5 h-3.5 text-orion-fg-muted" />
      <h3 className="text-[10px] font-semibold tracking-widest uppercase text-orion-fg-muted">
        {label}
      </h3>
      <div className="h-px bg-gradient-to-r from-orion-border to-transparent flex-1" />
    </div>
  )
}
