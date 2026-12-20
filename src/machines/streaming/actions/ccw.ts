/**
 * CCW (Claude Code Workflows) Actions
 *
 * Stores CCW progress events in machine context for UI consumption.
 * CCW events are progress updates (flow/queue/loop state changes) —
 * they don't affect streaming machine state transitions.
 */

import { typedAssign as assign } from '../typed-assign'

/**
 * Store the latest CCW event in context.
 * The UI reads `context.lastCcwEvent` to render workflow progress indicators.
 */
export const storeCcwEvent = assign({
  lastCcwEvent: ({ event }) => {
    if (
      event.type === 'CCW_FLOW_UPDATE' ||
      event.type === 'CCW_QUEUE_UPDATE' ||
      event.type === 'CCW_LOOP_UPDATE'
    ) {
      return { ...event, timestamp: Date.now() }
    }
    return undefined
  },
})
