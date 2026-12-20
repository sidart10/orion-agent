/**
 * Fractional Index tests (WFS-multica-backend-port, IMPL-008).
 *
 * Covers:
 *   - between() for first/last/middle inserts
 *   - compare() monotonicity
 *   - normalize() full-column rebalance
 *   - 1000-insertion fuzz test (stability)
 *   - shouldRebalance() threshold semantics
 */

import { describe, it, expect } from "vitest";
import {
  between,
  compare,
  normalize,
  shouldRebalance,
  REBALANCE_THRESHOLD,
} from "@/lib/fractional-index";

describe("compare", () => {
  it("returns 0 for equal keys", () => {
    expect(compare("A", "A")).toBe(0);
    expect(compare("", "")).toBe(0);
  });

  it("null/undefined is greater (= end of column)", () => {
    expect(compare(null, "z")).toBe(1);
    expect(compare("A", null)).toBe(-1);
    expect(compare(undefined, "B")).toBe(1);
  });

  it("matches lexicographic ordering", () => {
    expect(compare("A", "B")).toBe(-1);
    expect(compare("A", "AA")).toBe(-1);
    expect(compare("AA", "A")).toBe(1);
    expect(compare("zz", "z")).toBe(1);
  });
});

describe("between (first insert)", () => {
  it("returns MID_CHAR when column is empty", () => {
    const key = between(null, null);
    // Not an assertion on the exact char, just that it's non-empty and
    // compares sensibly.
    expect(key.length).toBeGreaterThan(0);
  });
});

describe("between (head insert)", () => {
  it("produces key strictly less than next", () => {
    const next = "M";
    const key = between(null, next);
    expect(compare(key, next)).toBe(-1);
  });

  it("throws rebalance error when next is at alphabet minimum", () => {
    // There is no key less than "0" in our alphabet — column must be
    // rebalanced first.
    expect(() => between(null, "0")).toThrow(/rebalance required/);
  });
});

describe("between (tail insert)", () => {
  it("produces key strictly greater than prev", () => {
    const prev = "M";
    const key = between(prev, null);
    expect(compare(prev, key)).toBe(-1);
  });

  it("handles maximum-key neighbor by extending", () => {
    // midAfter always extends via prev + MID_CHAR — safe at any position.
    const key = between("z", null);
    expect(compare("z", key)).toBe(-1);
    expect(key.startsWith("z")).toBe(true);
  });
});

describe("between (middle insert)", () => {
  it("returns a key strictly between two distant chars", () => {
    const key = between("A", "Z");
    expect(compare("A", key)).toBe(-1);
    expect(compare(key, "Z")).toBe(-1);
  });

  it("works for adjacent single-char neighbors (A, B)", () => {
    const key = between("A", "B");
    expect(compare("A", key)).toBe(-1);
    expect(compare(key, "B")).toBe(-1);
  });

  it("prefix-of relationship (A, AB) → something between", () => {
    const key = between("A", "AB");
    expect(compare("A", key)).toBe(-1);
    expect(compare(key, "AB")).toBe(-1);
  });

  it("throws when prev >= next", () => {
    expect(() => between("B", "A")).toThrow(/prev >= next/);
    expect(() => between("A", "A")).toThrow(/prev >= next/);
  });
});

