/**
 * Fractional Index (WFS-multica-backend-port, IMPL-008)
 *
 * Lexicographic string index for stable ordering of tasks / cards in a
 * sortable column. Locked decision #2 (2026-04-21): prefer TEXT column
 * over a float-based index; rebalance the whole column when any key
 * grows past `REBALANCE_THRESHOLD` characters (default 50).
 *
 * Alphabet + padding
 * ------------------
 *   - Base alphabet: ASCII digits + uppercase letters + lowercase letters
 *     (62 chars). Keys are compared with the standard `<` string comparator;
 *     because every character in the alphabet is monotonically ordered,
 *     `a.localeCompare(b)` is equivalent to `compare(a, b)`.
 *   - Keys are padded left with `FIRST_CHAR` so a run of inserts between
 *     two adjacent keys doesn't explode.
 *
 * Why not ULID / a numeric column?
 *   - ULIDs are already monotonic but large; a sort index should be as
 *     short as possible (most rows stay at 1-2 chars).
 *   - Floats fail at ~23 inserts between the same neighbors; we need
 *     unbounded precision without floating-point rounding.
 *   - A pure INT column with tightly-packed ids would require re-writing
 *     every row on every drag that lands between two adjacents.
 *
 * Public API:
 *   - between(prev?, next?) -> string
 *   - compare(a, b) -> -1 | 0 | 1
 *   - normalize(items)      -> { id, position }[]  (full rebalance)
 *   - shouldRebalance(arr)  -> boolean              (policy hook)
 */

const ALPHABET =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const FIRST_CHAR = ALPHABET[0]; // "0"
const LAST_CHAR = ALPHABET[ALPHABET.length - 1]; // "z"
const MID_CHAR = ALPHABET[Math.floor(ALPHABET.length / 2)]; // "U"
const ALPHABET_INDEX: Record<string, number> = Object.fromEntries(
  [...ALPHABET].map((ch, i) => [ch, i]),
);

/** Threshold above which `shouldRebalance` returns true for a given column. */
export const REBALANCE_THRESHOLD = 50;

/**
 * Compare two lexicographic keys. Returns -1, 0, or 1. Null/undefined are
 * treated as +Infinity on the right (i.e. "no neighbor").
 */
