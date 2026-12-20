/**
 * PermissionActions Component
 *
 * Action buttons (Allow, Deny, Edit) for the permission block.
 *
 * The Allow action is a split-button (finalized mockup Option B): the main
 * "Allow once" button grants this single call; the ▾ opens a small menu where
 * the user can deliberately escalate to "Always allow this tool" (a persistent,
 * project-scoped grant). Guarding the longer-lived grant behind one intentional
 * gesture keeps the single primary action honest (gold-scarcity / AI-WITH-YOU).
 *
 * Supports keyboard shortcuts and danger-aware styling.
 */

'use client';

import { useEffect, useCallback, useState, useRef } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Check, Loader2, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { isElementHidden } from '@/lib/dom-visibility';
import type { PermissionRequest } from './types';

/**
 * One durable choice in the ▾ menu. #587 Phase C2 (D2): a local-filesystem
 * prompt offers PATH grants ("this file" / "this folder") instead of the
 * tool-wide items, so the caller supplies the exact items to render.
 */
export interface AllowAlwaysItem {
  id: string;
  label: string;
  caption: string;
  onSelect: () => void;
}

export interface PermissionActionsProps {
  request: PermissionRequest;
  onDeny: () => void;
  onAllow: () => void;
  /**
   * Escalate to a persistent "always allow this tool" grant (project-scoped).
   * When provided, the Allow button renders as a split-button with a ▾ menu.
   * When omitted, the Allow button renders as a plain "Allow once".
   */
  onAllowAlways?: () => void;
  onAllowAlwaysGlobal?: () => void;
  /**
   * Explicit durable items (path prompts). When non-empty they REPLACE the
   * tool-wide "Always allow" items; each renders as
   * `permission-allow-item-<id>`.
   */
  allowAlwaysItems?: AllowAlwaysItem[];
  onEdit?: () => void;
  editable?: boolean;
  isSubmitting?: boolean;
  disabled?: boolean;
}

