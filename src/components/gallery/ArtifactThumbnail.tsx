'use client'

import { useMemo } from 'react'
import { FileCode2 } from 'lucide-react'
import { useThemeStore } from '@/stores/themeStore'
import { wrapWithLibraryTemplate } from '@/lib/canvas/html-artifact-template'

export function ArtifactThumbnail({ html, title }: { html: string; title: string }) {
  const isDark = useThemeStore((state) => state.resolvedTheme === 'dark')
  const legacy = html.trimStart().startsWith('{') || html.trimStart().startsWith('[')
  const srcDoc = useMemo(
    () => (legacy ? null : wrapWithLibraryTemplate(html, isDark, { bridge: false })),
    [html, isDark, legacy],
  )

  if (!srcDoc) {
    return (
      <div className="h-full w-full flex flex-col items-center justify-center gap-2 text-orion-fg-subtle">
        <FileCode2 className="w-6 h-6" />
        <span className="text-[11px] uppercase tracking-wider font-medium">Legacy artifact</span>
      </div>
    )
  }

  return (
    <iframe
      title={`${title} preview`}
      srcDoc={srcDoc}
      sandbox="allow-scripts"
      tabIndex={-1}
      className="h-[286%] w-[286%] origin-top-left scale-[0.35] border-0 pointer-events-none bg-white"
    />
  )
}
