/**
 * PptxViewer - Vertical scroll PPTX viewer
 *
 * Parses .pptx files client-side using @jvmr/pptx-to-html and renders
 * all slides in a vertical scroll layout, each scaled to fit container width.
 */

'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { readFile } from '@tauri-apps/plugin-fs';
import { openPath } from '@tauri-apps/plugin-opener';
import DOMPurify from 'dompurify';
import { ExternalLink, Loader2, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui';
import { logger } from '@/lib/logger';
import { getOrionRoot } from '@/lib/path-service';

// Fallback dimensions when library output lacks .slide metadata
const DEFAULT_SLIDE_WIDTH = 960;
const DEFAULT_SLIDE_HEIGHT = 540;

/**
 * Extract base slide dimensions from the library's HTML output.
 * The library wraps each slide in: <div class="slide" style="...width: Xpx; height: Ypx;...">
 * All slides in a deck share the same base dimensions.
 */
export function parseSlideDimensions(html: string): { width: number; height: number } | null {
  const widthMatch = html.match(/class="slide"[^>]*?(?:^|[;\s"'])width:\s*(\d+(?:\.\d+)?)px/);
  const heightMatch = html.match(/class="slide"[^>]*?(?:^|[;\s"'])height:\s*(\d+(?:\.\d+)?)px/);
  if (!widthMatch || !heightMatch) return null;
  const w = parseFloat(widthMatch[1]);
  const h = parseFloat(heightMatch[1]);
  if (w > 0 && h > 0) return { width: w, height: h };
  return null;
}

interface PptxViewerProps {
  filePath: string;
}

export default function PptxViewer({ filePath }: PptxViewerProps) {
  const [slides, setSlides] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [slideDims, setSlideDims] = useState({
    width: DEFAULT_SLIDE_WIDTH,
    height: DEFAULT_SLIDE_HEIGHT,
  });

  // Resolve relative vault paths to absolute
  const absolutePath = useMemo(() => {
    if (filePath.startsWith('/')) return filePath;
    return `${getOrionRoot()}/${filePath}`;
  }, [filePath]);

  // Track container width for responsive scaling
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContainerWidth(entry.contentRect.width);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Scale factor: fit slide to container width (never upscale beyond native)
  const scale = containerWidth > 0 ? Math.min(containerWidth / slideDims.width, 1) : 1;
  // Note: scaledHeight removed — zoom handles layout sizing (no clipping wrapper needed)

  useEffect(() => {
    let cancelled = false;

    async function loadPptx() {
      setIsLoading(true);
      setError(null);
      setSlides([]);

      try {
        const bytes = await readFile(absolutePath);

        // Dynamic import to avoid bundling pptx-to-html for non-pptx users
        const { pptxToHtml } = await import('@jvmr/pptx-to-html');
        const slideHtmls = await pptxToHtml(bytes.buffer);

        if (cancelled) return;

        // Extract actual slide dimensions from the first slide's HTML
        const dims = slideHtmls.length > 0 ? parseSlideDimensions(slideHtmls[0]) : null;
        if (dims) setSlideDims(dims);

        // Sanitize each slide's HTML while preserving SVG and positioning
        const sanitized = slideHtmls.map((html: string) =>
          DOMPurify.sanitize(html, {
            ADD_TAGS: ['style'],
            ADD_ATTR: [
              'style',
              'class',
              'viewBox',
              'xmlns',
              'd',
              'fill',
              'stroke',
              'transform',
              'width',
              'height',
              'x',
              'y',
              'cx',
              'cy',
              'r',
              'rx',
              'ry',
            ],
            USE_PROFILES: { svg: true, svgFilters: true, html: true },
            FORCE_BODY: true,
          }),
        );

        setSlides(sanitized);
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        logger.error('PptxViewer: Failed to parse PPTX', absolutePath, err);
        setError(`Failed to open presentation: ${msg}`);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }

    loadPptx();
    return () => {
      cancelled = true;
    };
  }, [absolutePath]);

  const handleOpenInApp = async () => {
    try {
      await openPath(absolutePath);
    } catch (err) {
      logger.error('PptxViewer: open in app failed', err);
    }
  };

  // Loading
  if (isLoading) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 h-full">
        <Loader2 className="w-6 h-6 animate-spin text-orion-fg-muted" />
        <p className="text-sm text-orion-fg-muted">Parsing presentation...</p>
      </div>
    );
  }

  // Error
  if (error) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 p-8 h-full">
        <AlertTriangle className="w-10 h-10 text-orion-error" />
        <p className="text-sm text-orion-fg-muted">{error}</p>
        <Button variant="default" onClick={handleOpenInApp}>
          Open in system app
        </Button>
      </div>
    );
  }

  // No slides
  if (slides.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center h-full">
        <p className="text-sm text-orion-fg-muted">No slides found</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* Toolbar */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-orion-border">
        <span className="text-sm text-orion-fg-muted" data-testid="slide-counter">
          {slides.length} slides
        </span>
        <Button
          size="icon"
          variant="tertiary"
          onClick={handleOpenInApp}
          aria-label="Open in system app"
        >
          <ExternalLink className="w-4 h-4" />
        </Button>
        <span className="ml-auto text-xs text-orion-fg-muted">Presentation</span>
      </div>

      {/* Vertical scroll of all slides */}
      <div
        ref={containerRef}
        className="flex-1 overflow-y-auto overflow-x-hidden scroll-smooth"
        style={{ scrollBehavior: 'smooth' }}
      >
        <div className="flex flex-col items-center gap-4 py-4">
          {slides.map((html, i) => (
            <div key={i} className="flex flex-col items-center w-full">
              {/* Slide number label */}
              <span className="text-xs text-orion-fg-subtle mb-1 tabular-nums">{i + 1}</span>
              {/* Scaled slide: zoom shrinks the library's .slide div to fit container */}
              <div className="w-full overflow-hidden">
                <div
                  style={{ zoom: scale }}
                  data-testid="pptx-slide"
                  data-pptx-slide
                  dangerouslySetInnerHTML={{ __html: html }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
