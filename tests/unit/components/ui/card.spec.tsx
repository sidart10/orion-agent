/**
 * Card Component Unit Tests
 *
 * Story 1.8: Card Component Hierarchy
 * Tests cover all acceptance criteria for card variants, sub-components,
 * and prop passthrough with Editorial Luxury styling.
 *
 * Test ID Convention: 1.8-UNIT-{SEQ}
 */

import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { createRef } from "react";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from "@/components/ui/card";

// =============================================================================
// 1.1 Variant Rendering Tests
// =============================================================================

describe("Card Variants", () => {
  it("1.8-UNIT-001: Default variant has border-orion-border", () => {
    const { container } = render(<Card>Content</Card>);
    const card = container.firstChild as HTMLElement;
    expect(card.className).toContain("border-orion-border");
  });

  it("1.8-UNIT-002: Default variant has bg-orion-surface", () => {
    const { container } = render(<Card>Content</Card>);
    const card = container.firstChild as HTMLElement;
    expect(card.className).toContain("bg-orion-surface");
  });

  it("1.8-UNIT-003: Interactive variant has cursor-pointer", () => {
    const { container } = render(<Card variant="interactive">Content</Card>);
    const card = container.firstChild as HTMLElement;
    expect(card.className).toContain("cursor-pointer");
  });

  it("1.8-UNIT-004: Interactive variant has hover:border-orion-fg-faint", () => {
    const { container } = render(<Card variant="interactive">Content</Card>);
    const card = container.firstChild as HTMLElement;
    expect(card.className).toContain("hover:border-orion-fg-faint");
  });

  it("1.8-UNIT-005: Interactive variant has hover:shadow-gold-hover", () => {
    const { container } = render(<Card variant="interactive">Content</Card>);
    const card = container.firstChild as HTMLElement;
    expect(card.className).toContain("hover:shadow-gold-hover");
  });

  it("1.8-UNIT-006: Danger variant has bg-orion-error/10", () => {
    const { container } = render(<Card variant="danger">Warning</Card>);
    const card = container.firstChild as HTMLElement;
    expect(card.className).toContain("bg-orion-error/10");
  });

  it("1.8-UNIT-007: Danger variant has border-orion-error", () => {
    const { container } = render(<Card variant="danger">Warning</Card>);
    const card = container.firstChild as HTMLElement;
    expect(card.className).toContain("border-orion-error");
  });

  it("1.8-UNIT-008: Muted variant has bg-orion-surface", () => {
    const { container } = render(<Card variant="muted">Muted</Card>);
    const card = container.firstChild as HTMLElement;
    expect(card.className).toContain("bg-orion-surface");
  });

  it("1.8-UNIT-009: Muted variant has border-orion-border", () => {
    const { container } = render(<Card variant="muted">Muted</Card>);
    const card = container.firstChild as HTMLElement;
    expect(card.className).toContain("border-orion-border");
  });
});

// =============================================================================
// 1.2 Editorial Luxury Styling Tests (Sharp Corners)
// =============================================================================

describe("Card Editorial Luxury Styling", () => {
  // 1.8-UNIT-010+ removed 2026-04-22: zero-radius is enforced globally via
  // `* { border-radius: 0 !important }` in design-system/styles/globals.css.
  // Primitives do NOT emit `rounded-none` and asserting the class is a false
  // positive per orion-component-standards.md Rule 4.

  it("1.8-UNIT-014: Card has transition with duration-100", () => {
    const { container } = render(<Card>Content</Card>);
    const card = container.firstChild as HTMLElement;
    expect(card.className).toContain("duration-100");
  });

  it("1.8-UNIT-015: Card has gold focus ring classes", () => {
    const { container } = render(<Card>Content</Card>);
    const card = container.firstChild as HTMLElement;
    expect(card.className).toContain("focus-visible:outline-orion-gold");
    expect(card.className).toContain("focus-visible:outline-2");
    expect(card.className).toContain("focus-visible:outline-offset-2");
  });
});

// =============================================================================
// 1.3 Prop Passthrough Tests
// =============================================================================

