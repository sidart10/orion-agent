/**
 * A2UI Button Component
 *
 * Uses Orion's <Button> design system component for primary/destructive.
 * Secondary (Skip) renders as a plain text-only underline button.
 * Maps A2UI variants to Orion Button variants.
 */
import type { ComponentRendererProps } from '@a2ui-runtime/core/types'
import { getComponentProps } from '@a2ui-runtime/core/types'
import type { ContentBinding, Action } from '@a2ui-runtime/core/types'
import { a2uiRegistry } from '@a2ui-runtime/core/registry'
import { resolveBinding } from '@a2ui-runtime/renderer/A2UIRenderer'
import { Button } from '@/components/ui/button'

interface ButtonProps {
  label: ContentBinding
  variant: 'primary' | 'secondary' | 'destructive'
  action: Action
  disabled?: boolean
}

const VARIANT_MAP: Record<ButtonProps['variant'], 'default' | 'secondary' | 'destructive'> = {
  primary: 'default',
  secondary: 'secondary',
  destructive: 'destructive',
}

/**
 * Resolve DataBinding references in an action context object.
 * If a value looks like { path: '/...' }, resolve it against state.
 */
function resolveActionContext(
  context: Record<string, unknown> | undefined,
  state: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (!context) return context
  const resolved: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(context)) {
    if (
      value != null &&
      typeof value === 'object' &&
      'path' in value &&
      typeof (value as Record<string, unknown>).path === 'string'
    ) {
      resolved[key] = resolveBinding(
        value as { path: string },
        state,
      )
    } else {
      resolved[key] = value
    }
  }
  return resolved
}

function A2UIButton({ component, state, onAction }: ComponentRendererProps) {
  const props = getComponentProps<ButtonProps>(component.component)
  const variant = props.variant ?? 'primary'
  const label = resolveBinding(props.label, state)

  const handleClick = () => {
    const action = props.action
    if ('event' in action) {
      onAction({
        name: action.event.name,
        context: resolveActionContext(action.event.context, state),
      })
    }
  }

  const isSecondary = variant === 'secondary'

  if (isSecondary) {
    return (
      <button
        type="button"
        onClick={handleClick}
        disabled={props.disabled}
        className="text-[13px] font-medium text-orion-fg-muted underline underline-offset-[3px] hover:text-orion-fg transition-colors focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orion-gold disabled:pointer-events-none disabled:opacity-50"
      >
        {label}
      </button>
    )
  }

  return (
    <Button
      type="button"
      variant={VARIANT_MAP[variant]}
      disabled={props.disabled}
      onClick={handleClick}
      className="tracking-normal"
    >
      {label}
      <span
        aria-hidden="true"
        className="ml-2 text-[12px] leading-none text-[#1A1A1A] opacity-55"
      >
        ⏎
      </span>
    </Button>
  )
}

a2uiRegistry.register('Button', A2UIButton)
