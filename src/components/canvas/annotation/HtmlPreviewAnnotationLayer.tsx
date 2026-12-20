"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
} from "react";
import { StickyNote } from "lucide-react";
import { captureVisualAnnotationElementPng } from "@/lib/canvas/visual-annotation-capture";
import { captureHtmlPreviewAnnotationSnapshot } from "@/lib/canvas/visual-annotation";
import { cn } from "@/lib/utils";
import { useCanvasStore } from "@/stores/canvasStore";
import type {
  VisualAnnotationGeometry,
  VisualAnnotationPoint,
  VisualAnnotationRect,
  VisualAnnotationSurfaceKind,
} from "@/types/canvas-annotation";

interface HtmlPreviewAnnotationLayerProps {
  surfaceRef: RefObject<HTMLElement | null>;
  surfaceKind?: Extract<VisualAnnotationSurfaceKind, "htmlpreview" | "video">;
  surfaceLabel?: string;
  testIdPrefix?: string;
}

type DrawingState =
  | {
      kind: "box";
      origin: VisualAnnotationPoint;
      current: VisualAnnotationPoint;
    }
  | {
      kind: "pen";
      points: VisualAnnotationPoint[];
    };

interface SurfaceSize {
  width: number;
  height: number;
}

const MIN_BOX_SIZE = 3;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function pointFromEvent(
  event: PointerEvent<HTMLElement>,
): { point: VisualAnnotationPoint; size: SurfaceSize } {
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    point: {
      x: clamp(event.clientX - rect.left, 0, rect.width),
      y: clamp(event.clientY - rect.top, 0, rect.height),
      unit: "px",
    },
    size: {
      width: Math.max(1, rect.width),
      height: Math.max(1, rect.height),
    },
  };
}

function rectFromPoints(
  a: VisualAnnotationPoint,
  b: VisualAnnotationPoint,
): VisualAnnotationRect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
    unit: "px",
  };
}

function geometryFromDrawing(
  drawing: DrawingState,
): VisualAnnotationGeometry | null {
  if (drawing.kind === "box") {
    const rect = rectFromPoints(drawing.origin, drawing.current);
    if (rect.width < MIN_BOX_SIZE || rect.height < MIN_BOX_SIZE) return null;
    return { viewportRect: rect };
  }

  if (drawing.points.length < 2) return null;
  return { viewportPath: drawing.points };
}

function pathD(points: VisualAnnotationPoint[]): string {
  return points
    .map((point, index) => `${index === 0 ? "M" : "L"} ${point.x} ${point.y}`)
    .join(" ");
}

