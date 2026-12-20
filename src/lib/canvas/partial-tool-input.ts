/**
 * Partial-JSON extractor for the canvas tool input.
 *
 * A tool call's arguments arrive as a sequence of `partialJson` fragments
 * (the `TOOL_INPUT_DELTA` machine event) that concatenate into the final
 * tool-input JSON. The fragments came from the removed Claude Agent SDK
 * runtime (ADR-008); no sidecar module emits them today. For the canvas `html`
 * action that final JSON is a FLAT object, e.g.:
 *
 *   {"action":"html","title":"My Page","html":"<!DOCTYPE html>..."}
 *
 * To render the HTML artifact progressively we need to read the GROWING `html`
 * string (plus `action` to confirm the action and `title` for the tab label)
 * out of a buffer that is usually TRUNCATED mid-value and therefore cannot be
 * `JSON.parse`'d.
 *
 * This module is a dependency-free, top-level (brace-depth 0) string-field
 * extractor. Top-level matching is safe because the canvas tool input has no
 * nesting at depth 0 (verified: src-tauri/sidecar/canvas/canvas-tools.mjs is a
 * flat `z.object` — `action` enum, `title` string, `html` string). The decoder
 * tolerates truncation at any byte boundary and never throws.
 */

/** Result of decoding a single JSON string value out of a buffer. */
interface DecodedString {
  /** The decoded (un-escaped) string contents accumulated so far. */
  value: string
  /**
   * `true` when the closing unescaped `"` was reached (the value is final);
   * `false` when the buffer ended mid-value (still streaming).
   */
  complete: boolean
  /**
   * Index in the buffer immediately AFTER the closing `"` when `complete`,
   * otherwise the buffer length. Used by the scanner to continue past a
   * complete value when looking for the next top-level key.
   */
  endIndex: number
}

/**
 * Decode a JSON string value starting at `start`, which must be the index of
 * the first character INSIDE the string (i.e. one past the opening `"`).
 *
 * Handles every JSON string escape: `\" \\ \/ \b \f \n \r \t` and `\uXXXX`
 * (including UTF-16 surrogate pairs). Stops at the first UNescaped `"`
 * (complete) or at end-of-buffer (still streaming). A trailing backslash with
 * no following char, or an incomplete `\uXXXX` escape at the buffer edge, is
 * treated as "more bytes pending" — those incomplete tail bytes are dropped
 * from `value` so the decoded output only ever grows monotonically and never
 * emits a half-formed escape.
 */
function decodeJsonString(buf: string, start: number): DecodedString {
  let value = ''
  let i = start
  const n = buf.length

  while (i < n) {
    const ch = buf[i]

    if (ch === '"') {
      // First unescaped closing quote: the value is complete.
      return { value, complete: true, endIndex: i + 1 }
    }

    if (ch === '\\') {
      // An escape needs at least one more char. If it's the last char in the
      // buffer, the escape is incomplete — stop and report streaming.
      if (i + 1 >= n) {
        return { value, complete: false, endIndex: n }
      }
      const esc = buf[i + 1]
      switch (esc) {
        case '"':
          value += '"'
          i += 2
          break
        case '\\':
          value += '\\'
          i += 2
          break
        case '/':
          value += '/'
          i += 2
          break
        case 'b':
          value += '\b'
          i += 2
          break
        case 'f':
          value += '\f'
          i += 2
          break
        case 'n':
          value += '\n'
          i += 2
          break
        case 'r':
          value += '\r'
          i += 2
          break
        case 't':
          value += '\t'
          i += 2
          break
        case 'u': {
          // Need exactly 4 hex digits after \u. If fewer are present, the
          // escape is truncated at the buffer edge — stop (streaming).
          if (i + 6 > n) {
            return { value, complete: false, endIndex: n }
          }
          const hex = buf.slice(i + 2, i + 6)
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            // Malformed \u escape: pass the raw characters through verbatim
            // rather than throwing. (Well-formed canvas JSON never hits this.)
            value += buf.slice(i, i + 6)
            i += 6
            break
          }
          const code = parseInt(hex, 16)
          if (code >= 0xd800 && code <= 0xdbff) {
            // High surrogate — try to pair it with a following low surrogate
            // `\uXXXX`. If the low half hasn't arrived yet, treat the whole
            // pair as pending so we never emit a lone (replacement) surrogate.
            if (i + 12 > n) {
              return { value, complete: false, endIndex: n }
            }
            if (buf[i + 6] === '\\' && buf[i + 7] === 'u') {
              const lowHex = buf.slice(i + 8, i + 12)
              if (/^[0-9a-fA-F]{4}$/.test(lowHex)) {
                const low = parseInt(lowHex, 16)
                if (low >= 0xdc00 && low <= 0xdfff) {
                  value += String.fromCharCode(code, low)
                  i += 12
                  break
                }
              }
            }
            // Followed by something that isn't a valid low surrogate: emit the
            // high surrogate on its own (fromCharCode yields the lone unit).
            value += String.fromCharCode(code)
            i += 6
            break
          }
          value += String.fromCharCode(code)
          i += 6
          break
        }
        default:
          // Unknown escape (not valid JSON): keep the escaped char verbatim.
          value += esc
          i += 2
          break
      }
      continue
    }

    // Ordinary character.
    value += ch
    i += 1
  }

  // Reached end of buffer without a closing quote: still streaming.
  return { value, complete: false, endIndex: n }
}

