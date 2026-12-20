'use client';

import { cn } from '@/lib/utils';

export interface ToggleSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  label: string;
  size?: 'sm' | 'default';
}

export function ToggleSwitch({
  checked,
  onChange,
  disabled = false,
  label,
  size = 'default',
}: ToggleSwitchProps) {
  const isSmall = size === 'sm';

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'rounded-pill relative inline-flex shrink-0 cursor-pointer transition-colors duration-200 ease-in-out',
        'focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-2',
        isSmall ? 'h-4 w-7' : 'h-5 w-9',
        checked ? 'bg-orion-gold' : 'bg-orion-bg-tertiary',
        disabled && 'opacity-50 cursor-not-allowed',
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'rounded-dot pointer-events-none inline-block bg-white shadow-sm transform transition-transform duration-200 ease-in-out',
          isSmall ? 'h-3 w-3 mt-0.5 ml-0.5' : 'h-4 w-4 mt-0.5 ml-0.5',
          checked && (isSmall ? 'translate-x-3' : 'translate-x-4'),
        )}
      />
    </button>
  );
}
