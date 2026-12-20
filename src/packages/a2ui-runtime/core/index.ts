export {
  ContentBindingSchema,
  DataBindingSchema,
  ActionSchema,
  TextComponentSchema,
  ButtonComponentSchema,
  ChoicePickerComponentSchema,
  TextFieldComponentSchema,
  ComponentSchema,
  SurfaceComponentSchema,
  SurfaceUpdateSchema,
  ChoiceOptionSchema,
  getComponentType,
  getComponentProps,
} from './types';

export type {
  ContentBinding,
  DataBinding,
  Action,
  ChoiceOption,
  Component,
  SurfaceComponent,
  SurfaceUpdate,
  UserAction,
  ComponentRendererProps,
} from './types';

// D10 (PLAN-askuserquestion-v2 1a.5): parser re-exports pruned — zero
// external consumers (surfaces are built typed via surface-builder, never
// parsed from raw JSON here). The parser module remains for direct import
// if a raw-JSON ingestion path ever materializes.

export { a2uiRegistry } from './registry';
export type { ComponentRenderer } from './registry';
