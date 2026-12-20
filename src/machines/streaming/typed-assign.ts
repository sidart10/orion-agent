/**
 * Typed Assign Helper
 * TD-007 Phase 3.1: Remove `as any` casts from machine action registration
 *
 * Creates a pre-typed `assign` function using XState v5's `setup()` API.
 * Action files import this instead of bare `assign` from 'xstate',
 * which gives them full StreamingContext + StreamingEvent type inference.
 *
 * Dependency chain (no circular imports):
 *   types/ → context.ts + events.ts → typed-assign.ts → actions/*.ts → machine.ts
 */

import { setup } from 'xstate'
import type { StreamingContext } from './context'
import type { StreamingEvent } from './events'

const s = setup({
  types: {
    context: {} as StreamingContext,
    events: {} as StreamingEvent,
  },
})

export const typedAssign = s.assign
