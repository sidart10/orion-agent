/**
 * Card Component - Orion Design System
 *
 * Customized shadcn/ui Card with Orion Editorial Luxury styling.
 * Uses class-variance-authority for variant management.
 *
 * @example
 * // Default card
 * <Card><CardContent>Content</CardContent></Card>
 *
 * @example
 * // Interactive (clickable) card
 * <Card variant="interactive" onClick={handleClick}>...</Card>
 *
 * @example
 * // Danger card (alerts)
 * <Card variant="danger" role="alert">Warning!</Card>
 *
 * @example
 * // Muted card (tool details) — use without CardContent to avoid extra nesting
 * <Card variant="muted" className="p-3">Flat content</Card>
 */

import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

/**
 * Card variants using class-variance-authority
 *
 * Base: sharp corners (Editorial Luxury), border, 100ms transition
 * Variants:
 * - default: Standard container
 * - interactive: Clickable with hover effects + gold shadow
 * - danger: Error/warning state
 * - muted: De-emphasized background (tool details)
 */
const cardVariants = cva(
  [
    "border transition-all duration-100",
    "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orion-gold",
  ].join(" "),
  {
    variants: {
      variant: {
        default: "border-orion-border bg-orion-surface text-orion-fg",
        elevated: [
          "border-orion-border bg-orion-surface text-orion-fg",
          "shadow-gold-hover",
        ].join(" "),
        interactive: [
          "border-orion-border bg-orion-surface text-orion-fg",
          "cursor-pointer",
          "hover:border-orion-fg-faint hover:shadow-gold-hover",
          // Interactive cards opt into the 8px radius (CANONICAL §11 .cat-card).
          // Needs the .rounded-card carve-out because global radius:0 ignores rounded-*.
          "rounded-card",
        ].join(" "),
        danger: "bg-orion-error/10 border-orion-error text-orion-fg",
        muted: "bg-orion-surface border-orion-border text-orion-fg",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

export interface CardProps
  extends
    React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof cardVariants> {}

const Card = React.forwardRef<HTMLDivElement, CardProps>(
  ({ className, variant, ...props }, ref) => (
    <div
      ref={ref}
      className={cn(cardVariants({ variant }), className)}
      {...props}
    />
  ),
);
Card.displayName = "Card";

const CardHeader = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    className={cn("flex flex-col space-y-1.5 p-4", className)}
    {...props}
  />
));
CardHeader.displayName = "CardHeader";

const CardTitle = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    className={cn("font-semibold leading-none tracking-tight", className)}
    {...props}
  />
));
CardTitle.displayName = "CardTitle";

const CardDescription = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    className={cn("text-orion-sm text-orion-fg-muted", className)}
    {...props}
  />
));
CardDescription.displayName = "CardDescription";

const CardContent = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div ref={ref} className={cn("p-4 pt-0", className)} {...props} />
));
CardContent.displayName = "CardContent";

const CardFooter = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    className={cn("flex items-center p-4 pt-0", className)}
    {...props}
  />
));
CardFooter.displayName = "CardFooter";

export {
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardDescription,
  CardContent,
  cardVariants,
};
