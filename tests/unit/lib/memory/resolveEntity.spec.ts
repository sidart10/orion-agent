/**
 * resolveEntity() tests (ISS-20260419-017 T2).
 *
 * Validates prefix dispatch, cache behaviour, and mutation invalidation.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock PARA query modules
vi.mock("@/lib/para/queries/projects", () => ({
  getProjectById: vi.fn(),
}));
vi.mock("@/lib/para/queries/areas", () => ({
  getAreaById: vi.fn(),
}));
vi.mock("@/lib/para/queries/resources", () => ({
  getResourceById: vi.fn(),
}));
vi.mock("@/lib/para/queries/contacts", () => ({
  getContactById: vi.fn(),
}));

import { getProjectById } from "@/lib/para/queries/projects";
import { getAreaById } from "@/lib/para/queries/areas";
import { getResourceById } from "@/lib/para/queries/resources";
import { getContactById } from "@/lib/para/queries/contacts";

const mockProject = (name: string) => ({ id: "x", name }) as any;
const mockArea = (name: string) => ({ id: "x", name }) as any;
const mockResource = (name: string) => ({ id: "x", name }) as any;
const mockContact = (name: string) => ({ id: "x", name }) as any;

describe("resolveEntity (ISS-20260419-017)", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { clearEntityCache } = await import("@/lib/memory/resolveEntity");
    clearEntityCache();
  });

  it("dispatches project prefix to getProjectById", async () => {
    (getProjectById as any).mockResolvedValue(mockProject("Acme Q3 Launch"));
    const { resolveEntity } = await import("@/lib/memory/resolveEntity");

    const result = await resolveEntity("project:acme-q3");
    expect(getProjectById).toHaveBeenCalledWith("acme-q3");
    expect(result).toEqual({
      id: "project:acme-q3",
      name: "Acme Q3 Launch",
      paraType: "project",
      route: "project://acme-q3",
    });
  });

  it("dispatches area prefix to getAreaById", async () => {
    (getAreaById as any).mockResolvedValue(mockArea("Client Work — Acme"));
    const { resolveEntity } = await import("@/lib/memory/resolveEntity");

    const result = await resolveEntity("area:client-work-acme");
    expect(getAreaById).toHaveBeenCalledWith("client-work-acme");
    expect(result?.paraType).toBe("area");
    expect(result?.name).toBe("Client Work — Acme");
  });

  it("dispatches resource prefix to getResourceById", async () => {
    (getResourceById as any).mockResolvedValue(
      mockResource("Editorial Layout Patterns"),
    );
    const { resolveEntity } = await import("@/lib/memory/resolveEntity");

    const result = await resolveEntity("resource:uuid-123");
    expect(getResourceById).toHaveBeenCalledWith("uuid-123");
    expect(result?.paraType).toBe("resource");
    expect(result?.name).toBe("Editorial Layout Patterns");
  });

  it("dispatches contact prefix to getContactById", async () => {
    (getContactById as any).mockResolvedValue(mockContact("Priya Sharma"));
    const { resolveEntity } = await import("@/lib/memory/resolveEntity");

    const result = await resolveEntity("contact:priya-sharma");
    expect(getContactById).toHaveBeenCalledWith("priya-sharma");
    expect(result?.paraType).toBe("contact");
    expect(result?.name).toBe("Priya Sharma");
  });

  it("returns null for unknown prefix", async () => {
    const { resolveEntity } = await import("@/lib/memory/resolveEntity");

    const result = await resolveEntity("foobar:xyz");
    expect(result).toBeNull();
    expect(getProjectById).not.toHaveBeenCalled();
    expect(getAreaById).not.toHaveBeenCalled();
  });

  it("returns null when underlying query returns null", async () => {
    (getProjectById as any).mockResolvedValue(null);
    const { resolveEntity } = await import("@/lib/memory/resolveEntity");

    const result = await resolveEntity("project:missing");
    expect(result).toBeNull();
  });

  it("returns null when prefix has no colon separator", async () => {
    const { resolveEntity } = await import("@/lib/memory/resolveEntity");
    expect(await resolveEntity("no-prefix-id")).toBeNull();
    expect(await resolveEntity("")).toBeNull();
  });

  it("returns null when the underlying query throws", async () => {
    (getProjectById as any).mockRejectedValue(new Error("db locked"));
    const { resolveEntity } = await import("@/lib/memory/resolveEntity");

    const result = await resolveEntity("project:boom");
    expect(result).toBeNull();
  });

  it("archive prefix falls back to project then area lookup", async () => {
    (getProjectById as any).mockResolvedValue(null);
    (getAreaById as any).mockResolvedValue(mockArea("Archived Area"));
    const { resolveEntity } = await import("@/lib/memory/resolveEntity");

    const result = await resolveEntity("archive:old-thing");
    expect(getProjectById).toHaveBeenCalledWith("old-thing");
    expect(getAreaById).toHaveBeenCalledWith("old-thing");
    expect(result?.paraType).toBe("archive");
    expect(result?.name).toBe("Archived Area");
  });

  it("caches resolved entity — second call hits cache, no duplicate query", async () => {
    (getProjectById as any).mockResolvedValue(mockProject("Cached Project"));
    const { resolveEntity } = await import("@/lib/memory/resolveEntity");

    await resolveEntity("project:cached");
    await resolveEntity("project:cached");
    expect(getProjectById).toHaveBeenCalledTimes(1);
  });

  it("caches null resolutions — second call hits cache", async () => {
    const { resolveEntity } = await import("@/lib/memory/resolveEntity");

    await resolveEntity("unknown:xyz");
    await resolveEntity("unknown:xyz");
    expect(getProjectById).not.toHaveBeenCalled();
  });

  it("clearEntityCache() invalidates memoized entries", async () => {
    (getProjectById as any).mockResolvedValue(mockProject("P1"));
    const { resolveEntity, clearEntityCache } =
      await import("@/lib/memory/resolveEntity");

    await resolveEntity("project:p1");
    clearEntityCache();
    await resolveEntity("project:p1");
    expect(getProjectById).toHaveBeenCalledTimes(2);
  });

  it("invalidates cache when orion:para-mutation fires", async () => {
    (getProjectById as any).mockResolvedValue(mockProject("P2"));
    const { resolveEntity } = await import("@/lib/memory/resolveEntity");

    await resolveEntity("project:p2");
    window.dispatchEvent(new CustomEvent("orion:para-mutation"));
    await resolveEntity("project:p2");
    expect(getProjectById).toHaveBeenCalledTimes(2);
  });
});