export function PermissionActions({
  request,
  onDeny,
  onAllow,
  onAllowAlways,
  onAllowAlwaysGlobal,
  allowAlwaysItems,
  onEdit,
  editable = false,
  isSubmitting = false,
  disabled = false,
}: PermissionActionsProps) {
  const isHighDanger = request.dangerLevel === 'high';
  const isDisabled = isSubmitting || disabled;
  const explicitItems = allowAlwaysItems && allowAlwaysItems.length > 0 ? allowAlwaysItems : null;
  const hasDurableChoice = Boolean(onAllowAlways) || explicitItems !== null;

  // Allow-menu (split-button ▾) open state
  const [menuOpen, setMenuOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuWrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // Close the allow-menu on outside click
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [menuOpen]);

  // Move keyboard focus into the menu when it opens (honors the role="menu" contract)
  useEffect(() => {
    if (!menuOpen) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [menuOpen]);

  // Roving focus within the menu (ArrowUp/Down/Home/End)
  const handleMenuKeyDown = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
    );
    if (items.length === 0) return;
    const currentIndex = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(currentIndex + 1) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(currentIndex - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      items[items.length - 1]?.focus();
    }
  }, []);

  // Keyboard shortcuts
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (isDisabled) return;

      // AppShell keeps the chat surface mounted (display-hidden) while other
      // pages are active — never let an invisible permission prompt capture
      // global keys (Escape would silently deny from another page).
      if (isElementHidden(rootRef.current)) return;

      // Cmd/Ctrl + Enter -> Allow once
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        onAllow();
      }

      // Escape -> close the menu first if open (restoring focus to the ▾), else Deny
      if (e.key === 'Escape') {
        e.preventDefault();
        if (menuOpen) {
          setMenuOpen(false);
          triggerRef.current?.focus();
        } else {
          onDeny();
        }
      }
    },
    [onAllow, onDeny, isDisabled, menuOpen],
  );

  useEffect(() => {
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [handleKeyDown]);

  // Button base styles (Deny / Edit)
  const buttonBase =
    'px-4 py-2 text-sm font-medium transition-colors duration-150 focus:outline-hidden focus:ring-2 focus:ring-offset-1 focus:ring-offset-orion-surface';

  // Allow visual: gold (brand primary) for low/medium danger; red preserved for
  // high-danger as a deliberate safety signal (the destructive call still wears
  // the warning color rather than gold).
  const allowSurface = isHighDanger
    ? 'bg-orion-error hover:bg-orion-error/90 text-white'
    : 'bg-orion-gold hover:bg-orion-gold/90 text-[#1A1A1A]';

  // ---- Allow split-button (main "Allow once" + ▾ menu) ----
  const allowSplit = (
    <div key="allow" ref={menuWrapRef} className="relative inline-block">
      <span className="inline-flex items-stretch rounded-6 overflow-hidden">
        <button
          data-testid="permission-allow-button"
          onClick={onAllow}
          disabled={isDisabled}
          className={cn(
            'inline-flex items-center gap-1.5 px-[18px] py-[11px] text-[13px] font-semibold leading-none',
            'transition-colors duration-150 focus:outline-hidden',
            'focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-offset-orion-surface focus-visible:ring-orion-gold/40',
            allowSurface,
            'disabled:opacity-50 disabled:cursor-not-allowed',
          )}
        >
          {isSubmitting ? (
            <Loader2 data-testid="permission-submit-spinner" size={16} className="animate-spin" />
          ) : (
            <Check size={16} />
          )}
          Allow once
          <kbd className="text-[10px] opacity-60 ml-1 font-normal">+Enter</kbd>
        </button>

        {hasDurableChoice && (
          <button
            ref={triggerRef}
            data-testid="permission-allow-menu-trigger"
            aria-label="More allow options"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((o) => !o)}
            disabled={isDisabled}
            className={cn(
              'inline-flex items-center px-[11px] transition-colors duration-150 focus:outline-hidden',
              allowSurface,
              'shadow-[inset_1px_0_0_rgba(0,0,0,0.18)]',
              'disabled:opacity-50 disabled:cursor-not-allowed',
            )}
          >
            <ChevronDown size={12} />
          </button>
        )}
      </span>

      {menuOpen && hasDurableChoice && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="Allow options"
          onKeyDown={handleMenuKeyDown}
          data-testid="permission-allow-menu"
          className="absolute top-[calc(100%+6px)] left-0 z-10 min-w-[268px] p-1.5 bg-orion-bg-tertiary border border-orion-border-strong shadow-[0_10px_30px_rgba(0,0,0,0.5)]"
        >
          <button
            role="menuitem"
            data-testid="permission-allow-once-item"
            onClick={() => {
              setMenuOpen(false);
              onAllow();
            }}
            className="w-full flex items-start gap-2.5 px-[11px] py-[9px] text-left transition-colors duration-100 hover:bg-orion-gold/[0.06]"
          >
            <Check size={12} className="w-3.5 shrink-0 mt-px text-orion-gold" />
            <span className="min-w-0">
              <span className="block text-[13px] font-semibold text-orion-fg">Allow once</span>
              <span className="block text-[11px] text-orion-fg-muted mt-0.5">
                Just this one time
              </span>
            </span>
          </button>
          {explicitItems &&
            explicitItems.map((item) => (
              <button
                key={item.id}
                role="menuitem"
                data-testid={`permission-allow-item-${item.id}`}
                onClick={() => {
                  setMenuOpen(false);
                  item.onSelect();
                }}
                className="w-full flex items-start gap-2.5 px-[11px] py-[9px] text-left transition-colors duration-100 hover:bg-orion-gold/[0.06]"
              >
                <span className="w-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0">
                  <span className="block text-[13px] text-orion-fg">{item.label}</span>
                  <span className="block text-[11px] text-orion-fg-muted mt-0.5">{item.caption}</span>
                </span>
              </button>
            ))}
          {!explicitItems && onAllowAlways && (
            <button
              role="menuitem"
              data-testid="permission-allow-always-item"
              onClick={() => {
                setMenuOpen(false);
                onAllowAlways();
              }}
              className="w-full flex items-start gap-2.5 px-[11px] py-[9px] text-left transition-colors duration-100 hover:bg-orion-gold/[0.06]"
            >
              <span className="w-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0">
                <span className="block text-[13px] text-orion-fg">{request.projectPath ? 'Always allow in this project' : 'Always allow everywhere'}</span>
                <span className="block text-[11px] text-orion-fg-muted mt-0.5">
                  {request.projectPath ? 'This tool only in the current project' : 'This tool in every project'}
                </span>
              </span>
            </button>
          )}
          {!explicitItems && onAllowAlwaysGlobal && (
            <button
              role="menuitem"
              data-testid="permission-allow-always-global-item"
              onClick={() => {
                setMenuOpen(false);
                onAllowAlwaysGlobal();
              }}
              className="w-full flex items-start gap-2.5 px-[11px] py-[9px] text-left transition-colors duration-100 hover:bg-orion-gold/[0.06]"
            >
              <span className="w-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0">
                <span className="block text-[13px] text-orion-fg">Always allow everywhere</span>
                <span className="block text-[11px] text-orion-fg-muted mt-0.5">Applies across every project</span>
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  );

  // ---- Deny button (styling preserved per danger level) ----
  const denyButton = (
    <button
      key="deny"
      data-testid="permission-deny-button"
      onClick={onDeny}
      disabled={isDisabled}
      className={cn(
        buttonBase,
        isHighDanger
          ? 'bg-orion-fg text-white focus:ring-orion-fg/30 hover:bg-orion-fg/90'
          : 'border border-orion-border bg-transparent text-orion-fg focus:ring-orion-fg/20 hover:bg-orion-fg-muted/8',
        'disabled:opacity-50 disabled:cursor-not-allowed',
      )}
    >
      Deny <kbd className="text-[10px] opacity-60 ml-1.5 font-normal">Esc</kbd>
    </button>
  );

  // ---- Edit button (optional) ----
  const editButton =
    editable && onEdit ? (
      <button
        key="edit"
        data-testid="permission-edit-button"
        onClick={onEdit}
        disabled={isDisabled}
        className={cn(
          buttonBase,
          isHighDanger
            ? 'border border-orion-border bg-transparent text-orion-fg hover:bg-orion-fg-muted/10'
            : 'border border-orion-border bg-transparent text-orion-fg focus:ring-orion-fg/20 hover:bg-orion-fg-muted/8',
          'disabled:opacity-50 disabled:cursor-not-allowed',
        )}
      >
        Edit
      </button>
    ) : null;

  // Order preserved from the original danger-aware layout:
  //   High danger -> Deny first (safe default), Allow last
  //   Low/medium  -> Edit, Deny, Allow
  const buttons = isHighDanger
    ? [denyButton, editButton, allowSplit]
    : [editButton, denyButton, allowSplit];

  return (
    <div
      ref={rootRef}
      data-testid="permission-actions"
      tabIndex={0}
      className="flex items-center justify-end gap-2.5 px-4 py-3 border-t border-orion-border/40"
    >
      {buttons.filter(Boolean)}
    </div>
  );
}
