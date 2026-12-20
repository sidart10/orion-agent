/**
 * Icon Component - Orion Design System
 *
 * Story 1.20: Icon System
 *
 * Wrapper component for Lucide icons providing consistent sizing and coloring
 * across the application. Uses design system color tokens.
 *
 * @example
 * // Default icon (md size, default color)
 * <Icon icon={Home} />
 *
 * @example
 * // Small muted icon
 * <Icon icon={Settings} size="sm" color="muted" />
 *
 * @example
 * // Large active (gold) icon
 * <Icon icon={Star} size="lg" color="active" />
 *
 * @example
 * // Accessible icon with label (non-decorative)
 * <Icon icon={AlertCircle} aria-hidden={false} aria-label="Warning" />
 *
 * @example
 * // Custom className override
 * <Icon icon={Bell} className="animate-pulse" />
 */

import { type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Size mapping for consistent icon dimensions
 *
 * DESIGN.md §9 canonical size (additive):
 * - default: 14px - Body-aligned icon per DESIGN.md §9
 *
 * Legacy sizes retained for back-compat (consumers may keep using these):
 * - xs: 12px - Very compact UI elements
 * - sm: 16px - Inline text icons
 * - md: 20px - Balanced size for most uses
 * - lg: 24px - Prominent icons, navigation
 *
 * Prefer `default` (14) for new code; xs/sm/md/lg preserved for existing
 * consumers per parity-matrix IMPL-004 guidance.
 */
const sizes = {
  xs: 12,
  sm: 16,
  default: 14,
  md: 20,
  lg: 24,
} as const;

/**
 * Color mapping using design system tokens
 * - default: Standard foreground color (text-orion-fg)
 * - muted: Subdued foreground for secondary elements (text-orion-fg-muted)
 * - active: Gold accent color for active/selected state
 * - disabled: Faint foreground for disabled elements (text-orion-fg-faint)
 */
const colors = {
  default: "text-orion-fg",
  muted: "text-orion-fg-muted",
  active: "text-orion-gold",
  disabled: "text-orion-fg-faint",
} as const;

/**
 * Icon component props
 */
export interface IconProps {
  /**
   * The Lucide icon component to render
   */
  icon: LucideIcon;

  /**
   * Size variant for the icon
   * @default 'md'
   */
  size?: keyof typeof sizes;

  /**
   * Color variant using design system tokens
   * @default 'default'
   */
  color?: keyof typeof colors;

  /**
   * Additional CSS classes to merge with defaults
   */
  className?: string;

  /**
   * Whether the icon is decorative (hidden from screen readers)
   * Set to false for icons that convey meaning
   * @default true
   */
  "aria-hidden"?: boolean;

  /**
   * Accessible label for non-decorative icons
   * Required when aria-hidden is false
   */
  "aria-label"?: string;

  /**
   * Additional HTML attributes passed to the SVG element
   */
  [key: string]: unknown;
}

/**
 * Icon component wrapper for Lucide icons
 *
 * Provides consistent sizing and coloring using the Orion design system tokens.
 * All icons are aria-hidden by default (decorative), set aria-hidden={false}
 * and provide aria-label for icons that convey meaning.
 *
 * Implements Story 1.20 acceptance criteria:
 * - Consistent sizing: xs (12px), sm (16px), md (20px), lg (24px)
 * - Color variants: default, muted, active, disabled
 * - Proper accessibility defaults (aria-hidden for decorative icons)
 */
export function Icon({
  icon: IconComponent,
  size = "md",
  color = "default",
  className,
  "aria-hidden": ariaHidden = true,
  ...props
}: IconProps) {
  // DESIGN.md §9: 1.5 stroke width is the Orion icon default.
  // Consumers override by passing `strokeWidth` as a prop (spread last wins).
  return (
    <IconComponent
      size={sizes[size]}
      strokeWidth={1.5}
      className={cn(colors[color], className)}
      aria-hidden={ariaHidden}
      {...props}
    />
  );
}
