'use client'

import { useCallback, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Eye, Code, Clipboard, Check, Loader2, FolderOpen } from 'lucide-react'
import { useMarketplaceStore } from '@/stores/marketplaceStore'
import { cn } from '@/lib/utils'

export function ContentViewer() {
  const content = useMarketplaceStore((s) => s.viewerContent)
  const filePath = useMarketplaceStore((s) => s.viewerFilePath)
  const loading = useMarketplaceStore((s) => s.viewerLoading)
  const mode = useMarketplaceStore((s) => s.viewerMode)
  const setMode = useMarketplaceStore((s) => s.setViewerMode)

  const [copied, setCopied] = useState(false)

  const handleCopy = useCallback(async () => {
    if (!content) return
    await navigator.clipboard.writeText(content)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }, [content])

  if (loading) {
    return (
      <div className="border-t border-orion-border-subtle mt-2 pt-4 pb-2">
        <div className="flex items-center gap-2 text-orion-fg-muted">
          <Loader2 className="w-3 h-3 animate-spin" />
          <span className="text-xs">Loading content...</span>
        </div>
      </div>
    )
  }

  if (content === null) {
    return (
      <div className="border-t border-orion-border-subtle mt-2 pt-4 pb-2">
        <p className="text-xs text-orion-fg-subtle">File not found</p>
      </div>
    )
  }

  return (
    <div className="border-t border-orion-border-subtle mt-2 pt-3 pb-2"
         data-testid="content-viewer">
      {/* Toolbar: file path + view toggles */}
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2 text-[10px] text-orion-fg-subtle font-mono truncate max-w-[70%]">
          <FolderOpen className="w-3 h-3 shrink-0" />
          <span className="truncate">{filePath}</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={() => setMode('rendered')}
            className={cn(
              'p-1 transition-colors',
              mode === 'rendered' ? 'text-orion-gold' : 'text-orion-fg-subtle hover:text-orion-fg-muted'
            )}
            aria-label="Rendered view"
            title="Rendered"
          >
            <Eye className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => setMode('source')}
            className={cn(
              'p-1 transition-colors',
              mode === 'source' ? 'text-orion-gold' : 'text-orion-fg-subtle hover:text-orion-fg-muted'
            )}
            aria-label="Source view"
            title="Source"
          >
            <Code className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={handleCopy}
            className="p-1 text-orion-fg-subtle hover:text-orion-fg-muted transition-colors"
            aria-label="Copy to clipboard"
            title="Copy"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-orion-success" /> : <Clipboard className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Content area */}
      <div className="border border-orion-border bg-orion-surface p-4 max-h-[400px] overflow-y-auto">
        {mode === 'rendered' ? (
          <div className="prose prose-sm prose-invert max-w-none text-orion-fg
                          prose-headings:text-orion-fg prose-headings:font-serif
                          prose-p:text-orion-fg prose-strong:text-orion-fg
                          prose-a:text-orion-gold prose-code:text-orion-code-fg
                          prose-code:bg-orion-code-bg prose-code:px-1 prose-code:py-0.5
                          prose-pre:bg-orion-code-bg prose-pre:border prose-pre:border-orion-code-border
                          prose-li:text-orion-fg">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
          </div>
        ) : (
          <pre className="text-xs font-mono text-orion-fg-muted whitespace-pre-wrap break-words leading-relaxed">
            {content}
          </pre>
        )}
      </div>
    </div>
  )
}
