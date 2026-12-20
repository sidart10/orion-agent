/**
 * MarkdownView — the single reusable, Orion-themed markdown renderer.
 *
 * The canonical way to render any markdown in Orion (file views, docs, previews).
 * Uses react-markdown + remark-gfm (GFM tables, task lists, strikethrough) styled
 * by the project's themed `.prose` block (Orion tokens for headings, links,
 * tables, code, blockquotes — see the `.prose` rule under "PROSE DARK-MODE OVERRIDES"
 * in src/app/globals.css).
 * Fenced code blocks are syntax-highlighted via the shared singleton
 * `ShikiCodeBlock`; inline code uses Orion code tokens.
 *
 * This mirrors the chat assistant renderer (AgentMessage) but without the
 * chat-only behaviors (executable blocks and clickable file paths),
 * so it is safe to reuse anywhere. To render markdown beautifully, import THIS —
 * never hand-roll a <pre>/<textarea> dump.
 */

'use client';

import { lazy, Suspense, type ComponentPropsWithoutRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cn } from '@/lib/utils';

// ShikiCodeBlock imports the full `shiki` package — lazy-load it so markdown
// rendering doesn't drag shiki into the chat startup chunk. While it loads,
// a plain <pre><code> with the same box styling renders (no layout jump).
const ShikiCodeBlock = lazy(() => import('@/components/canvas/editors/ShikiCodeBlock'));

const MD_COMPONENTS = {
  // react-markdown wraps fenced code in <pre><code>; unwrap so ShikiCodeBlock
  // (which renders its own <pre>) is not double-wrapped. Inline code is never
  // inside a <pre>, so this only affects block code.
  pre: ({ children }: ComponentPropsWithoutRef<'pre'>) => <>{children}</>,
  code: ({ className, children }: ComponentPropsWithoutRef<'code'>) => {
    const raw = String(children ?? '').replace(/\n$/, '');
    const langMatch = /language-(\w+)/.exec(className ?? '');
    const isBlock = !!langMatch || raw.includes('\n');
    if (isBlock) {
      return (
        <Suspense
          fallback={
            <pre className="my-3.5 overflow-x-auto border border-orion-border-subtle px-4 py-3 text-[12.5px]">
              <code>{raw}</code>
            </pre>
          }
        >
          <ShikiCodeBlock
            code={raw}
            language={langMatch?.[1]}
            className="my-3.5 overflow-x-auto border border-orion-border-subtle text-[12.5px] [&_pre]:m-0 [&_pre]:px-4 [&_pre]:py-3"
          />
        </Suspense>
      );
    }
    return (
      <code className="bg-orion-bg-tertiary px-1.5 py-0.5 text-[0.85em] text-orion-fg">
        {children}
      </code>
    );
  },
};

interface MarkdownViewProps {
  source: string;
  className?: string;
}

export function MarkdownView({ source, className }: MarkdownViewProps) {
  return (
    <div
      className={cn(
        'prose prose-sm max-w-none text-orion-md leading-relaxed text-orion-fg',
        '[&>*:first-child]:mt-0 [&>*:last-child]:mb-0',
        className,
      )}
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={MD_COMPONENTS}>
        {source}
      </ReactMarkdown>
    </div>
  );
}