/**
 * Skip a complete JSON string value beginning at `start` (index of the opening
 * `"`). Returns the index immediately AFTER the closing `"`, or `buf.length`
 * if the string is truncated (still streaming). Used by the depth-0 scanner to
 * step over string values without ever inspecting their contents for keys.
 */
function skipString(buf: string, start: number): number {
  // start points at the opening quote; decode from one past it.
  const decoded = decodeJsonString(buf, start + 1)
  return decoded.endIndex
}

/**
 * Extract a single top-level string field's value from a (possibly truncated)
 * JSON object buffer.
 *
 * Scans only at brace-depth 0 so a `"key"` substring that appears INSIDE
 * another field's value can never be mistaken for the real top-level key (the
 * scanner steps over complete string values atomically via `skipString`). A
 * key matches only when it is a complete `"key"` token immediately preceded
 * (modulo whitespace) by `{` or `,` and immediately followed (modulo
 * whitespace) by `:`.
 *
 * Returns the decoded value (which may be partial if the buffer ends inside the
 * value), or `undefined` when the key has not yet appeared as a confirmed
 * depth-0 key.
 */
export function extractTopLevelStringField(buf: string, key: string): string | undefined {
  const n = buf.length
  let i = 0
  let depth = 0
  // True only at a position where the next non-whitespace token would be a
  // fresh object member key — i.e. right after `{` or `,` at depth 1.
  let memberStart = false

  while (i < n) {
    const ch = buf[i]

    // Whitespace is transparent and does not change member-start expectation.
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1
      continue
    }

    if (ch === '{') {
      depth += 1
      // At depth 1 the next token is the first member key.
      memberStart = depth === 1
      i += 1
      continue
    }

    if (ch === '}') {
      depth -= 1
      memberStart = false
      i += 1
      continue
    }

    if (ch === '[') {
      depth += 1
      memberStart = false
      i += 1
      continue
    }

    if (ch === ']') {
      depth -= 1
      memberStart = false
      i += 1
      continue
    }

    if (ch === ',') {
      // A comma at depth 1 starts another member; deeper commas are array/
      // nested-object separators and never introduce a top-level key.
      memberStart = depth === 1
      i += 1
      continue
    }

    if (ch === '"') {
      // A string at depth 1 in member-start position is a candidate KEY.
      const candidateIsKey = depth === 1 && memberStart
      const decodedKey = decodeJsonString(buf, i + 1)

      if (candidateIsKey && decodedKey.complete && decodedKey.value === key) {
        // Confirmed the key token. Now require `:` then a `"` opening the value.
        let j = decodedKey.endIndex
        // Skip whitespace before the colon.
        while (j < n && (buf[j] === ' ' || buf[j] === '\t' || buf[j] === '\n' || buf[j] === '\r')) j += 1
        if (j >= n || buf[j] !== ':') {
          // `:` not present yet (truncated right after the key) — the value
          // has not started; report "not extractable yet".
          return undefined
        }
        j += 1
        // Skip whitespace before the value.
        while (j < n && (buf[j] === ' ' || buf[j] === '\t' || buf[j] === '\n' || buf[j] === '\r')) j += 1
        if (j >= n) {
          // Value not started yet.
          return undefined
        }
        if (buf[j] !== '"') {
          // The value for this key is not a string (shouldn't happen for the
          // canvas string fields). Nothing string-shaped to extract.
          return undefined
        }
        const decodedVal = decodeJsonString(buf, j + 1)
        return decodedVal.value
      }

      // Not our key (or not a key at all): step over the string atomically so
      // its contents are never scanned for keys. After a value string at
      // member position, the next member only begins after a comma.
      i = skipString(buf, i)
      memberStart = false
      continue
    }

    // Any other token (number, `:`, `t`/`f`/`n` literals, etc.) — once we pass
    // a non-key token at member position we are now inside a value, so clear
    // the member-start flag until the next comma/brace.
    memberStart = false
    i += 1
  }

  return undefined
}

/** Whatever is currently extractable from the streaming canvas tool input. */
export interface StreamingHtmlInput {
  action?: string
  title?: string
  html?: string
}

/**
 * Extract the canvas `html`-action fields that are currently present in a
 * possibly-truncated accumulated tool-input JSON buffer.
 *
 * Returns whatever is extractable right now:
 *   - `{}` when nothing has arrived yet (empty buffer, lone `{`, etc.)
 *   - partial fields as they stream in (the `html` value grows monotonically)
 *   - the exact final values once the buffer is complete
 *
 * Never throws. Safe to call on every `input_json_delta`.
 */
export function extractStreamingHtmlInput(accumulatedJson: string): StreamingHtmlInput {
  if (!accumulatedJson) return {}

  const out: StreamingHtmlInput = {}

  const action = extractTopLevelStringField(accumulatedJson, 'action')
  if (action !== undefined) out.action = action

  const title = extractTopLevelStringField(accumulatedJson, 'title')
  if (title !== undefined) out.title = title

  const html = extractTopLevelStringField(accumulatedJson, 'html')
  if (html !== undefined) out.html = html

  return out
}