describe("Card Prop Passthrough", () => {
  it("1.8-UNIT-016: onClick handler fires on click", () => {
    const onClick = vi.fn();
    const { container } = render(<Card onClick={onClick}>Click me</Card>);
    fireEvent.click(container.firstChild as HTMLElement);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("1.8-UNIT-017: data-* attributes pass through to DOM", () => {
    const { container } = render(
      <Card data-testid="test-card" data-active="true">
        Content
      </Card>,
    );
    const card = container.firstChild as HTMLElement;
    expect(card).toHaveAttribute("data-testid", "test-card");
    expect(card).toHaveAttribute("data-active", "true");
  });

  it("1.8-UNIT-018: className merges with variant classes via cn()", () => {
    const { container } = render(
      <Card className="ml-7 max-w-[320px]">Content</Card>,
    );
    const card = container.firstChild as HTMLElement;
    expect(card.className).toContain("ml-7");
    expect(card.className).toContain("max-w-[320px]");
    expect(card.className).toContain("border-orion-border");
    expect(card.className).toContain("bg-orion-surface");
  });

  it("1.8-UNIT-019: role attribute passes through", () => {
    render(<Card role="alert">Alert</Card>);
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("1.8-UNIT-020: Card forwards ref correctly", () => {
    const ref = createRef<HTMLDivElement>();
    render(<Card ref={ref}>Ref Test</Card>);
    expect(ref.current).toBeInstanceOf(HTMLDivElement);
  });
});

// =============================================================================
// 1.4 Sub-component Tests
// =============================================================================

describe("Card Sub-components", () => {
  it("1.8-UNIT-021: CardHeader renders children", () => {
    const { container } = render(<CardHeader>Header Content</CardHeader>);
    expect(container.firstChild).toHaveTextContent("Header Content");
  });

  it("1.8-UNIT-022: CardHeader has p-4 padding", () => {
    const { container } = render(<CardHeader>Header</CardHeader>);
    const header = container.firstChild as HTMLElement;
    expect(header.className).toContain("p-4");
  });

  it("1.8-UNIT-023: CardTitle renders with font-semibold", () => {
    const { container } = render(<CardTitle>Title</CardTitle>);
    const title = container.firstChild as HTMLElement;
    expect(title).toHaveTextContent("Title");
    expect(title.className).toContain("font-semibold");
  });

  it("1.8-UNIT-024: CardTitle has tracking-tight", () => {
    const { container } = render(<CardTitle>Title</CardTitle>);
    const title = container.firstChild as HTMLElement;
    expect(title.className).toContain("tracking-tight");
  });

  it("1.8-UNIT-025: CardDescription has text-orion-fg-muted", () => {
    const { container } = render(<CardDescription>Desc</CardDescription>);
    const desc = container.firstChild as HTMLElement;
    expect(desc).toHaveTextContent("Desc");
    expect(desc.className).toContain("text-orion-fg-muted");
  });

  it("1.8-UNIT-026: CardContent renders children", () => {
    const { container } = render(<CardContent>Body</CardContent>);
    expect(container.firstChild).toHaveTextContent("Body");
  });

  it("1.8-UNIT-027: CardFooter renders children", () => {
    const { container } = render(<CardFooter>Footer</CardFooter>);
    expect(container.firstChild).toHaveTextContent("Footer");
  });

  it("1.8-UNIT-028: CardFooter has flex layout", () => {
    const { container } = render(<CardFooter>Footer</CardFooter>);
    const footer = container.firstChild as HTMLElement;
    expect(footer.className).toContain("flex");
    expect(footer.className).toContain("items-center");
  });

  it("1.8-UNIT-029: Full composition renders all sub-components", () => {
    render(
      <Card data-testid="composed-card">
        <CardHeader>
          <CardTitle>Test Title</CardTitle>
          <CardDescription>Test Description</CardDescription>
        </CardHeader>
        <CardContent>Test Content</CardContent>
        <CardFooter>Test Footer</CardFooter>
      </Card>,
    );
    const card = screen.getByTestId("composed-card");
    expect(card).toHaveTextContent("Test Title");
    expect(card).toHaveTextContent("Test Description");
    expect(card).toHaveTextContent("Test Content");
    expect(card).toHaveTextContent("Test Footer");
  });
});

// =============================================================================
// 1.5 DisplayName Tests
// =============================================================================

describe("Card DisplayNames", () => {
  it("Card has displayName", () => {
    expect(Card.displayName).toBe("Card");
  });

  it("CardHeader has displayName", () => {
    expect(CardHeader.displayName).toBe("CardHeader");
  });

  it("CardTitle has displayName", () => {
    expect(CardTitle.displayName).toBe("CardTitle");
  });

  it("CardContent has displayName", () => {
    expect(CardContent.displayName).toBe("CardContent");
  });

  it("CardFooter has displayName", () => {
    expect(CardFooter.displayName).toBe("CardFooter");
  });
});
