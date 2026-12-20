"use client";

import { type ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface SegmentedControlOption<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
}

export interface SegmentedControlProps<T extends string> extends Omit<
  React.ComponentPropsWithoutRef<"div">,
  "onChange"
> {
  value: T;
  onChange: (value: T) => void;
  options: SegmentedControlOption<T>[];
  size?: "sm" | "md";
}

export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  size = "sm",
  className,
  ...rest
}: SegmentedControlProps<T>) {
  const handleKeyDown = (e: React.KeyboardEvent, idx: number) => {
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      const next = (idx + 1) % options.length;
      onChange(options[next].value);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault();
      const prev = (idx - 1 + options.length) % options.length;
      onChange(options[prev].value);
    }
  };

  return (
    <div
      role="radiogroup"
      {...rest}
      className={cn(
        "inline-flex items-center border border-orion-border bg-orion-bg-secondary",
        size === "sm" ? "h-8 text-xs" : "h-10 text-sm",
        className,
      )}
    >
      {options.map((opt, idx) => {
        const isActive = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={isActive}
            tabIndex={isActive ? 0 : -1}
            onClick={() => onChange(opt.value)}
            onKeyDown={(e) => handleKeyDown(e, idx)}
            className={cn(
              "inline-flex items-center justify-center gap-1.5 px-3 transition-colors",
              "focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-[-2px]",
              size === "sm" ? "h-full min-w-[44px]" : "h-full min-w-[44px]",
              isActive
                ? "bg-orion-bg-tertiary text-orion-fg font-semibold"
                : "text-orion-fg-muted hover:text-orion-fg",
            )}
          >
            {opt.icon}
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
