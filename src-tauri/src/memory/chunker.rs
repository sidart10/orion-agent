//! Markdown chunker for the memory indexing pipeline.
//!
//! Splits markdown content into overlapping chunks suitable for embedding.
//! Pure function -- no async, no DB, no external dependencies.

use crate::memory::embeddings::hash_text;

/// Configuration for the markdown chunker.
pub struct ChunkConfig {
    /// Maximum tokens per chunk (estimated as chars / 4).
    pub max_tokens: usize,
    /// Number of overlap tokens carried into the next chunk.
    pub overlap_tokens: usize,
}

impl Default for ChunkConfig {
    fn default() -> Self {
        Self {
            max_tokens: 512,
            overlap_tokens: 50,
        }
    }
}

/// A chunk of text extracted from a markdown document.
pub struct MemoryChunk {
    /// 1-indexed line number where the chunk starts.
    pub start_line: usize,
    /// 1-indexed line number where the chunk ends.
    pub end_line: usize,
    /// The chunk text content (lines joined by `\n`).
    pub text: String,
    /// SHA-256 hex hash of the text.
    pub hash: String,
}

/// Emit a chunk from the accumulated lines.
///
/// `lines` is a slice of (1-indexed line number, line content).
/// Returns `None` if the resulting text is empty or whitespace-only.
fn emit_chunk(lines: &[(usize, &str)]) -> Option<MemoryChunk> {
    if lines.is_empty() {
        return None;
    }

    let text: String = lines
        .iter()
        .map(|(_, content)| *content)
        .collect::<Vec<&str>>()
        .join("\n");

    // Skip whitespace-only chunks
    if text.trim().is_empty() {
        return None;
    }

    let hash = hash_text(&text);
    let start_line = lines.first().unwrap().0;
    let end_line = lines.last().unwrap().0;

    Some(MemoryChunk {
        start_line,
        end_line,
        text,
        hash,
    })
}

/// Split markdown content into overlapping chunks.
///
/// Algorithm:
/// 1. Split content into lines
/// 2. Accumulate lines into a chunk until `max_tokens` reached (estimated as chars/4)
/// 3. When chunk is full, emit it and start a new chunk with `overlap_tokens` of carry-over
/// 4. Repeat until all lines processed
///
/// Token estimation: 1 token ~ 4 characters (conservative).
///
/// Returns an empty `Vec` for empty or whitespace-only input.
pub fn chunk_markdown(content: &str, config: &ChunkConfig) -> Vec<MemoryChunk> {
    // Early return for empty/whitespace-only content
    if content.trim().is_empty() {
        return Vec::new();
    }

    let max_chars = config.max_tokens * 4;
    let overlap_chars = config.overlap_tokens * 4;

    // Collect all lines with 1-indexed line numbers
    let all_lines: Vec<(usize, &str)> = content
        .lines()
        .enumerate()
        .map(|(i, line)| (i + 1, line))
        .collect();

    // Handle edge case: content that is purely lines from `.lines()` but
    // the original content ends with `\n` -- `.lines()` does not produce a
    // trailing empty string in that case, but the line count still matches
    // the number of `\n`-delimited segments.

    let mut chunks: Vec<MemoryChunk> = Vec::new();
    let mut current_lines: Vec<(usize, &str)> = Vec::new();
    let mut current_chars: usize = 0;

    for &(line_num, line) in &all_lines {
        let line_len = line.len() + 1; // +1 for the newline separator

        // If adding this line would exceed max_chars AND we already have content,
        // emit the current chunk and start a new one with overlap.
        if current_chars + line_len > max_chars && !current_lines.is_empty() {
            // Emit current chunk
            if let Some(chunk) = emit_chunk(&current_lines) {
                chunks.push(chunk);
            }

            // Calculate overlap: take last N lines whose combined length ~ overlap_chars
            let mut overlap_lines: Vec<(usize, &str)> = Vec::new();
            let mut overlap_len: usize = 0;
            for &(ln, lc) in current_lines.iter().rev() {
                let l = lc.len() + 1;
                if overlap_len + l > overlap_chars && !overlap_lines.is_empty() {
                    break;
                }
                overlap_lines.push((ln, lc));
                overlap_len += l;
            }
            overlap_lines.reverse();

            // Start new chunk from overlap lines
            current_lines = overlap_lines;
            current_chars = current_lines.iter().map(|(_, lc)| lc.len() + 1).sum();
        }

        current_lines.push((line_num, line));
        current_chars += line_len;
    }

    // Emit final chunk
    if !current_lines.is_empty() {
        if let Some(chunk) = emit_chunk(&current_lines) {
            chunks.push(chunk);
        }
    }

    chunks
}

