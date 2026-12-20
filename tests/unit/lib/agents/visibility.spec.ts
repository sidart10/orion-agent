/**
 * visibility predicate tests — VAL-010
 *
 * Frontend mirror of src-tauri/sidecar/agents/visibility.mjs (isPickable /
 * isDispatchable). These predicates must match the .mjs semantics EXACTLY:
 *   - isPickable:     'chat' | 'both'
 *   - isDispatchable: 'subagent' | 'both'
 */

import { describe, test, expect } from "vitest";
import {
  isPickableVisibility,
  isDispatchableVisibility,
} from "@/lib/agents/visibility";

describe("isPickableVisibility (VAL-010)", () => {
  test("'chat' is pickable", () => {
    expect(isPickableVisibility("chat")).toBe(true);
  });

  test("'both' is pickable", () => {
    expect(isPickableVisibility("both")).toBe(true);
  });

  test("'subagent' is NOT pickable", () => {
    expect(isPickableVisibility("subagent")).toBe(false);
  });
});

describe("isDispatchableVisibility (VAL-010)", () => {
  test("'subagent' is dispatchable", () => {
    expect(isDispatchableVisibility("subagent")).toBe(true);
  });

  test("'both' is dispatchable", () => {
    expect(isDispatchableVisibility("both")).toBe(true);
  });

  test("'chat' is NOT dispatchable", () => {
    expect(isDispatchableVisibility("chat")).toBe(false);
  });
});
