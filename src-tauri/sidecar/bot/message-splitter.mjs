/**
 * Message Splitter
 *
 * Splits long messages into platform-safe chunks while respecting
 * content structure. Priority: paragraph breaks > newlines > sentence ends > hard limit.
 *
 * Minimum chunk size is 30% of maxLen to avoid tiny trailing fragments.
 */

const MIN_CHUNK_RATIO = 0.3;

/**
 * Split a message into chunks that fit within maxLen.
 * @param {string} text - The message text to split
 * @param {number} maxLen - Maximum length per chunk (e.g., 4096 for Telegram)
 * @returns {string[]} Array of message chunks
 */
export function splitMessage(text, maxLen) {
  if (!text || text.length <= maxLen) return [text || ''];

  const chunks = [];
  let remaining = text;

  while (remaining.length > maxLen) {
    const minChunk = Math.floor(maxLen * MIN_CHUNK_RATIO);
    const window = remaining.slice(0, maxLen);

    // Try split points in priority order
    let splitAt = -1;

    // 1. Paragraph break (double newline)
    const paraIdx = window.lastIndexOf('\n\n');
    if (paraIdx >= minChunk) {
      splitAt = paraIdx + 2; // include the double newline
    }

    // 2. Single newline
    if (splitAt === -1) {
      const nlIdx = window.lastIndexOf('\n');
      if (nlIdx >= minChunk) {
        splitAt = nlIdx + 1;
      }
    }

    // 3. Sentence end (. ! ?)
    if (splitAt === -1) {
      const sentenceMatch = window.slice(minChunk).match(/.*[.!?]\s/s);
      if (sentenceMatch) {
        splitAt = minChunk + sentenceMatch[0].length;
      }
    }

    // 4. Hard limit — split at maxLen
    if (splitAt === -1) {
      splitAt = maxLen;
    }

    chunks.push(remaining.slice(0, splitAt).trimEnd());
    remaining = remaining.slice(splitAt).trimStart();
  }

  if (remaining.length > 0) {
    chunks.push(remaining);
  }

  return chunks;
}
