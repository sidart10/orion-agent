//! Block-aware YAML frontmatter splitter for PARA manifests.
//!
//! The shared primitive Rust PARA-manifest readers use to read both the
//! `index.md` frontmatter shape and the legacy `_meta.yaml` shape. Callers:
//! `commands/para.rs`, `commands/archive.rs`, `sidecar/registry/task_invoke.rs`,
//! `memory/indexer.rs`.
//!
//! ## Why "block-aware" matters
//!
//! The #1 bug this primitive must prevent is **body contamination**. An
//! `index.md` file is `--- yaml frontmatter --- <markdown body>`. The markdown
//! body can legitimately contain lines that look like YAML keys
//! (e.g. a code fence demonstrating `id: not-the-id`). A naive "parse the whole
//! file as YAML" reader would either fail or — worse — silently pick up a key
//! from the BODY. These functions split the leading `---...---` fence FIRST and
//! only ever feed the frontmatter BLOCK to the YAML parser. The body is never
//! parsed.
//!
//! Mirrors the JS splitter in `src/components/markdown/frontmatter.ts`
//! (regex `^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$`): handles CRLF and a
//! missing trailing newline, and degrades safely (no panic) on malformed input.

use serde_yaml::Value;

/// Result of splitting a document into its raw frontmatter block + body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SplitDoc {
    /// Raw YAML frontmatter block (the text BETWEEN the `---` fences, fences
    /// excluded). `None` when the document has no leading `---...---` fence.
    pub frontmatter: Option<String>,
    /// Everything after the closing `---` fence — or the WHOLE document when no
    /// fence is present.
    pub body: String,
}

/// Split a leading `---`-delimited YAML frontmatter BLOCK from the body.
///
/// Block-aware: it locates the leading fence (`---\n ... \n---`) and returns the
/// raw YAML text between the fences as `frontmatter`, with everything after the
/// closing fence as `body`. It does NOT parse either side as YAML.
///
/// When there is no leading frontmatter fence, `frontmatter` is `None` and
/// `body` is the entire input (the legacy `_meta.yaml` shape — a fenceless
/// whole-file YAML doc is returned verbatim as the body so callers can parse it
/// as a unit).
///
/// CRLF (`\r\n`) line endings and a missing trailing newline after the closing
/// fence are both tolerated, mirroring the JS regex.
pub fn split_frontmatter(text: &str) -> SplitDoc {
    // The opening fence must be the very first thing in the document: a line
    // that is exactly `---` (LF or CRLF terminated). Anything else => no fence.
    let after_open = if let Some(rest) = text.strip_prefix("---\n") {
        rest
    } else if let Some(rest) = text.strip_prefix("---\r\n") {
        rest
    } else {
        return SplitDoc {
            frontmatter: None,
            body: text.to_string(),
        };
    };

    // Find the FIRST closing fence: a line that is exactly `---`. The line
    // before it is the last line of the frontmatter block. We scan line-by-line
    // so the match is anchored to whole lines (a body line of `---foo` or
    // `foo---` never closes the block).
    //
    // `byte_offset` tracks where the current line starts within `after_open`.
    let mut byte_offset = 0usize;
    for line in after_open.split_inclusive('\n') {
        // Strip the line terminator(s) to compare the bare line content.
        let bare = line
            .strip_suffix('\n')
            .unwrap_or(line)
            .strip_suffix('\r')
            .unwrap_or_else(|| line.strip_suffix('\n').unwrap_or(line));

        if bare == "---" {
            // Frontmatter block = everything in `after_open` BEFORE this line,
            // minus the single line terminator that joins it to the fence.
            let fm_end = byte_offset;
            let mut fm_block = &after_open[..fm_end];
            // Drop the trailing line terminator that preceded the closing fence
            // (the `\r?\n` immediately before `---`). split_inclusive keeps the
            // terminator on the PRIOR line, so `fm_block` currently ends with it.
            if let Some(stripped) = fm_block.strip_suffix('\n') {
                fm_block = stripped.strip_suffix('\r').unwrap_or(stripped);
            }

            // Body = everything AFTER this closing fence line. `byte_offset +
            // line.len()` is the index just past the fence's own terminator.
            let body_start = byte_offset + line.len();
            let body = &after_open[body_start..];

            return SplitDoc {
                frontmatter: Some(fm_block.to_string()),
                body: body.to_string(),
            };
        }

        byte_offset += line.len();
    }

    // Opening fence present but never closed (malformed / unterminated). Degrade
    // safely: treat the whole document as body, no frontmatter.
    SplitDoc {
        frontmatter: None,
        body: text.to_string(),
    }
}

/// Parse ONLY the frontmatter block of a document into a `serde_yaml::Value`.
///
/// Splits first (via [`split_frontmatter`]), then runs `serde_yaml::from_str`
/// on the FRONTMATTER BLOCK ONLY — never the body. Returns `Ok(Value::Null)`
/// when the document has no frontmatter fence (there is nothing to parse), so
/// callers can distinguish "no frontmatter" (`Null`) from a parse error.
pub fn parse_frontmatter(text: &str) -> Result<Value, serde_yaml::Error> {
    match split_frontmatter(text).frontmatter {
        Some(block) => serde_yaml::from_str(&block),
        None => Ok(Value::Null),
    }
}

