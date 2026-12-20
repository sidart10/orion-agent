'use client'

import { Sparkles, AlertCircle } from 'lucide-react'
import { useMarketplaceStore } from '@/stores/marketplaceStore'
import { pluginDisplayName } from '@/lib/plugins/display-name'
import { ContentViewer } from '../ContentViewer'
import { cn } from '@/lib/utils'

export function SkillsSection() {
  const detail = useMarketplaceStore((s) => s.selectedDetail)
  const expandedItem = useMarketplaceStore((s) => s.expandedItem)
  const loadFileContent = useMarketplaceStore((s) => s.loadFileContent)

  if (!detail) return null

  if (detail.skills.length === 0) {
    return (
      <div className="text-center py-12">
        <Sparkles className="w-8 h-8 text-orion-fg-subtle mx-auto mb-3" />
        <p className="text-sm text-orion-fg-muted">No skills in this pack</p>
      </div>
    )
  }

  return (
    <div>
      <h2 className="text-[10px] uppercase tracking-ultra font-bold text-orion-gold mb-4">
        Skills
      </h2>
      <div className="space-y-2">
        {detail.skills.map((skill) => {
          const displayName = pluginDisplayName(skill.name)
          const isExpanded = expandedItem?.kind === 'skill' && expandedItem.name === skill.name
          return (
            <div key={skill.name} data-testid={`skill-${skill.name}`}>
              <button
                onClick={() => loadFileContent('skill', skill.name)}
                className={cn(
                  'w-full flex items-center justify-between border px-4 py-3 text-left transition-colors',
                  isExpanded
                    ? 'border-orion-gold/40 bg-orion-primary-light'
                    : 'border-orion-border hover:border-orion-gold/20'
                )}
              >
                <div className="flex items-center gap-3">
                  <Sparkles className="w-4 h-4 text-orion-fg-subtle shrink-0" />
                  <span className="text-sm text-orion-fg">{displayName}</span>
                </div>
                {!skill.hasSkillMd && (
                  <div className="flex items-center gap-1 text-[10px] text-orion-warning">
                    <AlertCircle className="w-3 h-3" />
                    Missing SKILL.md
                  </div>
                )}
              </button>
              {isExpanded && <ContentViewer />}
            </div>
          )
        })}
      </div>
    </div>
  )
}
