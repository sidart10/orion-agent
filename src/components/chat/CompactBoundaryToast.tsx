'use client'

import { useEffect, useState } from 'react'

interface CompactBoundaryToastProps {
  lastCompactBoundary: {
    preTokens: number
    trigger: string
    timestamp: number
  } | null
}

export function CompactBoundaryToast({ lastCompactBoundary }: CompactBoundaryToastProps) {
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (!lastCompactBoundary) return
    setVisible(true)
    const timer = setTimeout(() => setVisible(false), 5000)
    return () => clearTimeout(timer)
  }, [lastCompactBoundary?.timestamp])

  if (!visible || !lastCompactBoundary) return null

  return (
    <div className="mx-3 mb-1 px-3 py-1.5 text-xs text-orion-warning bg-orion-warning/10 border border-orion-warning/20 rounded-none flex items-center gap-2 animate-in fade-in duration-300">
      <span>Context compacted</span>
      <span className="text-orion-warning/60">
        ({Math.round(lastCompactBoundary.preTokens / 1000)}k tokens → compressed)
      </span>
    </div>
  )
}
