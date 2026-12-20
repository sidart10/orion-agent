/**
 * A2UI Action Handler
 *
 * Converts A2UI UserAction events back into AskUserQuestion response callbacks.
 * This is the reverse bridge: user interactions in A2UI surface -> Orion question responses.
 */
import type { UserAction } from '@a2ui-runtime/core/types'

/**
 * Callbacks that the AskUserQuestion flow provides for responding to questions.
 */
export type ActionCallbacks = {
  onConfirm: (selectedValues: string[], customValue?: string) => void
  onSkip: () => void
  onBack?: () => void
}

/**
 * Handle an A2UI UserAction by routing it to the appropriate AskUserQuestion callback.
 *
 * @param action - The UserAction emitted by an A2UI component
 * @param callbacks - The AskUserQuestion response callbacks
 */
export function handleQuestionAction(action: UserAction, callbacks: ActionCallbacks): void {
  switch (action.name) {
    case 'confirm': {
      const selections = (action.context?.selections as string[] | undefined) ?? []
      const rawCustomValue = action.context?.customValue as string | undefined
      const customValue = rawCustomValue || undefined
      callbacks.onConfirm(selections, customValue)
      break
    }

    case 'skip': {
      callbacks.onSkip()
      break
    }

    case 'back': {
      callbacks.onBack?.()
      break
    }

    // Unknown actions are silently ignored
  }
}
