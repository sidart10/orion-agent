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
import { captureImageWidgetAnnotationSnapshot } from "@/lib/canvas/visual-annotation";
import { useCanvasStore } from "@/stores/canvasStore";
import type {
  VisualAnnotationGeometry,
  VisualAnnotationPoint,
  VisualAnnotationRect,
} from "@/types/canvas-annotation";

interface ImageWidgetAnnotationLayerProps {
  imageRef: RefObject<HTMLImageElement | null>;
  imagePath: string;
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

function pointFromEvent(event: PointerEvent<HTMLElement>): {
  point: VisualAnnotationPoint;
  size: SurfaceSize;
} {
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
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
    unit: "px",
  };
}

function pointToNatural(
  point: VisualAnnotationPoint,
  rendered: SurfaceSize,
  image: HTMLImageElement,
): VisualAnnotationPoint {
  const naturalWidth = image.naturalWidth || rendered.width;
  const naturalHeight = image.naturalHeight || rendered.height;
  return {
    x: Math.round((point.x / rendered.width) * naturalWidth),
    y: Math.round((point.y / rendered.height) * naturalHeight),
    unit: "px",
  };
}

function rectToNatural(
  rect: VisualAnnotationRect,
  rendered: SurfaceSize,
  image: HTMLImageElement,
): VisualAnnotationRect {
  const origin = pointToNatural(
    { x: rect.x, y: rect.y, unit: "px" },
    rendered,
    image,
  );
  const far = pointToNatural(
    { x: rect.x + rect.width, y: rect.y + rect.height, unit: "px" },
    rendered,
    image,
  );
  return {
    x: origin.x,
    y: origin.y,
    width: Math.max(0, far.x - origin.x),
    height: Math.max(0, far.y - origin.y),
    unit: "px",
  };
}

function geometryFromDrawing(
  drawing: DrawingState,
  rendered: SurfaceSize,
  image: HTMLImageElement | null,
): VisualAnnotationGeometry | null {
  if (drawing.kind === "box") {
    const rect = rectFromPoints(drawing.origin, drawing.current);
    if (rect.width < MIN_BOX_SIZE || rect.height < MIN_BOX_SIZE) return null;
    return {
      viewportRect: rect,
      ...(image ? { imageNaturalRect: rectToNatural(rect, rendered, image) } : {}),
    };
  }

  if (drawing.points.length < 2) return null;
  return {
    viewportPath: drawing.points,
    ...(image
      ? {
          imageNaturalPath: drawing.points.map((point) =>
            pointToNatural(point, rendered, image),
          ),
        }
      : {}),
  };
}

function pathD(points: VisualAnnotationPoint[]): string {
  return points
    .map((point, index) => `${index === 0 ? "M" : "L"} ${point.x} ${point.y}`)
    .join(" ");
}

export function ImageWidgetAnnotationLayer({
  imageRef,
  imagePath,
}: ImageWidgetAnnotationLayerProps) {
  const visualAnnotation = useCanvasStore((s) => s.visualAnnotation);
  const setGeometry = useCanvasStore((s) => s.setVisualAnnotationGeometry);
  const setScreenshot = useCanvasStore((s) => s.setVisualAnnotationScreenshot);
  const [drawing, setDrawing] = useState<DrawingState | null>(null);
  const drawingRef = useRef<DrawingState | null>(null);
  const [surfaceSize, setSurfaceSize] = useState<SurfaceSize>({
    width: 1,
    height: 1,
  });

  const activeState =
    visualAnnotation.status === "active" &&
    visualAnnotation.surface.kind === "image"
      ? visualAnnotation
      : null;
  const active = Boolean(activeState);
  const activeMarkKind = activeState?.markKind ?? null;
  const draftGeometry = activeState?.draft?.geometry;

  useEffect(() => {
    const image = imageRef.current;
    if (!image) return;
    const measure = () => {
      const rect = image.getBoundingClientRect();
      setSurfaceSize({
        width: Math.max(1, rect.width),
        height: Math.max(1, rect.height),
      });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [imageRef, active]);

  const commitGeometry = useCallback(
    (geometry: VisualAnnotationGeometry) => {
      setGeometry(geometry);
      const image = imageRef.current;
      if (!image) return;
      void captureImageWidgetAnnotationSnapshot(image, imagePath).then(
        setScreenshot,
      );
    },
    [imagePath, imageRef, setGeometry, setScreenshot],
  );

  const handlePointerDown = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      if (!active) return;
      if (activeMarkKind === "selector") return;
      if ((event.button ?? 0) !== 0) return;

      event.preventDefault();
      const { point, size } = pointFromEvent(event);
      setSurfaceSize(size);

      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        /* setPointerCapture is not available in every test DOM. */
      }

      if (activeMarkKind === "note") {
        const image = imageRef.current;
        const rect: VisualAnnotationRect = {
          x: point.x,
          y: point.y,
          width: 1,
          height: 1,
          unit: "px",
        };
        commitGeometry({
          viewportRect: rect,
          ...(image ? { imageNaturalRect: rectToNatural(rect, size, image) } : {}),
        });
        return;
      }

      const nextDrawing: DrawingState =
        activeMarkKind === "pen"
          ? { kind: "pen", points: [point] }
          : { kind: "box", origin: point, current: point };
      drawingRef.current = nextDrawing;
      setDrawing(nextDrawing);
    },
    [active, activeMarkKind, commitGeometry, imageRef],
  );

  const handlePointerMove = useCallback((event: PointerEvent<HTMLElement>) => {
    const current = drawingRef.current;
    if (!current) return;
    const { point, size } = pointFromEvent(event);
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
      const current = drawingRef.current;
      if (!current) return;
      const { point, size } = pointFromEvent(event);
      setSurfaceSize(size);
      const finalDrawing: DrawingState =
        current.kind === "box"
          ? { ...current, current: point }
          : { kind: "pen", points: [...current.points, point] };
      const geometry = geometryFromDrawing(
        finalDrawing,
        size,
        imageRef.current,
      );
      drawingRef.current = null;
      setDrawing(null);
      if (geometry) commitGeometry(geometry);
    },
    [commitGeometry, imageRef],
  );

  const previewGeometry = useMemo(
    () =>
      drawing
        ? geometryFromDrawing(drawing, surfaceSize, imageRef.current)
        : null,
    [drawing, imageRef, surfaceSize],
  );

  if (!active || activeMarkKind === "selector") return null;

  const geometry = previewGeometry ?? draftGeometry;
  const notePoint =
    activeMarkKind === "note" && geometry?.viewportRect
      ? geometry.viewportRect
      : null;

  return (
    <div
      aria-label="Image annotation layer"
      className="absolute inset-0 z-30 cursor-crosshair select-none"
      data-testid="image-widget-annotation-layer"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
    >
      <svg
        className="pointer-events-none absolute inset-0 h-full w-full"
        viewBox={`0 0 ${surfaceSize.width} ${surfaceSize.height}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        data-testid="image-widget-annotation-svg"
      >
        {geometry?.viewportRect && activeMarkKind !== "note" && (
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
          data-testid="image-widget-annotation-note-marker"
        >
          <StickyNote className="h-4 w-4" />
        </div>
      )}
    </div>
  );
}

export default ImageWidgetAnnotationLayer;
