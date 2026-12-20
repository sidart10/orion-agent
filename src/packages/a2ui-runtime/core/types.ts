/**
 * A2UI Runtime — Core Types
 *
 * Zod schemas for the A2UI v0.9 protocol.
 * Orion uses 4 component types: Text, Button, ChoicePicker, TextField.
 * Renderers are read-write (setState) unlike CCW's read-only (resolveBinding).
 */
import { z } from 'zod';

// ─── Content Binding ─────────────────────────────────────────
// A binding resolves to a string — either a literal or a state path reference.

export const ContentBindingSchema = z.union([
  z.object({ literalString: z.string() }),
  z.object({ path: z.string() }),
]);
export type ContentBinding = z.infer<typeof ContentBindingSchema>;

// ─── Data Binding ────────────────────────────────────────────
// Points to a location in the surface's data model (JSON Pointer).

export const DataBindingSchema = z.object({ path: z.string() });
export type DataBinding = z.infer<typeof DataBindingSchema>;

// ─── Action ──────────────────────────────────────────────────
// An action fired by a component — either a server event or a local function call.

export const ActionSchema = z.union([
  z.object({
    event: z.object({
      name: z.string(),
      context: z.record(z.string(), z.unknown()).optional(),
    }),
  }),
  z.object({
    functionCall: z.object({
      name: z.string(),
      args: z.record(z.string(), z.unknown()).optional(),
    }),
  }),
]);
export type Action = z.infer<typeof ActionSchema>;

// ─── Component Schemas ───────────────────────────────────────

export const TextComponentSchema = z.object({
  Text: z.object({
    text: ContentBindingSchema,
    variant: z.enum(['h1', 'h2', 'h3', 'body', 'caption']).default('body'),
  }),
});

export const ButtonComponentSchema = z.object({
  Button: z.object({
    label: ContentBindingSchema,
    variant: z.enum(['primary', 'secondary', 'destructive']).default('primary'),
    action: ActionSchema,
    disabled: z.boolean().optional(),
  }),
});

export const ChoiceOptionSchema = z.object({
  label: z.string(),
  value: z.string(),
  description: z.string().optional(),
});
export type ChoiceOption = z.infer<typeof ChoiceOptionSchema>;

export const ChoicePickerComponentSchema = z.object({
  ChoicePicker: z.object({
    options: z.array(ChoiceOptionSchema),
    selections: DataBindingSchema,
    maxAllowedSelections: z.number().optional(),
  }),
});

export const TextFieldComponentSchema = z.object({
  TextField: z.object({
    label: ContentBindingSchema.optional(),
    text: DataBindingSchema,
    placeholder: z.string().optional(),
  }),
});

// Union of all component types.
// D10 (PLAN-askuserquestion-v2 1a.5): Card pruned — it rendered an empty
// styled div (children never wired) and no surface ever emitted one.
export const ComponentSchema = z.union([
  TextComponentSchema,
  ButtonComponentSchema,
  ChoicePickerComponentSchema,
  TextFieldComponentSchema,
]);
export type Component = z.infer<typeof ComponentSchema>;

// ─── Surface Component ───────────────────────────────────────
// Each component in the surface has an ID and a component spec.

export const SurfaceComponentSchema = z.object({
  id: z.string(),
  component: ComponentSchema,
});
export type SurfaceComponent = z.infer<typeof SurfaceComponentSchema>;

// ─── Surface Update ──────────────────────────────────────────
// The top-level surface spec sent from agent to UI.

export const SurfaceUpdateSchema = z.object({
  surfaceId: z.string(),
  components: z.array(SurfaceComponentSchema),
  initialState: z.record(z.string(), z.unknown()).optional(),
  // D10 (1a.5): 'inline' | 'popup' | 'panel' pruned — never consumed by any
  // renderer path. 'anchor' is load-bearing (surface-builder sets it) and the
  // zod default stays so parsed surfaces without the field remain valid.
  displayMode: z.enum(['anchor']).default('anchor'),
});
export type SurfaceUpdate = z.infer<typeof SurfaceUpdateSchema>;

// ─── User Action ─────────────────────────────────────────────
// Emitted by components when the user interacts.

export interface UserAction {
  name: string;
  context?: Record<string, unknown>;
}

// ─── Component Renderer Props ────────────────────────────────
// Orion's renderer signature — includes setState for mutable state.

export interface ComponentRendererProps {
  component: SurfaceComponent;
  state: Record<string, unknown>;
  setState: (path: string, value: unknown) => void;
  onAction: (action: UserAction) => void;
}

// Helper: extract the component type name from a component spec
export function getComponentType(component: Component): string {
  return Object.keys(component)[0];
}

// Helper: extract the component props from a component spec
export function getComponentProps<T = Record<string, unknown>>(component: Component): T {
  const type = getComponentType(component);
  return (component as Record<string, unknown>)[type] as T;
}
