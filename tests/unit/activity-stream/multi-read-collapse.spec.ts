/**
 * multi-read-collapse selector tests — IMPL-W2-08
 */

import { describe, test, expect } from "vitest";
import {
  collapseMultiReads,
  COLLAPSE_THRESHOLD,
  type CollapsedToolGroupItem,
} from "@/lib/activity-stream/multi-read-collapse";
import type {
  ActivityItem,
  ToolItem,
  TextItem,
} from "@/components/chat/activity-types";

function mkTool(
  name: string,
  id: string,
  overrides: Partial<ToolItem> = {},
): ToolItem {
  return {
    id,
    type: "tool",
    timestamp: Date.now(),
    name,
    status: "complete",
    ...overrides,
  };
}

function mkText(id: string, content = "ok"): TextItem {
  return { id, type: "text", timestamp: Date.now(), content };
}

describe("collapseMultiReads", () => {
  test("empty stream returns empty array", () => {
    expect(collapseMultiReads([])).toEqual([]);
  });

  test("fewer than threshold Reads pass through unchanged", () => {
    const items: ActivityItem[] = Array.from(
      { length: COLLAPSE_THRESHOLD - 1 },
      (_, i) => mkTool("Read", `r${i}`),
    );
    const out = collapseMultiReads(items);
    expect(out).toHaveLength(COLLAPSE_THRESHOLD - 1);
    expect(out.every((i) => (i as ToolItem).name === "Read")).toBe(true);
    expect(
      out.every((i) => (i as CollapsedToolGroupItem).isCollapsedGroup !== true),
    ).toBe(true);
  });

  test("exactly threshold Reads collapse into one group", () => {
    const items: ActivityItem[] = Array.from(
      { length: COLLAPSE_THRESHOLD },
      (_, i) => mkTool("Read", `r${i}`),
    );
    const out = collapseMultiReads(items);
    expect(out).toHaveLength(1);
    const group = out[0] as CollapsedToolGroupItem;
    expect(group.isCollapsedGroup).toBe(true);
    expect(group.toolName).toBe("Read");
    expect(group.groupSize).toBe(COLLAPSE_THRESHOLD);
    expect(group.children).toHaveLength(COLLAPSE_THRESHOLD);
  });

  test("mixed tool types stay separate (Read×6 + Grep×3 = 2 entries: 1 group + 3 rows)", () => {
    const items: ActivityItem[] = [
      ...Array.from({ length: 6 }, (_, i) => mkTool("Read", `r${i}`)),
      ...Array.from({ length: 3 }, (_, i) => mkTool("Grep", `g${i}`)),
    ];
    const out = collapseMultiReads(items);
    // 1 Read group + 3 Grep rows (grep below threshold)
    expect(out).toHaveLength(4);
    const group = out[0] as CollapsedToolGroupItem;
    expect(group.isCollapsedGroup).toBe(true);
    expect(group.toolName).toBe("Read");
    expect(group.groupSize).toBe(6);
    // Remaining entries are ungrouped Grep rows
    expect(out.slice(1).every((i) => (i as ToolItem).name === "Grep")).toBe(
      true,
    );
    expect(
      out
        .slice(1)
        .every((i) => (i as CollapsedToolGroupItem).isCollapsedGroup !== true),
    ).toBe(true);
  });

  test("two separate Read groups split by a Text row", () => {
    const items: ActivityItem[] = [
      ...Array.from({ length: 5 }, (_, i) => mkTool("Read", `a${i}`)),
      mkText("t1"),
      ...Array.from({ length: 5 }, (_, i) => mkTool("Read", `b${i}`)),
    ];
    const out = collapseMultiReads(items);
    expect(out).toHaveLength(3);
    expect((out[0] as CollapsedToolGroupItem).isCollapsedGroup).toBe(true);
    expect(out[1].type).toBe("text");
    expect((out[2] as CollapsedToolGroupItem).isCollapsedGroup).toBe(true);
  });

  test("Bash runs never collapse", () => {
    const items: ActivityItem[] = Array.from({ length: 10 }, (_, i) =>
      mkTool("Bash", `b${i}`),
    );
    const out = collapseMultiReads(items);
    expect(out).toHaveLength(10);
    expect(
      out.every((i) => (i as CollapsedToolGroupItem).isCollapsedGroup !== true),
    ).toBe(true);
  });

  test("aggregate status is error when any child errored", () => {
    const items: ActivityItem[] = [
      mkTool("Read", "r0"),
      mkTool("Read", "r1"),
      mkTool("Read", "r2", { isError: true, status: "error" }),
      mkTool("Read", "r3"),
      mkTool("Read", "r4"),
    ];
    const out = collapseMultiReads(items);
    const group = out[0] as CollapsedToolGroupItem;
    expect(group.status).toBe("error");
    expect(group.hasErrors).toBe(true);
    expect(group.isError).toBe(true);
  });

  test("aggregate status is running when any child is in-flight", () => {
    const items: ActivityItem[] = [
      mkTool("Read", "r0"),
      mkTool("Read", "r1"),
      mkTool("Read", "r2", { status: "running" }),
      mkTool("Read", "r3"),
      mkTool("Read", "r4"),
    ];
    const out = collapseMultiReads(items);
    const group = out[0] as CollapsedToolGroupItem;
    expect(group.status).toBe("running");
  });

  test("totalElapsedSeconds sums children when available", () => {
    const items: ActivityItem[] = Array.from({ length: 5 }, (_, i) =>
      mkTool("Glob", `g${i}`, { elapsedSeconds: 0.1 * (i + 1) }),
    );
    const out = collapseMultiReads(items);
    const group = out[0] as CollapsedToolGroupItem;
    // 0.1+0.2+0.3+0.4+0.5 = 1.5
    expect(group.totalElapsedSeconds).toBeCloseTo(1.5, 5);
    expect(group.elapsedSeconds).toBeCloseTo(1.5, 5);
  });

  test("custom threshold overrides default", () => {
    const items: ActivityItem[] = Array.from({ length: 3 }, (_, i) =>
      mkTool("Read", `r${i}`),
    );
    const out = collapseMultiReads(items, { threshold: 3 });
    expect(out).toHaveLength(1);
    expect((out[0] as CollapsedToolGroupItem).isCollapsedGroup).toBe(true);
    expect((out[0] as CollapsedToolGroupItem).groupSize).toBe(3);
  });

  test("preserves order of non-collapsible items around groups", () => {
    const text1 = mkText("t1", "intro");
    const text2 = mkText("t2", "outro");
    const items: ActivityItem[] = [
      text1,
      ...Array.from({ length: 5 }, (_, i) => mkTool("Read", `r${i}`)),
      text2,
    ];
    const out = collapseMultiReads(items);
    expect(out).toHaveLength(3);
    expect(out[0]).toBe(text1);
    expect((out[1] as CollapsedToolGroupItem).isCollapsedGroup).toBe(true);
    expect(out[2]).toBe(text2);
  });
});
