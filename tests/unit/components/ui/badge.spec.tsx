/**
 * Badge Component Unit Tests
 *
 * Story 1.9: Badge Component Hierarchy
 * Tests cover all Badge variants, sizes, and Editorial Luxury styling.
 *
 * Test ID Convention: 1.9-UNIT-{SEQ}
 */

import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { Badge } from "@/components/ui/badge";

// =============================================================================
// 1.1 Variant Rendering Tests
// =============================================================================

describe("Badge Variants", () => {
  it("1.9-UNIT-001: Default variant has bg-orion-badge", () => {
    const { container } = render(<Badge>Label</Badge>);
    const badge = container.firstChild as HTMLElement;
    expect(badge.className).toContain("bg-orion-badge");
  });

  it("1.9-UNIT-002: Default variant has text-orion-fg", () => {
    const { container } = render(<Badge>Label</Badge>);
    const badge = container.firstChild as HTMLElement;
    expect(badge.className).toContain("text-orion-fg");
  });

  it("1.9-UNIT-003: Gold variant has bg-orion-gold/20", () => {
    const { container } = render(<Badge variant="gold">Premium</Badge>);
    const badge = container.firstChild as HTMLElement;
    expect(badge.className).toContain("bg-orion-gold/20");
  });

  it("1.9-UNIT-004: Gold variant has text-orion-gold", () => {
    const { container } = render(<Badge variant="gold">Premium</Badge>);
    const badge = container.firstChild as HTMLElement;
    expect(badge.className).toContain("text-orion-gold");
  });

  it("1.9-UNIT-005: Info variant has bg-orion-info/20", () => {
    const { container } = render(<Badge variant="info">Info</Badge>);
    const badge = container.firstChild as HTMLElement;
    expect(badge.className).toContain("bg-orion-info/20");
  });

  it("1.9-UNIT-006: Info variant has text-orion-info", () => {
    const { container } = render(<Badge variant="info">Info</Badge>);
    const badge = container.firstChild as HTMLElement;
    expect(badge.className).toContain("text-orion-info");
  });

  it("1.9-UNIT-007: Error variant has bg-orion-error/20", () => {
    const { container } = render(<Badge variant="error">Error</Badge>);
    const badge = container.firstChild as HTMLElement;
    expect(badge.className).toContain("bg-orion-error/20");
  });

  it("1.9-UNIT-008: Error variant has text-orion-error", () => {
    const { container } = render(<Badge variant="error">Error</Badge>);
    const badge = container.firstChild as HTMLElement;
    expect(badge.className).toContain("text-orion-error");
  });

  it("1.9-UNIT-009: Success variant has bg-orion-success/20", () => {
    const { container } = render(<Badge variant="success">OK</Badge>);
    const badge = container.firstChild as HTMLElement;
    expect(badge.className).toContain("bg-orion-success/20");
  });

  it("1.9-UNIT-010: Success variant has text-orion-success", () => {
    const { container } = render(<Badge variant="success">OK</Badge>);
    const badge = container.firstChild as HTMLElement;
    expect(badge.className).toContain("text-orion-success");
  });

  it("1.9-UNIT-011: Muted variant has bg-orion-surface", () => {
    const { container } = render(<Badge variant="muted">Muted</Badge>);
    const badge = container.firstChild as HTMLElement;
    expect(badge.className).toContain("bg-orion-surface");
  });

  it("1.9-UNIT-012: Muted variant has text-orion-fg-muted", () => {
    const { container } = render(<Badge variant="muted">Muted</Badge>);
    const badge = container.firstChild as HTMLElement;
    expect(badge.className).toContain("text-orion-fg-muted");
  });

  it("1.9-UNIT-013: Outline variant has border-orion-border", () => {
    const { container } = render(<Badge variant="outline">Outline</Badge>);
    const badge = container.firstChild as HTMLElement;
    expect(badge.className).toContain("border-orion-border");
  });
});

// =============================================================================
// 1.2 Size Tests
// =============================================================================

describe("Badge Sizes", () => {
  it("1.9-UNIT-014: Default size uses text-orion-xs", () => {
    const { container } = render(<Badge>Default</Badge>);
    const badge = container.firstChild as HTMLElement;
    expect(badge.className).toContain("text-orion-xs");
  });

  it("1.9-UNIT-015: Default size has px-2.5 padding", () => {
    const { container } = render(<Badge>Default</Badge>);
    const badge = container.firstChild as HTMLElement;
    expect(badge.className).toContain("px-2.5");
  });

  it("1.9-UNIT-016: Small size uses text-orion-2xs", () => {
    const { container } = render(<Badge size="sm">Small</Badge>);
    const badge = container.firstChild as HTMLElement;
    expect(badge.className).toContain("text-orion-2xs");
  });

  it("1.9-UNIT-017: Small size has px-1.5 padding", () => {
    const { container } = render(<Badge size="sm">Small</Badge>);
    const badge = container.firstChild as HTMLElement;
    expect(badge.className).toContain("px-1.5");
  });
});

// =============================================================================
// 1.3 Editorial Luxury Styling Tests
// =============================================================================

describe("Badge Editorial Luxury Styling", () => {
  // 1.9-UNIT-018 removed 2026-04-22: zero-radius is enforced globally via
  // `* { border-radius: 0 !important }` in design-system/styles/globals.css.
  // Primitives do NOT emit `rounded-none` and asserting the class is a false
  // positive per orion-component-standards.md Rule 4.

  it("1.9-UNIT-019: Badges have font-semibold weight", () => {
    const { container } = render(<Badge>Label</Badge>);
    const badge = container.firstChild as HTMLElement;
    expect(badge.className).toContain("font-semibold");
  });

  it("1.9-UNIT-020: Badges have gold focus ring", () => {
    const { container } = render(<Badge>Label</Badge>);
    const badge = container.firstChild as HTMLElement;
    expect(badge.className).toContain("focus-visible:outline-orion-gold");
  });

  it("1.9-UNIT-021: Badges have 100ms transition", () => {
    const { container } = render(<Badge>Label</Badge>);
    const badge = container.firstChild as HTMLElement;
    expect(badge.className).toContain("duration-100");
  });
});

// =============================================================================
// 1.4 Prop Passthrough Tests
// =============================================================================

describe("Badge Prop Passthrough", () => {
  it("1.9-UNIT-022: className passthrough merges with variant classes", () => {
    const { container } = render(<Badge className="font-bold">Styled</Badge>);
    const badge = container.firstChild as HTMLElement;
    expect(badge.className).toContain("font-bold");
    // Also has variant classes
    expect(badge.className).toContain("bg-orion-badge");
  });

  it("1.9-UNIT-023: Renders children text", () => {
    const { container } = render(<Badge>42</Badge>);
    expect(container.firstChild).toHaveTextContent("42");
  });

  it("1.9-UNIT-024: data-* attributes pass through", () => {
    const { container } = render(
      <Badge data-testid="my-badge" data-type="info">
        Info
      </Badge>,
    );
    const badge = container.firstChild as HTMLElement;
    expect(badge).toHaveAttribute("data-testid", "my-badge");
    expect(badge).toHaveAttribute("data-type", "info");
  });
});