export function compare(
  a: string | null | undefined,
  b: string | null | undefined,
): -1 | 0 | 1 {
  if (a === b) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

// ---------------------------------------------------------------------------
// between(prev, next)
// ---------------------------------------------------------------------------

/**
 * Return a key strictly between `prev` and `next`. Both bounds may be
 * `null`/`undefined` — null means "no neighbor on this side" (i.e. this
 * insertion is at the head or tail of the column).
 *
 * The returned key is always shorter OR the same length as
 * `max(len(prev), len(next)) + 1`. Stability: `compare(prev, result) < 0`
 * and `compare(result, next) < 0` (when both bounds are present).
 *
 * Throws if `prev >= next` — the caller must ensure ordered bounds.
 */
export function between(prev?: string | null, next?: string | null): string {
  const low = prev ?? "";
  const high = next ?? "";

  if (prev != null && next != null) {
    if (prev >= next) {
      throw new Error(
        `fractional-index.between: prev >= next (${JSON.stringify(prev)} >= ${JSON.stringify(next)})`,
      );
    }
  }

  // Short-circuit: first insert in an empty column.
  if (prev == null && next == null) return MID_CHAR;

  // Insert at the head (no prev).
  if (prev == null) {
    return midBefore(high);
  }
  // Insert at the tail (no next). prev === low here.
  if (next == null) {
    return midAfter(prev);
  }

  // General case: find the first position where prev / next differ.
  let i = 0;
  while (i < Math.max(low.length, high.length)) {
    const cp = charCodeAt(low, i);
    const cn = charCodeAt(high, i);
    if (cp === cn) {
      i++;
      continue;
    }
    // IMPORTANT: when i > low.length, `low.slice(0, i)` silently returns
    // fewer than i chars. We need an explicit left-pad with FIRST_CHAR so
    // the result agrees with `low` on every position before i.
    const paddedPrefix =
      low.length >= i
        ? low.slice(0, i)
        : low + FIRST_CHAR.repeat(i - low.length);

    // Try a character strictly between cp and cn.
    if (cn - cp > 1) {
      const mid = Math.floor((cp + cn) / 2);
      return paddedPrefix + ALPHABET[mid];
    }
    // Adjacent characters (cn = cp + 1). Construct the result so:
    //   [0..i) = shared prefix (padded to length i)
    //   [i]   = ALPHABET[cp]
    //   [i+1..] strictly > low[i+1..]  → makes result > low
    // Since result[i] = cp < cn = high[i], result < high regardless of suffix.
    return paddedPrefix + ALPHABET[cp] + midAfter(low.slice(i + 1));
  }
  // Prev is a strict prefix of next — e.g. between "A" and "AB".
  if (high.length > low.length) {
    const sharedLen = low.length;
    const nextChar = charCodeAt(high, sharedLen);
    if (nextChar > 0) {
      // Safe: low + (nextChar-1) + midpoint is > low (prefix extension) and
      // < high (char at sharedLen is strictly smaller). Example:
      //   between("A", "AB") → "A" + "A" + "U" = "AAU".
      return low + ALPHABET[nextChar - 1] + MID_CHAR;
    }
    // nextChar === 0: high is low + FIRST_CHAR + …. Any extension of low is
    // > low and ≤ high's extension, but we can't produce something strictly
    // less than "low + FIRST_CHAR + …" without a char less than FIRST_CHAR.
    // No key exists between them — caller must rebalance.
    throw new Error(
      `fractional-index.between: no key exists between ${JSON.stringify(prev)} and ${JSON.stringify(next)} — rebalance required`,
    );
  }
  throw new Error(
    `fractional-index.between: inputs equal or unsortable (prev=${JSON.stringify(prev)}, next=${JSON.stringify(next)})`,
  );
}

function charCodeAt(str: string, idx: number): number {
  if (idx >= str.length) return 0; // pad with FIRST_CHAR index (=0)
  const ch = str[idx];
  const code = ALPHABET_INDEX[ch];
  if (code === undefined) {
    throw new Error(
      `fractional-index: invalid character ${JSON.stringify(ch)} at position ${idx}`,
    );
  }
  return code;
}

/**
 * Return a key strictly less than `next`. Throws when `next` is at the
 * alphabet's absolute minimum (e.g. "0", "00", "000"…) because nothing can
 * be less than the minimum in this sort order — the caller should
 * `normalize()` the column first.
 */
function midBefore(next: string): string {
  if (next === "") {
    // No upper bound — return midpoint of alphabet.
    return MID_CHAR;
  }
  // Walk left to find the first decrementable character.
  for (let i = next.length - 1; i >= 0; i--) {
    const ch = next[i];
    const code = ALPHABET_INDEX[ch];
    if (code > 0) {
      // Decrement THIS character and truncate everything after it.
      //   Example: "AAM" → "AAL"  (truncated, no midpoint appended)
      // That's already strictly less than "AAM" because the char at
      // position i is strictly smaller and the keys agree before it.
      return next.slice(0, i) + ALPHABET[code - 1];
    }
    // This position is FIRST_CHAR — keep walking left.
  }
  // Every character in `next` is FIRST_CHAR (e.g. "0", "00"). No key can
  // be less than that in this alphabet; column must be rebalanced first.
  throw new Error(
    `fractional-index.midBefore: cannot produce key less than ${JSON.stringify(next)} — rebalance required`,
  );
}

/**
 * Return a key strictly greater than `prev`. Always succeeds — we can
 * simply append MID_CHAR (any extension of `prev` is > `prev` by lex).
 */
function midAfter(prev: string): string {
  if (prev === "") return MID_CHAR;
  // Appending any alphabet char keeps the result > prev (prev is a prefix).
  // Use MID_CHAR for good redistribution behavior.
  return prev + MID_CHAR;
}

// ---------------------------------------------------------------------------
// normalize — full column rebalance
// ---------------------------------------------------------------------------

export interface PositionedItem {
  id: string;
  position?: string | null;
}

/**
 * Rebalance a whole column so every position key is equidistant and short.
 * Returns a flat array of `{id, position}` in the original visual order,
 * with freshly computed short keys.
 *
 * Consumers should persist these positions in a single transaction.
 */
export function normalize<T extends PositionedItem>(
  items: T[],
): { id: string; position: string }[] {
  const n = items.length;
  if (n === 0) return [];
  // Use 1-char keys only when there's room (and never produce FIRST_CHAR as
  // a bare position — leaves `between(null, head)` room to insert at the
  // head later).
  if (n < ALPHABET.length - 1) {
    const step = Math.max(1, Math.floor((ALPHABET.length - 1) / (n + 1)));
    return items.map((item, i) => {
      // Start at index 1 (skip FIRST_CHAR) so head-inserts can produce a
      // strictly smaller key without hitting the rebalance boundary.
      const slot = Math.min(1 + (i + 1) * step, ALPHABET.length - 1);
      return { id: item.id, position: ALPHABET[slot] };
    });
  }
  // For larger columns, emit 2-char keys giving 62*62 slots. Same rule —
  // skip the first slot so head-inserts always have room.
  const slots = ALPHABET.length * ALPHABET.length;
  const step = Math.max(1, Math.floor((slots - 2) / (n + 1)));
  return items.map((item, i) => {
    const slot = Math.min(1 + (i + 1) * step, slots - 1);
    const hi = Math.floor(slot / ALPHABET.length);
    const lo = slot % ALPHABET.length;
    return {
      id: item.id,
      position: ALPHABET[hi] + ALPHABET[lo],
    };
  });
}

/**
 * Rebalance policy hook. Returns true when at least one position key in
 * the column exceeds `REBALANCE_THRESHOLD`. Consumers call normalize()
 * and persist when this returns true.
 */
export function shouldRebalance(items: PositionedItem[]): boolean {
  for (const item of items) {
    if (
      typeof item.position === "string" &&
      item.position.length > REBALANCE_THRESHOLD
    ) {
      return true;
    }
  }
  return false;
}

export const __INTERNALS__ = {
  ALPHABET,
  FIRST_CHAR,
  LAST_CHAR,
  MID_CHAR,
  midBefore,
  midAfter,
};
