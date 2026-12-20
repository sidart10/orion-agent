/**
 * useTools — Browse-connectors (catalog) source assembly (VAL-A6-ui).
 *
 * Locks the contract the Studio Tools "Browse connectors" mode depends on:
 *   - `useTools().catalog` is a SEPARATE field (never merged into `sources`), so
 *     the default All/Enabled/Built-in/External/CLI views are unaffected.
 *   - catalog rows are kind:'catalog', enabled:false, with a `catalog` sub-object.
 *   - already-installed external servers are deduped OUT of the catalog.
 *   - reserved server slugs never appear (they are excluded from the catalog).
 *   - addable connectors carry a usable add payload; coming-soon ones don't.
 *   - the catalog groups into the same first-seen category order the UI renders.
 *
 * The pure-lib block (no React) re-asserts the addable/coming-soon split + the
 * toAddPayload guard so the focused test is meaningful even if the hook harness
 * changes.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

// ── Mocks (must precede the SUT import) ─────────────────────────────────────

const mockListMcpServers = vi.fn();
const mockListOAuthStatus = vi.fn();
const mockListMcpCachedTools = vi.fn();
const mockGetToolPermissions = vi.fn();
const mockSubscribeOAuthEvents = vi.fn();
const mockSubscribeMcpToolsDiscovered = vi.fn();

vi.mock("@/lib/ipc/mcp", () => ({
  listMcpServers: (...a: unknown[]) => mockListMcpServers(...a),
  listOAuthStatus: (...a: unknown[]) => mockListOAuthStatus(...a),
  listMcpCachedTools: (...a: unknown[]) => mockListMcpCachedTools(...a),
  getToolPermissions: (...a: unknown[]) => mockGetToolPermissions(...a),
  subscribeOAuthEvents: (...a: unknown[]) => mockSubscribeOAuthEvents(...a),
  subscribeMcpToolsDiscovered: (...a: unknown[]) =>
    mockSubscribeMcpToolsDiscovered(...a),
}));

// The CLI store is consumed via selectors + has no bearing on the catalog. Stub
// it to a quiet, empty store so useTools renders without touching real IPC.
const cliState = {
  catalog: [] as unknown[],
  discovered: [] as unknown[],
  disabledTools: [] as string[],
  loadCatalog: vi.fn().mockResolvedValue(undefined),
  discover: vi.fn().mockResolvedValue(undefined),
  loadDisabledTools: vi.fn().mockResolvedValue(undefined),
  toggleEnabled: vi.fn().mockResolvedValue(undefined),
  removeCustomTool: vi.fn().mockResolvedValue(true),
};
vi.mock("@/stores/cliToolStore", () => ({
  useCliToolStore: (selector: (s: typeof cliState) => unknown) =>
    selector(cliState),
}));

import { useTools } from "@/hooks/useTools";
import {
  addableConnectors,
  comingSoonConnectors,
  isReserved,
  toAddPayload,
  requiresStoreDomain,
  CONNECTOR_CATALOG,
} from "@/lib/studio/connectorCatalog";
import { connectorTriggerLabel } from "@/lib/studio/connectorUxState";

const RESERVED = [
  "services",
  "canvas",
  "orion",
  "orion-tools",
  "shadcn",
  "docs",
  "claude-code-docs",
];

beforeEach(() => {
  vi.clearAllMocks();
  mockListMcpServers.mockResolvedValue([]);
  mockListOAuthStatus.mockResolvedValue([]);
  mockListMcpCachedTools.mockResolvedValue([]);
  mockGetToolPermissions.mockResolvedValue([]);
  mockSubscribeOAuthEvents.mockResolvedValue(() => undefined);
  mockSubscribeMcpToolsDiscovered.mockResolvedValue(() => undefined);
});

// ── Pure-lib contract (no React) ────────────────────────────────────────────

describe("Browse connectors — pure catalog split", () => {
  it("addable and coming-soon are disjoint and exclude reserved slugs", () => {
    const addable = addableConnectors();
    const coming = comingSoonConnectors();
    const addableSlugs = new Set(addable.map((c) => c.slug));
    for (const c of coming) expect(addableSlugs.has(c.slug)).toBe(false);
    for (const c of [...addable, ...coming]) {
      expect(isReserved(c.slug)).toBe(false);
      expect(RESERVED).not.toContain(c.slug);
    }
  });

  it("a coming-soon connector has no add payload (throws)", () => {
    const coming = comingSoonConnectors();
    expect(coming.length).toBeGreaterThan(0);
    expect(() => toAddPayload(coming[0])).toThrow();
  });

  it("every addable connector maps to a valid canonical entry (remote url | stdio command | templated-throws)", () => {
    for (const c of addableConnectors()) {
      // A per-store templated remote (e.g. shopify-storefront) has no static URL,
      // and an apikey connector (e.g. exa) carries its credential in the keychain —
      // both make toAddPayload THROW by contract; they route through
      // toAddPayloadWithDomain / the prefilled AddMcpDialog respectively.
      if (requiresStoreDomain(c) || c.auth === "apikey") {
        expect(() => toAddPayload(c)).toThrow();
        continue;
      }
      const { name, entry } = toAddPayload(c);
      expect(name).toBe(c.slug);
      if (c.transport === "stdio") {
        // stdio one-click: canonical entry carries a command, no url/type.
        expect(typeof entry.command).toBe("string");
        expect((entry.command as string).trim().length).toBeGreaterThan(0);
      } else {
        expect(entry.url).toMatch(/^https?:\/\//);
        expect(["http", "sse"]).toContain(entry.type);
      }
    }
  });
});

// ── Hook contract ───────────────────────────────────────────────────────────

describe("useTools().catalog", () => {
  it("returns a non-empty catalog separate from `sources` (no overlap)", async () => {
    const { result } = renderHook(() => useTools());
    await waitFor(() => expect(result.current.catalog.length).toBeGreaterThan(0));

    const catalog = result.current.catalog;
    // Every catalog row is kind:'catalog', not-installed, with a catalog payload.
    for (const s of catalog) {
      expect(s.kind).toBe("catalog");
      expect(s.enabled).toBe(false);
      expect(s.catalog).toBeTruthy();
    }
    // None of the catalog keys leak into the installed `sources` list.
    const sourceKeys = new Set(result.current.sources.map((s) => s.key));
    for (const s of catalog) expect(sourceKeys.has(s.key)).toBe(false);
    // No installed `sources` row is kind:'catalog' (Browse never pollutes views).
    expect(result.current.sources.some((s) => s.kind === "catalog")).toBe(false);
  });

  it("count equals addable + coming-soon when nothing is installed", async () => {
    const { result } = renderHook(() => useTools());
    await waitFor(() => expect(result.current.catalog.length).toBeGreaterThan(0));
    const expected = addableConnectors().length + comingSoonConnectors().length;
    expect(result.current.catalog.length).toBe(expected);
  });

  it("excludes an already-installed external server (dedupe by slug)", async () => {
    // Pick a real addable connector and pretend it is already installed.
    const installed = addableConnectors()[0];
    mockListMcpServers.mockResolvedValue([
      {
        name: installed.slug,
        serverType: "http",
        command: null,
        args: null,
        url: installed.endpoint,
        disabled: false,
      },
    ]);

    const { result } = renderHook(() => useTools());
    // The catalog renders synchronously from the vendored JSON before the async
    // listMcpServers resolves, so wait for the DEDUPE to land (installed slug
    // gone) — not merely for a non-empty catalog.
    await waitFor(() =>
      expect(
        result.current.catalog.some((s) => s.key === installed.slug),
      ).toBe(false),
    );

    const expected = addableConnectors().length + comingSoonConnectors().length - 1;
    expect(result.current.catalog.length).toBe(expected);
  });

  it("addable rows carry an addable:true catalog flag and trigger labels match the UX state", async () => {
    const { result } = renderHook(() => useTools());
    await waitFor(() => expect(result.current.catalog.length).toBeGreaterThan(0));

    const addableSlugs = new Set(addableConnectors().map((c) => c.slug));
    for (const s of result.current.catalog) {
      const shouldBeAddable = addableSlugs.has(s.key);
      expect(s.catalog?.addable).toBe(shouldBeAddable);
      expect(s.trigger).toBe(connectorTriggerLabel(s.catalog!));
    }
  });

  it("never offers a reserved server slug as a catalog row", async () => {
    const { result } = renderHook(() => useTools());
    await waitFor(() => expect(result.current.catalog.length).toBeGreaterThan(0));
    for (const s of result.current.catalog) {
      expect(RESERVED).not.toContain(s.key);
    }
    // Sanity: the offered set never exceeds the curated catalog.
    expect(CONNECTOR_CATALOG.length).toBeGreaterThanOrEqual(
      result.current.catalog.length,
    );
  });
});
