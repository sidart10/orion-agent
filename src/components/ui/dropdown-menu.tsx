'use client';

/**
 * DropdownMenu
 *
 * Dropdown menu component following Orion's Editorial Luxury design.
 * Built on @radix-ui/react-dropdown-menu for accessibility and proper
 * keyboard navigation, focus management, and portal rendering.
 *
 * @see src/components/ui/RowActionsMenu.tsx — primary consumer
 * @see src/components/chat/MessageActionsMenu.tsx — another consumer
 */

import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu';
import { cn } from '@/lib/utils';

export interface DropdownMenuItem {
  label: string;
  icon?: React.ComponentType<{ className?: string }>;
  onClick: () => void;
  variant?: 'default' | 'danger';
  /** Renders a separator BEFORE this item */
  separator?: boolean;
}

export interface DropdownMenuProps {
  trigger: React.ReactNode;
  items: DropdownMenuItem[];
  align?: 'left' | 'right';
  side?: 'top' | 'right' | 'bottom' | 'left';
  sideOffset?: number;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function DropdownMenu({
  trigger,
  items,
  align = 'right',
  side = 'bottom',
  sideOffset = 4,
  open,
  onOpenChange,
}: DropdownMenuProps) {
  return (
    <DropdownMenuPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DropdownMenuPrimitive.Trigger asChild>{trigger}</DropdownMenuPrimitive.Trigger>

      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.Content
          side={side}
          align={align === 'right' ? 'end' : 'start'}
          sideOffset={sideOffset}
          className={cn(
            // Pattern A context menu: elevated tertiary card,
            // curved corners, readable 13px. overflow-hidden clips item hovers
            // to the rounded corners.
            'z-50 min-w-[200px] max-w-[280px] py-1.5 overflow-hidden text-[13px]',
            'rounded-card bg-orion-bg-tertiary border border-orion-border shadow-lg',
            'animate-in fade-in-0 zoom-in-95 data-[side=bottom]:slide-in-from-top-2',
          )}
        >
          {items.map((item, i) => (
            <div key={i}>
              {item.separator && (
                <DropdownMenuPrimitive.Separator className="my-1 border-t border-orion-border" />
              )}
              <DropdownMenuPrimitive.Item
                onSelect={item.onClick}
                className={cn(
                  'w-full px-3.5 py-2 text-left text-[13px] flex items-center gap-3 transition-colors cursor-default outline-hidden',
                  item.variant === 'danger'
                    ? 'text-orion-error data-[highlighted]:bg-orion-error/10'
                    : 'text-orion-fg data-[highlighted]:bg-orion-gold/[0.1]',
                )}
              >
                {item.icon && <item.icon className="w-3.5 h-3.5" />}
                {item.label}
              </DropdownMenuPrimitive.Item>
            </div>
          ))}
        </DropdownMenuPrimitive.Content>
      </DropdownMenuPrimitive.Portal>
    </DropdownMenuPrimitive.Root>
  );
}
