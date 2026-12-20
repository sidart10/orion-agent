/**
 * A2UI Renderer — Main Surface Renderer
 *
 * Takes a SurfaceUpdate and renders all components using the registry.
 * Manages local surface state and propagates user actions upward.
 */
import { useState, useCallback, useEffect } from 'react';
import { a2uiRegistry } from '@a2ui-runtime/core/registry';
import type {
  SurfaceUpdate,
  SurfaceComponent,
  UserAction,
  ContentBinding,
} from '@a2ui-runtime/core/types';
import { getComponentType } from '@a2ui-runtime/core/types';
import { cn } from '@/lib/utils';

interface A2UIRendererProps {
  surface: SurfaceUpdate;
  onAction: (action: UserAction) => void;
  className?: string;
  /**
   * D5 (PLAN-askuserquestion-v2 1a.3): surface-state observer. The Esc guard
   * in A2UIQuestionSurface needs to know whether `/customValue` holds typed
   * text WITHOUT the renderer owning any skip/dismiss behavior itself.
   */
  onStateChange?: (state: Record<string, unknown>) => void;
}

export function A2UIRenderer({ surface, onAction, className, onStateChange }: A2UIRendererProps) {
  const [state, setStateRaw] = useState<Record<string, unknown>>(surface.initialState ?? {});

  useEffect(() => {
    onStateChange?.(state);
  }, [state, onStateChange]);

  const setState = useCallback((path: string, value: unknown) => {
    setStateRaw((prev) => {
      const copy = structuredClone(prev);
      setAtPath(copy, path, value);
      return copy;
    });
  }, []);

  // [TIGER-6 FIX] Separate trailing buttons from content for side-by-side layout
  const contentComponents: SurfaceComponent[] = [];
  const trailingButtons: SurfaceComponent[] = [];

  // Walk backwards to find trailing Button components
  let foundNonButton = false;
  for (let i = surface.components.length - 1; i >= 0; i--) {
    const comp = surface.components[i];
    const type = getComponentType(comp.component);
    if (!foundNonButton && type === 'Button') {
      trailingButtons.unshift(comp);
    } else {
      foundNonButton = true;
      contentComponents.unshift(comp);
    }
  }
  // If only one button, keep it inline (no special layout needed)
  if (trailingButtons.length <= 1) {
    contentComponents.push(...trailingButtons);
    trailingButtons.length = 0;
  }

  // Actions-row left label: "Waiting on you" (single-select) or
  // "{n} of {m} selected" (multi-select). Derives n from /selections and m
  // from the ChoicePicker's option count. Only shown when the trailing row
  // is present (i.e. multi-select, which renders a Confirm + Skip pair).
  let actionsLeftLabel: string | null = null;
  if (trailingButtons.length > 0) {
    const picker = surface.components.find((c) => getComponentType(c.component) === 'ChoicePicker');
    const options = picker
      ? ((
          picker.component as {
            ChoicePicker?: { options?: unknown[]; maxAllowedSelections?: number };
          }
        ).ChoicePicker?.options ?? [])
      : [];
    const max = picker
      ? (picker.component as { ChoicePicker?: { maxAllowedSelections?: number } }).ChoicePicker
          ?.maxAllowedSelections
      : undefined;
    const isMultiSelect = max !== 1;
    if (isMultiSelect) {
      const selections = Array.isArray(state['selections'])
        ? (state['selections'] as unknown[])
        : [];
      actionsLeftLabel = `${selections.length} of ${options.length} selected`;
    } else {
      actionsLeftLabel = 'Waiting on you';
    }
  }

  const renderComponent = (comp: SurfaceComponent) => {
    const componentType = getComponentType(comp.component);
    const Renderer = a2uiRegistry.get(componentType);
    if (!Renderer) return null;
    return (
      <Renderer
        key={comp.id}
        component={comp}
        state={state}
        setState={setState}
        onAction={onAction}
      />
    );
  };

  return (
    <div className={cn(className)}>
      {contentComponents.map(renderComponent)}
      {trailingButtons.length > 0 && (
        <div className="flex items-center justify-between pt-3 border-t border-orion-border">
          {actionsLeftLabel && (
            <span className="text-[10px] uppercase tracking-[0.08em] text-orion-fg-muted tabular-nums">
              {actionsLeftLabel}
            </span>
          )}
          <div className="flex items-center gap-3.5 ml-auto">
            {trailingButtons.map(renderComponent)}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Binding Helpers ────────────────────────────────────────

/** Resolve a ContentBinding against the current state */
export function resolveBinding(binding: ContentBinding, state: Record<string, unknown>): string {
  if ('literalString' in binding) return binding.literalString;
  return (getAtPath(state, binding.path) as string) ?? '';
}

/** Get a value at a JSON Pointer path (e.g., '/selections') */
function getAtPath(obj: Record<string, unknown>, pointer: string): unknown {
  if (!pointer.startsWith('/')) return undefined;
  const parts = pointer.slice(1).split('/');
  let current: unknown = obj;
  for (const part of parts) {
    if (current == null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

/** Set a value at a JSON Pointer path */
function setAtPath(obj: Record<string, unknown>, pointer: string, value: unknown): void {
  if (!pointer.startsWith('/')) return;
  const parts = pointer.slice(1).split('/');
  let current: Record<string, unknown> = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (current[part] == null || typeof current[part] !== 'object') {
      current[part] = {};
    }
    current = current[part] as Record<string, unknown>;
  }
  current[parts[parts.length - 1]] = value;
}