/// Both-format manifest reader for the `_meta.yaml` -> `index.md` migration
/// window.
///
/// - If a leading `---` frontmatter fence is present (the `index.md` shape),
///   parse the FRONTMATTER BLOCK ONLY — the markdown body is ignored entirely,
///   so a body line like `id: not-the-id` can NEVER leak into the result.
/// - Otherwise (the legacy `_meta.yaml` shape — pure `key: value` YAML, no
///   fence), parse the WHOLE file as YAML.
///
/// Called by `commands/para.rs`, `commands/archive.rs`,
/// `sidecar/registry/task_invoke.rs` and `memory/indexer.rs`.
pub fn read_manifest(text: &str) -> Result<Value, serde_yaml::Error> {
    let split = split_frontmatter(text);
    match split.frontmatter {
        // index.md shape: parse the frontmatter BLOCK only.
        Some(block) => serde_yaml::from_str(&block),
        // Legacy _meta.yaml shape: no fence => the whole file IS the YAML.
        None => serde_yaml::from_str(&split.body),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// (a) CORRUPTION GUARD — the single most important test.
    ///
    /// An `index.md` whose MARKDOWN BODY contains a line `id: not-the-id` must
    /// resolve to the FRONTMATTER's id, never the body's. Proven by asserting
    /// the parsed `id` is exactly the frontmatter value AND is NOT the body's
    /// poisoned value — across both `parse_frontmatter` and `read_manifest`.
    #[test]
    fn corruption_guard_body_id_never_returned() {
        let doc = "---\n\
id: real-project-id\n\
title: My Project\n\
---\n\
# Heading\n\
\n\
Here is a YAML-looking line in the body:\n\
\n\
```yaml\n\
id: not-the-id\n\
title: fake-title\n\
```\n\
\n\
And an inline pseudo-key: `id: also-not-the-id`\n";

        // parse_frontmatter: id comes from the frontmatter block only.
        let parsed = parse_frontmatter(doc).expect("frontmatter must parse");
        let id = parsed.get("id").and_then(Value::as_str);
        assert_eq!(
            id,
            Some("real-project-id"),
            "parse_frontmatter must return the frontmatter id"
        );
        assert_ne!(
            id,
            Some("not-the-id"),
            "the body's poisoned id must NEVER be returned"
        );

        // read_manifest: same guarantee through the migration reader.
        let manifest = read_manifest(doc).expect("manifest must parse");
        let m_id = manifest.get("id").and_then(Value::as_str);
        assert_eq!(
            m_id,
            Some("real-project-id"),
            "read_manifest must return the frontmatter id"
        );
        assert_ne!(
            m_id,
            Some("not-the-id"),
            "read_manifest must NEVER return the body's poisoned id"
        );

        // The split itself must keep the body lines OUT of the frontmatter block.
        let split = split_frontmatter(doc);
        let fm = split.frontmatter.expect("fence present");
        assert!(
            !fm.contains("not-the-id"),
            "frontmatter block must not contain any body text"
        );
        assert!(
            split.body.contains("id: not-the-id"),
            "the poisoned line belongs to the body"
        );
    }

    /// (b) Full `index.md`: frontmatter + multi-paragraph body (headings + code
    /// fences) splits with the correct frontmatter and the body left intact.
    #[test]
    fn full_index_md_splits_with_body_intact() {
        let doc = "---\n\
id: p-1\n\
status: in_progress\n\
tags:\n\
  - alpha\n\
  - beta\n\
---\n\
# Title\n\
\n\
First paragraph.\n\
\n\
## Section\n\
\n\
```rust\n\
fn main() { println!(\"hi\"); }\n\
```\n\
\n\
Closing paragraph.\n";

        let split = split_frontmatter(doc);
        let fm = split.frontmatter.expect("fence present");
        assert!(fm.contains("id: p-1"));
        assert!(fm.contains("status: in_progress"));
        assert!(fm.contains("- alpha"));
        // Body must be exactly everything after the closing fence, untouched.
        let expected_body = "# Title\n\
\n\
First paragraph.\n\
\n\
## Section\n\
\n\
```rust\n\
fn main() { println!(\"hi\"); }\n\
```\n\
\n\
Closing paragraph.\n";
        assert_eq!(split.body, expected_body, "body must be preserved verbatim");

        // Frontmatter must parse to the structured values.
        let parsed = parse_frontmatter(doc).expect("must parse");
        assert_eq!(parsed.get("id").and_then(Value::as_str), Some("p-1"));
        assert_eq!(
            parsed.get("status").and_then(Value::as_str),
            Some("in_progress")
        );
        let tags = parsed.get("tags").and_then(Value::as_sequence).unwrap();
        assert_eq!(tags.len(), 2);
    }

    /// (c) BOTH-FORMAT: a fenceless legacy `_meta.yaml` (pure `key: value` YAML,
    /// no `---`) -> `read_manifest` parses it as whole-file YAML;
    /// `split_frontmatter` returns `frontmatter: None, body: <whole>`.
    #[test]
    fn legacy_meta_yaml_is_read_whole_file() {
        let meta = "id: legacy-1\n\
title: Legacy Project\n\
status: done\n\
count: 3\n";

        // split: no fence => None + whole text as body.
        let split = split_frontmatter(meta);
        assert_eq!(split.frontmatter, None, "no fence => no frontmatter");
        assert_eq!(split.body, meta, "whole file is the body");

        // read_manifest: falls back to parsing the whole file as YAML.
        let manifest = read_manifest(meta).expect("legacy yaml must parse");
        assert_eq!(
            manifest.get("id").and_then(Value::as_str),
            Some("legacy-1")
        );
        assert_eq!(manifest.get("count").and_then(Value::as_i64), Some(3));

        // parse_frontmatter on a fenceless doc => Null (nothing to parse).
        let pf = parse_frontmatter(meta).expect("must not error");
        assert_eq!(pf, Value::Null, "no fence => Null, not an error");
    }

    /// (d) Safe degradation: plain markdown (no frontmatter), empty string, and
    /// a malformed/unterminated `---` fence must NOT panic.
    #[test]
    fn safe_degradation_no_panic() {
        // Plain markdown, no frontmatter at all.
        let plain = "# Just a heading\n\nSome body text.\n";
        let s = split_frontmatter(plain);
        assert_eq!(s.frontmatter, None);
        assert_eq!(s.body, plain);
        // read_manifest parses the whole thing as YAML — a plain markdown doc is
        // a YAML scalar string, which is fine (must not panic / not corrupt).
        let _ = read_manifest(plain); // may be Ok(String) or Err — only: no panic.

        // Empty string.
        let empty = "";
        let se = split_frontmatter(empty);
        assert_eq!(se.frontmatter, None);
        assert_eq!(se.body, "");
        let _ = parse_frontmatter(empty).expect("empty => Null, no error");

        // Malformed: opening fence with NO closing fence.
        let unterminated = "---\n\
id: orphan\n\
title: never closed\n\
still going...\n";
        let su = split_frontmatter(unterminated);
        assert_eq!(
            su.frontmatter, None,
            "unterminated fence must not be treated as frontmatter"
        );
        assert_eq!(su.body, unterminated, "whole text degrades to body");
        // No panic on parse either.
        let _ = read_manifest(unterminated);

        // Malformed: a `---` that is not at the very start (not a leading fence).
        let mid = "intro line\n---\nid: x\n---\nbody\n";
        let sm = split_frontmatter(mid);
        assert_eq!(sm.frontmatter, None, "fence must be leading to count");
        assert_eq!(sm.body, mid);
    }

    /// (e) CRLF variant of (b) parses identically to the LF version.
    #[test]
    fn crlf_parses_identically() {
        let lf = "---\n\
id: crlf-1\n\
status: queued\n\
---\n\
# Body\n\
\n\
Paragraph.\n";
        let crlf = "---\r\n\
id: crlf-1\r\n\
status: queued\r\n\
---\r\n\
# Body\r\n\
\r\n\
Paragraph.\r\n";

        let lf_parsed = parse_frontmatter(lf).expect("lf parses");
        let crlf_parsed = parse_frontmatter(crlf).expect("crlf parses");

        assert_eq!(
            lf_parsed.get("id").and_then(Value::as_str),
            Some("crlf-1")
        );
        assert_eq!(
            crlf_parsed.get("id").and_then(Value::as_str),
            Some("crlf-1"),
            "CRLF frontmatter must parse the same id"
        );
        assert_eq!(
            crlf_parsed.get("status").and_then(Value::as_str),
            Some("queued")
        );

        // Parsed frontmatter values must be identical across line endings.
        assert_eq!(
            lf_parsed.get("id"),
            crlf_parsed.get("id"),
            "CRLF and LF must parse to the same id value"
        );

        // read_manifest agrees too.
        let m = read_manifest(crlf).expect("crlf manifest parses");
        assert_eq!(m.get("id").and_then(Value::as_str), Some("crlf-1"));
    }

    /// Frontmatter with a missing trailing newline after the closing fence
    /// (the JS regex's `---\r?\n?` => closing fence may be the last bytes).
    #[test]
    fn closing_fence_without_trailing_newline() {
        let doc = "---\nid: tail\n---";
        let split = split_frontmatter(doc);
        assert_eq!(split.frontmatter.as_deref(), Some("id: tail"));
        assert_eq!(split.body, "", "no body after a bare closing fence");
        let parsed = parse_frontmatter(doc).expect("must parse");
        assert_eq!(parsed.get("id").and_then(Value::as_str), Some("tail"));
    }
}
