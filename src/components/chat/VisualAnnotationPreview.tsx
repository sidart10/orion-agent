'use client'

import {
  ImageIcon,
  MessageSquare,
  MousePointer2,
  PencilLine,
  SquareDashedMousePointer,
} from 'lucide-react'
import type { ComponentType, CSSProperties } from 'react'
import { cn } from '@/lib/utils'
import {
  isImageBlockParam,
  type ContentBlockParam,
} from '@/lib/sdk/content-blocks'
import { LazyMessageAttachments } from './LazyMessageAttachments'

const VISUAL_ANNOTATION_TAG = /<visual_annotation>([\s\S]*?)<\/visual_annotation>/i
const PREVIEW_WIDTH = 260
const PREVIEW_HEIGHT = 160

interface PreviewRect {
  x: number
  y: number
  width: number
  height: number
  unit: 'px' | 'ratio'
}

interface ScreenshotSize {
  width: number
  height: number
}

export interface ParsedVisualAnnotation {
  title: string
  markKind: string
  actionLabel: string
  meta: string[]
  viewportRect?: PreviewRect
  screenshotSize?: ScreenshotSize
  note?: string
  fallbackMessage?: string
  copyText: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function recordValue(
  value: Record<string, unknown>,
  key: string,
): Record<string, unknown> | undefined {
  const nested = value[key]
  return isRecord(nested) ? nested : undefined
}

function titleFromHeading(value: string): string | undefined {
  const clean = value.replace(/^\[/, '').replace(/\]$/, '').trim()
  if (!clean) return undefined
  return clean.charAt(0).toUpperCase() + clean.slice(1)
}

function markKindLabel(markKind: string | undefined): string {
  switch (markKind) {
    case 'selector':
      return 'Selected area'
    case 'pen':
      return 'Pen mark'
    case 'note':
      return 'Comment'
    case 'box':
      return 'Marked area'
    default:
      return 'Visual mark'
  }
}

function surfaceLabel(kind: string | undefined): string | undefined {
  switch (kind) {
    case 'htmlpreview':
      return 'HTML preview'
    case 'image':
      return 'Image canvas'
    case 'video':
      return 'Video canvas'
    default:
      return undefined
  }
}

function viewportLabel(mode: string | undefined): string | undefined {
  if (!mode || mode === 'unknown') return undefined
  return mode.charAt(0).toUpperCase() + mode.slice(1)
}

function dimensionsLabel(screenshot: Record<string, unknown> | undefined): string | undefined {
  if (!screenshot) return undefined
  const width = numberValue(screenshot.width)
  const height = numberValue(screenshot.height)
  if (!width || !height) return undefined
  return `${Math.round(width)} x ${Math.round(height)}`
}

function screenshotSize(
  screenshot: Record<string, unknown> | undefined,
): ScreenshotSize | undefined {
  if (!screenshot) return undefined
  const width = numberValue(screenshot.width)
  const height = numberValue(screenshot.height)
  if (!width || !height) return undefined
  return { width, height }
}

function rectValue(value: Record<string, unknown> | undefined): PreviewRect | undefined {
  if (!value) return undefined
  const x = numberValue(value.x)
  const y = numberValue(value.y)
  const width = numberValue(value.width)
  const height = numberValue(value.height)
  const unit = value.unit === 'ratio' ? 'ratio' : value.unit === 'px' ? 'px' : undefined
  if (x === undefined || y === undefined || !width || !height || !unit) {
    return undefined
  }
  return { x, y, width, height, unit }
}

function cleanFallbackMessage(value: string): string | undefined {
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return trimmed.replace(/\s+/g, ' ')
}

function imageFilenames(count: number): string[] {
  return Array.from({ length: count }, (_, index) =>
    index === 0 ? 'selection.png' : `selection-${index + 1}.png`,
  )
}

function iconForMarkKind(markKind: string): ComponentType<{ className?: string }> {
  switch (markKind) {
    case 'selector':
      return MousePointer2
    case 'pen':
      return PencilLine
    case 'note':
      return MessageSquare
    case 'box':
      return SquareDashedMousePointer
    default:
      return ImageIcon
  }
}

function imageSrcFromContentBlocks(contentBlocks: ContentBlockParam[] | undefined): string | null {
  const imageBlock = contentBlocks?.find(isImageBlockParam)
  if (!imageBlock) return null
  if (imageBlock.source.type === 'base64') {
    if (!imageBlock.source.data || !imageBlock.source.media_type) return null
    return `data:${imageBlock.source.media_type};base64,${imageBlock.source.data}`
  }
  return imageBlock.source.url || null
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function rectToPixels(rect: PreviewRect, size: ScreenshotSize): PreviewRect {
  if (rect.unit === 'px') return rect
  return {
    x: rect.x * size.width,
    y: rect.y * size.height,
    width: rect.width * size.width,
    height: rect.height * size.height,
    unit: 'px',
  }
}

function cropStyles(
  rect: PreviewRect | undefined,
  size: ScreenshotSize | undefined,
): { imageStyle: CSSProperties; selectionStyle: CSSProperties } | null {
  if (!rect || !size || !size.width || !size.height) return null

  const selected = rectToPixels(rect, size)
  const centerX = clamp(selected.x + selected.width / 2, 0, size.width)
  const centerY = clamp(selected.y + selected.height / 2, 0, size.height)
  const previewRatio = PREVIEW_WIDTH / PREVIEW_HEIGHT
  const minCropWidth = Math.min(size.width, Math.max(selected.width, 220))
  const minCropHeight = Math.min(size.height, Math.max(selected.height, 140))
  let cropWidth = clamp(minCropWidth, 1, size.width)
  let cropHeight = clamp(minCropHeight, 1, size.height)

  if (cropWidth / cropHeight > previewRatio) {
    cropHeight = clamp(cropWidth / previewRatio, 1, size.height)
  } else {
    cropWidth = clamp(cropHeight * previewRatio, 1, size.width)
  }

  const cropX = clamp(centerX - cropWidth / 2, 0, Math.max(0, size.width - cropWidth))
  const cropY = clamp(centerY - cropHeight / 2, 0, Math.max(0, size.height - cropHeight))
  const scale = Math.max(PREVIEW_WIDTH / cropWidth, PREVIEW_HEIGHT / cropHeight)
  const offsetX = (PREVIEW_WIDTH - cropWidth * scale) / 2
  const offsetY = (PREVIEW_HEIGHT - cropHeight * scale) / 2
  const imageLeft = -cropX * scale + offsetX
  const imageTop = -cropY * scale + offsetY
  const selectedLeft = (selected.x - cropX) * scale + offsetX
  const selectedTop = (selected.y - cropY) * scale + offsetY

  return {
    imageStyle: {
      width: size.width * scale,
      height: size.height * scale,
      transform: `translate(${imageLeft}px, ${imageTop}px)`,
    },
    selectionStyle: {
      left: selectedLeft,
      top: selectedTop,
      width: Math.max(selected.width * scale, 8),
      height: Math.max(selected.height * scale, 8),
    },
  }
}

export function parseVisualAnnotationContent(
  content: string,
): ParsedVisualAnnotation | null {
  const match = content.match(VISUAL_ANNOTATION_TAG)
  if (!match || match.index === undefined) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(match[1])
  } catch {
    return null
  }

  if (!isRecord(parsed)) return null
  if (parsed.kind !== 'orion.visualAnnotation' || parsed.version !== 1) {
    return null
  }

  const before = content.slice(0, match.index).trim()
  const after = content.slice(match.index + match[0].length).trim()
  const surface = recordValue(parsed, 'surface')
  const screenshot = recordValue(parsed, 'screenshot')
  const geometry = recordValue(parsed, 'geometry')
  const markKind = stringValue(parsed.markKind) ?? 'mark'
  const title = titleFromHeading(before) ?? 'Visual annotation'
  const actionLabel = markKindLabel(markKind)
  const viewportRect = rectValue(
    geometry ? recordValue(geometry, 'viewportRect') : undefined,
  )
  const parsedScreenshotSize = screenshotSize(screenshot)
  const meta = [
    actionLabel,
    surfaceLabel(stringValue(surface?.kind)),
    viewportLabel(stringValue(parsed.viewportMode)),
    dimensionsLabel(screenshot),
  ].filter((item): item is string => Boolean(item))
  const note = stringValue(parsed.note)
  const fallbackMessage = cleanFallbackMessage(after)
  const copyText = [
    title,
    note,
    meta.join(' - '),
    fallbackMessage,
  ].filter((item): item is string => Boolean(item)).join('\n')

  return {
    title,
    markKind,
    actionLabel,
    meta,
    ...(viewportRect ? { viewportRect } : {}),
    ...(parsedScreenshotSize ? { screenshotSize: parsedScreenshotSize } : {}),
    ...(note ? { note } : {}),
    ...(fallbackMessage ? { fallbackMessage } : {}),
    copyText,
  }
}

export function VisualAnnotationPreview({
  annotation,
  contentBlocks,
  className,
}: {
  annotation: ParsedVisualAnnotation
  contentBlocks?: ContentBlockParam[]
  className?: string
}) {
  const attachmentBlocks = contentBlocks?.length ? contentBlocks : null
  const selectedImageSrc = imageSrcFromContentBlocks(contentBlocks)
  const selectedImageStyles = cropStyles(
    annotation.viewportRect,
    annotation.screenshotSize,
  )
  const Icon = iconForMarkKind(annotation.markKind)

  return (
    <div
      data-testid="visual-annotation-preview"
      className={cn(
        'w-[320px] max-w-full overflow-hidden rounded-card border border-orion-border bg-orion-surface text-orion-fg',
        className,
      )}
    >
      {selectedImageSrc && selectedImageStyles ? (
        <div className="px-3 pt-3" data-testid="visual-annotation-image">
          <div
            data-testid="visual-annotation-selected-image"
            className="relative h-[160px] w-[260px] max-w-full overflow-hidden rounded-10 border border-orion-border bg-orion-bg-tertiary"
          >
            <img
              src={selectedImageSrc}
              alt="Selected area"
              className="absolute left-0 top-0 max-w-none select-none"
              style={selectedImageStyles.imageStyle}
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute rounded-[2px] border border-orion-gold bg-orion-gold/[0.10] shadow-[0_0_0_1px_rgba(0,0,0,0.35)]"
              style={selectedImageStyles.selectionStyle}
            />
            <span className="absolute bottom-2 left-2.5 rounded-2 bg-black/55 px-[7px] py-0.5 text-[10px] text-white/85">
              selection.png
            </span>
          </div>
        </div>
      ) : attachmentBlocks ? (
        <div className="px-3 pt-1" data-testid="visual-annotation-image">
          <LazyMessageAttachments
            contentBlocks={attachmentBlocks}
            filenames={imageFilenames(attachmentBlocks.length)}
          />
        </div>
      ) : (
        <div
          data-testid="visual-annotation-image-missing"
          className="mx-3 mt-3 flex h-24 items-center justify-center gap-2 rounded-10 border border-dashed border-orion-border bg-orion-bg-tertiary text-orion-fg-muted"
        >
          <ImageIcon className="h-4 w-4" />
          <span className="text-xs">Selected image unavailable</span>
        </div>
      )}

      <div className="px-3 pb-3 pt-2">
        <div className="flex items-center gap-2">
          <span className="flex h-6 w-6 items-center justify-center rounded-6 bg-orion-gold/[0.12] text-orion-gold">
            <Icon className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <p className="m-0 truncate text-orion-sm font-medium text-orion-fg">
              {annotation.title}
            </p>
            {annotation.meta.length > 0 && (
              <p className="m-0 truncate text-xs text-orion-fg-muted">
                {annotation.meta.join(' - ')}
              </p>
            )}
          </div>
        </div>

        {annotation.note && (
          <p className="m-0 mt-2 text-orion-sm leading-normal text-orion-fg">
            {annotation.note}
          </p>
        )}

        {annotation.fallbackMessage && (
          <p className="m-0 mt-2 text-xs leading-normal text-orion-fg-muted">
            {annotation.fallbackMessage}
          </p>
        )}
      </div>
    </div>
  )
}
