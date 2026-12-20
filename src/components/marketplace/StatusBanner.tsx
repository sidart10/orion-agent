'use client'

import { cn } from '@/lib/utils'

interface StatusBannerProps {
  active: boolean
}

export function StatusBanner({ active }: StatusBannerProps) {
  return (
    <div className={cn(
      'flex items-center gap-2 px-4 py-2.5 border mb-6',
      active
        ? 'border-orion-success/30 bg-orion-success/10'
        : 'border-orion-warning/30 bg-orion-warning/10'
    )}>
      {/* CRITICAL: rounded-full is zeroed by global border-radius: 0 !important.
          The @layer base carve-out only applies to .animate-spin, not .animate-pulse.
          Must use inline style for dots. */}
      <span
        className={cn('w-2 h-2 animate-pulse', active ? 'bg-orion-success' : 'bg-orion-warning')}
        style={{ borderRadius: '9999px' }}
      />
      <span className={cn(
        'text-[10px] uppercase tracking-wider font-bold',
        active ? 'text-orion-success' : 'text-orion-warning'
      )}>
        {active ? 'SERVICE ACTIVE' : 'SERVICE PAUSED'}
      </span>
      <span className={cn(
        'text-[10px] uppercase tracking-wider',
        active ? 'text-orion-success/70' : 'text-orion-warning/70'
      )}>
        {active ? 'RUNNING' : 'DISABLED'}
      </span>
    </div>
  )
}
