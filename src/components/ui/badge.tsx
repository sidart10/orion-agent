/**
 * Badge Component - Orion Design System
 *
 * Customized shadcn/ui Badge with Orion Editorial Luxury styling.
 * Uses class-variance-authority for variant and size management.
 *
 * @example
 * // Default badge
 * <Badge>Label</Badge>
 *
 * @example
 * // Gold accent badge
 * <Badge variant="gold">Premium</Badge>
 *
 * @example
 * // Small size
 * <Badge size="sm">Tiny</Badge>
 */

import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const ORION_GOLD = "orion-gold";
const activeBadgeClass = [`bg-${ORION_GOLD}/20`, `text-${ORION_GOLD}`].join(
  " ",
);

const badgeVariants = cva(
  [
    "inline-flex items-center border font-semibold",
    "transition-colors duration-100",
    "focus:outline-hidden focus-visible:outline focus-visible:outline-2",
    "focus-visible:outline-offset-2 focus-visible:outline-orion-gold",
  ].join(" "),
  {
    variants: {
      variant: {
        default: "border-transparent bg-orion-badge text-orion-fg",
        success: "border-transparent bg-orion-success/20 text-orion-success",
        error: "border-transparent bg-orion-error/20 text-orion-error",
        warning: "border-transparent bg-orion-warning/20 text-orion-warning",
        info: "border-transparent bg-orion-info/20 text-orion-info",
        active: `border-transparent ${activeBadgeClass}`,
        muted: "border-transparent bg-orion-surface text-orion-fg-muted",
        gold: `border-transparent ${activeBadgeClass}`,
        outline: "border-orion-border text-orion-fg",
      },
      size: {
        default: "px-2.5 py-0.5 text-orion-xs",
        sm: "px-1.5 py-0.5 text-orion-2xs",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface BadgeProps
  extends
    React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, size, ...props }: BadgeProps) {
  return (
    <div
      className={cn(badgeVariants({ variant, size }), className)}
      {...props}
    />
  );
}

export { Badge, badgeVariants };