/// Detect the heading level of a markdown line.
///
/// Returns `Some(level)` (1..=6) for an ATX heading (`# `, `## `, ... up to 6
/// `#`), or `None` for any other line. Leading whitespace is ignored. A run of
/// more than 6 `#` is NOT a heading (per CommonMark). The `#` run must be
/// followed by a space (or end-of-line) to count as a heading — `#foo` is body
/// text, not a heading.
fn heading_level(line: &str) -> Option<usize> {
    let trimmed = line.trim_start();
    let hashes = trimmed.chars().take_while(|&c| c == '#').count();
    if hashes == 0 || hashes > 6 {
        return None;
    }
    // The hash run must be followed by a space or be the entire line.
    match trimmed.as_bytes().get(hashes) {
        Some(b' ') | Some(b'\t') => Some(hashes),
        None => Some(hashes),
        _ => None,
    }
}

/// Split markdown content heading-aware, for long resource bodies (VAL-007).
///
/// Each chunk is a heading plus its body up to (but not including) the next
/// ATX heading line of any level (code fences are not tracked, so a `#` line
/// inside a fenced block also starts a section). Content before the first heading (a
/// preamble / lead paragraph) becomes its own leading chunk. Each section's
/// heading text is part of the chunk, so a search hit lands on the right
/// section with its title attached for retrieval.
///
/// Size fallback: if a single heading section is larger than `max_tokens`
/// (estimated chars/4), it is sub-split via the existing size-based
/// [`chunk_markdown`] so no chunk grossly exceeds the embedding budget. The
/// sub-split inherits the section text (heading included), so the heading rides
/// the first sub-chunk.
///
/// Returns an empty `Vec` for empty / whitespace-only input. A document with no
/// headings degrades to a single section (the whole body), which then follows
/// the same size-fallback rule — i.e. behaves like [`chunk_markdown`].
pub fn chunk_markdown_headings(content: &str, config: &ChunkConfig) -> Vec<MemoryChunk> {
    if content.trim().is_empty() {
        return Vec::new();
    }

    let max_chars = config.max_tokens * 4;

    // Collect lines with 1-indexed line numbers.
    let all_lines: Vec<(usize, &str)> = content
        .lines()
        .enumerate()
        .map(|(i, line)| (i + 1, line))
        .collect();

    // Partition lines into sections. A new section starts at every heading line.
    // The lead block (lines before the first heading) is its own section.
    let mut sections: Vec<Vec<(usize, &str)>> = Vec::new();
    let mut current: Vec<(usize, &str)> = Vec::new();

    for &(line_num, line) in &all_lines {
        if heading_level(line).is_some() && !current.is_empty() {
            // A heading closes the current section (unless current is empty,
            // e.g. the very first heading with no preamble).
            sections.push(std::mem::take(&mut current));
        }
        current.push((line_num, line));
    }
    if !current.is_empty() {
        sections.push(current);
    }

    let mut chunks: Vec<MemoryChunk> = Vec::new();

    for section in sections {
        let section_text: String = section
            .iter()
            .map(|(_, content)| *content)
            .collect::<Vec<&str>>()
            .join("\n");

        // Size fallback: a huge section is sub-split with the size-based logic.
        // `+ section.len()` accounts for the newline joins so the threshold
        // matches `chunk_markdown`'s own per-line `+1` accounting.
        let section_chars = section_text.len() + section.len();
        if section_chars > max_chars {
            // Sub-split via the existing size-based chunker. It re-derives its
            // own 1-indexed line numbers starting at 1; remap them back onto the
            // section's absolute line range so chunk line metadata stays correct.
            let base = section.first().map(|(ln, _)| *ln).unwrap_or(1);
            let sub = chunk_markdown(&section_text, config);
            for mut c in sub {
                // chunk_markdown numbers from 1 within section_text; shift to abs.
                c.start_line = base + c.start_line - 1;
                c.end_line = base + c.end_line - 1;
                chunks.push(c);
            }
        } else if let Some(chunk) = emit_chunk(&section) {
            chunks.push(chunk);
        }
    }

    chunks
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn single_short_content_produces_one_chunk() {
        let content = "# Hello\n\nWorld";
        let chunks = chunk_markdown(content, &ChunkConfig::default());
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0].start_line, 1);
        assert_eq!(chunks[0].end_line, 3);
        assert!(chunks[0].text.contains("Hello"));
        assert!(chunks[0].text.contains("World"));
    }

    #[test]
    fn empty_content_produces_no_chunks() {
        let chunks = chunk_markdown("", &ChunkConfig::default());
        assert!(chunks.is_empty());
    }

    #[test]
    fn whitespace_only_produces_no_chunks() {
        let chunks = chunk_markdown("  \n\n  \t  ", &ChunkConfig::default());
        assert!(chunks.is_empty());
    }

    #[test]
    fn hash_is_deterministic() {
        let content = "# Test\n\nSome content here.";
        let config = ChunkConfig::default();
        let c1 = chunk_markdown(content, &config);
        let c2 = chunk_markdown(content, &config);
        assert_eq!(c1[0].hash, c2[0].hash);
    }

    // ── VAL-007: heading-aware chunking for long bodies ───────────────────

    #[test]
    fn heading_level_detects_atx_headings() {
        assert_eq!(heading_level("# Title"), Some(1));
        assert_eq!(heading_level("## Section"), Some(2));
        assert_eq!(heading_level("###### Deep"), Some(6));
        assert_eq!(heading_level("####### TooDeep"), None); // 7 hashes = not a heading
        assert_eq!(heading_level("#NoSpace"), None); // hash run must be followed by space
        assert_eq!(heading_level("Plain text"), None);
        assert_eq!(heading_level("  ## Indented"), Some(2)); // leading whitespace ignored
        assert_eq!(heading_level("#"), Some(1)); // bare hash at EOL counts
    }

    /// (a) A multi-heading markdown document splits into multiple chunks aligned
    /// to its headings, and each heading's text appears inside its own chunk.
    #[test]
    fn multi_heading_doc_splits_into_aligned_chunks() {
        let content = "\
# Introduction

This is the intro paragraph about the resource.

## Methods

We used a controlled experiment with three groups.

## Results

The results were statistically significant across all groups.

## Conclusion

In conclusion, the hypothesis was supported.";

        let chunks = chunk_markdown_headings(content, &ChunkConfig::default());

        // One chunk per heading section (no preamble before the first heading).
        assert_eq!(
            chunks.len(),
            4,
            "expected 4 heading-aligned chunks, got {}: {:?}",
            chunks.len(),
            chunks.iter().map(|c| &c.text).collect::<Vec<_>>()
        );

        // Each heading's title rides with its own section.
        assert!(chunks[0].text.contains("# Introduction"));
        assert!(chunks[0].text.contains("intro paragraph"));
        assert!(chunks[1].text.contains("## Methods"));
        assert!(chunks[1].text.contains("controlled experiment"));
        assert!(chunks[2].text.contains("## Results"));
        assert!(chunks[2].text.contains("statistically significant"));
        assert!(chunks[3].text.contains("## Conclusion"));
        assert!(chunks[3].text.contains("hypothesis was supported"));

        // A later section's body must NOT leak into an earlier chunk.
        assert!(
            !chunks[0].text.contains("controlled experiment"),
            "section bodies must not bleed across heading boundaries"
        );
    }

    /// Content before the first heading (a lead paragraph) becomes its own
    /// leading chunk, separate from the first heading section.
    #[test]
    fn preamble_before_first_heading_is_its_own_chunk() {
        let content = "\
Some lead text before any heading.

# First Heading

Body of the first heading.";
        let chunks = chunk_markdown_headings(content, &ChunkConfig::default());
        assert_eq!(chunks.len(), 2, "preamble + one heading = 2 chunks");
        assert!(chunks[0].text.contains("lead text before any heading"));
        assert!(!chunks[0].text.contains("# First Heading"));
        assert!(chunks[1].text.contains("# First Heading"));
    }

    /// (c) A single heading section larger than the max chunk size is sub-split
    /// via the existing size-based fallback, producing more than one chunk for
    /// that one section.
    #[test]
    fn oversized_heading_section_subsplits_via_size_fallback() {
        // Tiny budget so a modest section overflows.
        let config = ChunkConfig {
            max_tokens: 10, // 40 chars
            overlap_tokens: 2,
        };

        // One heading + a body well over 40 chars forces the size fallback.
        let mut body = String::from("# Big Section\n");
        for i in 0..20 {
            body.push_str(&format!("Line number {i} with some filler words here.\n"));
        }

        let chunks = chunk_markdown_headings(&body, &config);
        assert!(
            chunks.len() > 1,
            "oversized section must sub-split via size fallback, got {} chunk(s)",
            chunks.len()
        );

        // The heading rides the first sub-chunk.
        assert!(
            chunks[0].text.contains("# Big Section"),
            "heading must be present in the first sub-chunk"
        );

        // Line metadata stays within the section's absolute line range.
        let last_line = body.lines().count();
        for c in &chunks {
            assert!(c.start_line >= 1 && c.end_line <= last_line);
            assert!(c.start_line <= c.end_line);
        }
    }

    /// A document with NO headings degrades to size-based behavior (one section).
    #[test]
    fn no_heading_doc_degrades_to_single_chunk_when_small() {
        let content = "Just a plain paragraph with no headings at all.";
        let chunks = chunk_markdown_headings(content, &ChunkConfig::default());
        assert_eq!(chunks.len(), 1);
        assert!(chunks[0].text.contains("plain paragraph"));
    }

    #[test]
    fn heading_chunks_empty_input_produces_no_chunks() {
        assert!(chunk_markdown_headings("", &ChunkConfig::default()).is_empty());
        assert!(chunk_markdown_headings("  \n\t ", &ChunkConfig::default()).is_empty());
    }
}