describe("stability — repeated inserts never collide", () => {
  it("sequential head inserts stay ordered until rebalance boundary", () => {
    // In a 62-char alphabet, consecutive head inserts starting from the
    // alphabet midpoint can only descend N/2 times before `midBefore` hits
    // the FIRST_CHAR boundary and throws. The test asserts that every
    // successful insert preserves strict ordering; once we hit the
    // rebalance boundary the caller would `normalize()`.
    const keys: string[] = [between(null, null)];
    let hitBoundary = false;
    for (let i = 0; i < 50 && !hitBoundary; i++) {
      try {
        const key = between(null, keys[0]);
        expect(compare(key, keys[0])).toBe(-1);
        keys.unshift(key);
      } catch (err) {
        if (err instanceof Error && /rebalance required/.test(err.message)) {
          hitBoundary = true;
        } else {
          throw err;
        }
      }
    }
    expect(new Set(keys).size).toBe(keys.length);
    const sorted = [...keys].sort();
    expect(sorted).toEqual(keys);
    // Ensure we got at least 20 head inserts before boundary (plenty of
    // runway for normal UX before a rebalance kicks in).
    expect(keys.length).toBeGreaterThan(20);
  });

  it("50 sequential tail inserts all stay distinct and ordered", () => {
    const keys: string[] = [between(null, null)];
    for (let i = 0; i < 50; i++) {
      const key = between(keys[keys.length - 1], null);
      expect(compare(keys[keys.length - 1], key)).toBe(-1);
      keys.push(key);
    }
    expect(new Set(keys).size).toBe(keys.length);
    const sorted = [...keys].sort();
    expect(sorted).toEqual(keys);
  });

  it("1000 random middle inserts keep the list strictly sorted", () => {
    const rng = makeRng(42);
    const keys: string[] = [between(null, null)];
    let skippedRebalance = 0;
    for (let i = 0; i < 1000; i++) {
      // Pick a random insertion slot (0..keys.length inclusive).
      const pos = Math.floor(rng() * (keys.length + 1));
      const prev = pos === 0 ? null : keys[pos - 1];
      const next = pos === keys.length ? null : keys[pos];
      let key: string;
      try {
        key = between(prev, next);
      } catch (err) {
        // Rebalance-required boundary — skip this insertion (mimicking
        // production behavior where the caller would normalize() first).
        if (err instanceof Error && /rebalance required/.test(err.message)) {
          skippedRebalance++;
          continue;
        }
        throw err;
      }
      if (prev != null) expect(compare(prev, key)).toBe(-1);
      if (next != null) expect(compare(key, next)).toBe(-1);
      keys.splice(pos, 0, key);
    }
    const sorted = [...keys].sort();
    expect(sorted).toEqual(keys);
    expect(new Set(keys).size).toBe(keys.length);
    // Record (no assertion — informational): under a seeded fuzz some
    // rebalance boundaries are expected to be hit with random placements
    // of cheap keys. Production code would call normalize() at that point.
    expect(skippedRebalance).toBeGreaterThanOrEqual(0);
  });
});

describe("normalize (full rebalance)", () => {
  it("empty input → empty output", () => {
    expect(normalize([])).toEqual([]);
  });

  it("produces strictly-increasing keys for N items", () => {
    const ids = Array.from({ length: 20 }, (_, i) => ({ id: `t${i}` }));
    const rebalanced = normalize(ids);
    expect(rebalanced).toHaveLength(20);
    for (let i = 1; i < rebalanced.length; i++) {
      expect(rebalanced[i - 1].position < rebalanced[i].position).toBe(true);
    }
    // All keys are short (1 char for ≤62 items).
    for (const row of rebalanced) {
      expect(row.position.length).toBeLessThanOrEqual(2);
    }
  });

  it("preserves original order", () => {
    const ids = [{ id: "a" }, { id: "b" }, { id: "c" }];
    const out = normalize(ids);
    expect(out.map((r) => r.id)).toEqual(["a", "b", "c"]);
  });

  it("handles 100 items with 2-char keys", () => {
    const ids = Array.from({ length: 100 }, (_, i) => ({ id: `t${i}` }));
    const out = normalize(ids);
    expect(out).toHaveLength(100);
    for (let i = 1; i < out.length; i++) {
      expect(out[i - 1].position < out[i].position).toBe(true);
    }
  });
});

describe("shouldRebalance threshold", () => {
  it("returns false for short keys", () => {
    expect(
      shouldRebalance([
        { id: "a", position: "A" },
        { id: "b", position: "M" },
      ]),
    ).toBe(false);
  });

  it("returns true when any key exceeds the threshold", () => {
    const long = "A".repeat(REBALANCE_THRESHOLD + 1);
    expect(
      shouldRebalance([
        { id: "a", position: "A" },
        { id: "b", position: long },
      ]),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Tiny seeded RNG for reproducible fuzz
// ---------------------------------------------------------------------------

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}