export function HtmlPreviewAnnotationLayer({
  surfaceRef,
  surfaceKind = "htmlpreview",
  surfaceLabel = "HTML preview",
  testIdPrefix = "html-preview",
}: HtmlPreviewAnnotationLayerProps) {
  const visualAnnotation = useCanvasStore((s) => s.visualAnnotation);
  const setGeometry = useCanvasStore((s) => s.setVisualAnnotationGeometry);
  const setScreenshot = useCanvasStore((s) => s.setVisualAnnotationScreenshot);
  const [drawing, setDrawing] = useState<DrawingState | null>(null);
  const drawingRef = useRef<DrawingState | null>(null);
  const [surfaceSize, setSurfaceSize] = useState<SurfaceSize>({
    width: 1,
    height: 1,
  });

  const draftGeometry =
    visualAnnotation.status === "active"
      ? visualAnnotation.draft?.geometry
      : undefined;

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const measure = () => {
      const rect = surface.getBoundingClientRect();
      setSurfaceSize({
        width: Math.max(1, rect.width),
        height: Math.max(1, rect.height),
      });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [surfaceRef, visualAnnotation.status]);

  const commitGeometry = useCallback(
    (geometry: VisualAnnotationGeometry) => {
      setGeometry(geometry);
      const surface = surfaceRef.current;
      if (!surface) return;

      void captureHtmlPreviewAnnotationSnapshot(surface, {
        hideChrome: true,
        capture: captureVisualAnnotationElementPng,
      }).then(setScreenshot);
    },
    [setGeometry, setScreenshot, surfaceRef],
  );

  const handlePointerDown = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      if (visualAnnotation.status !== "active") return;
      if (visualAnnotation.markKind === "selector") return;
      if ((event.button ?? 0) !== 0) return;

      event.preventDefault();
      const { point, size } = pointFromEvent(event);
      setSurfaceSize(size);

      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        /* setPointerCapture is not available in every test DOM. */
      }

      if (visualAnnotation.markKind === "note") {
        commitGeometry({
          viewportRect: {
            x: point.x,
            y: point.y,
            width: 1,
            height: 1,
            unit: "px",
          },
        });
        return;
      }

      const nextDrawing: DrawingState =
        visualAnnotation.markKind === "pen"
          ? { kind: "pen", points: [point] }
          : { kind: "box", origin: point, current: point };
      drawingRef.current = nextDrawing;
      setDrawing(nextDrawing);
    },
    [commitGeometry, visualAnnotation],
  );

  const handlePointerMove = useCallback((event: PointerEvent<HTMLElement>) => {
    const { point, size } = pointFromEvent(event);
    const current = drawingRef.current;
    if (!current) return;
    setSurfaceSize(size);
    const nextDrawing: DrawingState =
      current.kind === "box"
        ? { ...current, current: point }
        : { kind: "pen", points: [...current.points, point] };
    drawingRef.current = nextDrawing;
    setDrawing(nextDrawing);
  }, []);

  const handlePointerUp = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      const { point, size } = pointFromEvent(event);
      const current = drawingRef.current;
      if (!current) return;
      setSurfaceSize(size);
      const finalDrawing: DrawingState =
        current.kind === "box"
          ? { ...current, current: point }
          : { kind: "pen", points: [...current.points, point] };
      const geometry = geometryFromDrawing(finalDrawing);
      drawingRef.current = null;
      setDrawing(null);

      if (geometry) commitGeometry(geometry);
    },
    [commitGeometry],
  );

  const previewGeometry = useMemo(() => {
    if (!drawing) return null;
    return geometryFromDrawing(drawing);
  }, [drawing]);

  if (
    visualAnnotation.status !== "active" ||
    visualAnnotation.surface.kind !== surfaceKind ||
    visualAnnotation.markKind === "selector"
  ) {
    return null;
  }

  const geometry = previewGeometry ?? draftGeometry;
  const notePoint =
    visualAnnotation.markKind === "note" && geometry?.viewportRect
      ? geometry.viewportRect
      : null;

  return (
    <div
      aria-label={`${surfaceLabel} annotation layer`}
      className={cn(
        "absolute inset-0 z-30 cursor-crosshair select-none",
        drawing ? "pointer-events-auto" : "pointer-events-auto",
      )}
      data-testid={`${testIdPrefix}-annotation-layer`}
      data-visual-annotation-chrome="true"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
    >
      <svg
        className="pointer-events-none absolute inset-0 h-full w-full"
        viewBox={`0 0 ${surfaceSize.width} ${surfaceSize.height}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        data-testid={`${testIdPrefix}-annotation-svg`}
      >
        {geometry?.viewportRect && visualAnnotation.markKind !== "note" && (
          <rect
            x={geometry.viewportRect.x}
            y={geometry.viewportRect.y}
            width={geometry.viewportRect.width}
            height={geometry.viewportRect.height}
            className="fill-orion-gold/10 stroke-orion-gold"
            strokeWidth="2"
            strokeDasharray="6 4"
          />
        )}
        {geometry?.viewportPath && (
          <path
            d={pathD(geometry.viewportPath)}
            className="fill-none stroke-orion-gold"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
      </svg>

      {notePoint && (
        <div
          className="pointer-events-none absolute flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center border border-orion-gold bg-orion-bg text-orion-gold shadow-sm"
          style={{ left: notePoint.x, top: notePoint.y }}
          data-testid={`${testIdPrefix}-annotation-note-marker`}
        >
          <StickyNote className="h-4 w-4" />
        </div>
      )}
    </div>
  );
}

export default HtmlPreviewAnnotationLayer;
