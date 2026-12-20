/**
 * A2UI TextField Component
 *
 * Text input that binds to surface state via DataBinding.
 * Supports optional label and placeholder.
 */
import type { ComponentRendererProps } from '@a2ui-runtime/core/types';
import { getComponentProps } from '@a2ui-runtime/core/types';
import type { ContentBinding, DataBinding } from '@a2ui-runtime/core/types';
import { a2uiRegistry } from '@a2ui-runtime/core/registry';
import { resolveBinding } from '@a2ui-runtime/renderer/A2UIRenderer';
import { cn } from '@/lib/utils';

interface TextFieldProps {
  label?: ContentBinding;
  text: DataBinding;
  placeholder?: string;
}

/** Read a string value from state at the given path */
function getStringFromState(state: Record<string, unknown>, path: string): string {
  if (!path.startsWith('/')) return '';
  const parts = path.slice(1).split('/');
  let current: unknown = state;
  for (const part of parts) {
    if (current == null || typeof current !== 'object') return '';
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === 'string' ? current : '';
}

function A2UITextField({ component, state, setState, onAction }: ComponentRendererProps) {
  const props = getComponentProps<TextFieldProps>(component.component);
  const textPath = props.text.path;
  const value = getStringFromState(state, textPath);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setState(textPath, e.target.value);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && value.trim()) {
      e.preventDefault();
      onAction({ name: 'confirm', context: { selections: [], customValue: value.trim() } });
    }
  };

  const label = props.label ? resolveBinding(props.label, state) : undefined;

  return (
    <div className="mt-2">
      {/* Bordered box matching the mockup .q-textarea (no Pencil icon) */}
      <div className="bg-orion-bg border border-orion-border px-3 py-2.5 focus-within:border-orion-gold focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-orion-gold transition-colors">
        <input
          type="text"
          value={value}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          placeholder={label ?? props.placeholder}
          className={cn(
            'w-full bg-transparent text-[13px] font-sans leading-relaxed',
            'text-orion-fg placeholder:text-orion-fg-muted',
            'focus:outline-none',
          )}
        />
      </div>
    </div>
  );
}

a2uiRegistry.register('TextField', A2UITextField);
