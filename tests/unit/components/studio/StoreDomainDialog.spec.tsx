/**
 * Tests for StoreDomainDialog (Phase 4 — per-store templated connector Add).
 *
 * Locks: the dialog resolves the user's store domain against the connector's
 * endpointTemplate and writes the canonical { type, url } entry via the shared
 * addMcpServerEntry data layer (no auth marker — Storefront MCP is public), and
 * gates Add on a valid domain.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mockAddMcpServerEntry = vi.fn();
vi.mock("@/lib/ipc/mcp", () => ({
  addMcpServerEntry: (...args: unknown[]) => mockAddMcpServerEntry(...args),
}));

import { StoreDomainDialog } from "@/components/studio/StoreDomainDialog";
import { CONNECTOR_CATALOG } from "@/lib/studio/connectorCatalog";

const storefront = CONNECTOR_CATALOG.find((c) => c.slug === "shopify-storefront")!;

describe("StoreDomainDialog", () => {
  const onOpenChange = vi.fn();
  const onAdded = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mockAddMcpServerEntry.mockResolvedValue(undefined);
  });

  function renderDialog() {
    return render(
      <StoreDomainDialog
        entry={storefront}
        onOpenChange={onOpenChange}
        onAdded={onAdded}
      />,
    );
  }

  it("does not render when entry is null", () => {
    render(
      <StoreDomainDialog entry={null} onOpenChange={onOpenChange} onAdded={onAdded} />,
    );
    expect(screen.queryByText(/Add Shopify Storefront/)).not.toBeInTheDocument();
  });

  it("renders the title from the entry name and a domain field", () => {
    renderDialog();
    expect(screen.getByText("Add Shopify Storefront")).toBeInTheDocument();
    expect(screen.getByLabelText("Store domain")).toBeInTheDocument();
  });

  it("disables Add until a valid domain is entered", async () => {
    const user = userEvent.setup();
    renderDialog();
    const add = screen.getByRole("button", { name: "Add" });
    expect(add).toBeDisabled();
    await user.type(screen.getByLabelText("Store domain"), "my-store");
    expect(screen.getByRole("button", { name: "Add" })).toBeEnabled();
  });

  it("previews the resolved endpoint URL as the user types", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.type(screen.getByLabelText("Store domain"), "my-store");
    expect(
      screen.getByText("https://my-store.myshopify.com/api/mcp"),
    ).toBeInTheDocument();
  });

  it("writes the resolved { type, url } entry (no auth marker) and calls onAdded", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.type(screen.getByLabelText("Store domain"), "acme.myshopify.com");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() =>
      expect(mockAddMcpServerEntry).toHaveBeenCalledWith("shopify-storefront", {
        type: "http",
        url: "https://acme.myshopify.com/api/mcp",
      }),
    );
    await waitFor(() =>
      expect(onAdded).toHaveBeenCalledWith("shopify-storefront"),
    );
  });
});
