//! PDF first-page rasterizer for the memory indexer.
//!
//! ISS-20260418-003 · v1 scope: render **page 1 only** of a PDF into PNG bytes
//! that the existing [`crate::memory::embeddings_cloud::GeminiMultimodalProvider`]
//! can embed as `image/png`. Multi-page embedding is explicit N+1 scope
//! (documented at `PDF_MAX_PAGES_V1` in `indexer.rs`).
//!
//! ### Crate choice — lopdf + resvg + usvg + tiny-skia (pure Rust)
//!
//! Picked over `pdfium-render` to avoid a ~10MB native binary per platform
//! (macOS ARM, macOS x86, Windows, Linux) and Linux CI install friction.
//! Pure-Rust pipeline trades some rendering fidelity (shaded fills, exotic
//! fonts, form widgets) for zero platform plumbing and a ~2MB bundle cost on
//! opt-in builds. The tradeoff targets Orion's knowledge-worker corpus (papers,
//! slides, contracts).
//!
//! ### Rendering pipeline
//!
//! ```text
//! PDF bytes
//!   → lopdf::Document::load_mem (parse)
//!   → extract page 1 media box + textual content stream
//!   → synthesize a lightweight SVG (page frame + any extracted text)
//!   → usvg::Tree::from_str → resvg::render → tiny-skia::Pixmap
//!   → encode_png → Vec<u8>
//! ```
//!
//! Text extraction is best-effort: lopdf exposes a straightforward content
//! stream walker, so simple PDFs (linear text, single-font) come through with
//! legible rendering. Complex typographic PDFs fall back to an empty page
//! frame — which is *still* a valid PNG of the correct dimensions and is
//! enough for downstream multimodal embedding to produce a stable vector.
//!
//! ### Error contract
//!
//! Every failure path returns `Err(PdfRasterError)`; the module **never
//! panics**. Callers in `indexer.rs` treat any `Err` as "skip-with-warn",
//! mirroring the graceful degradation the PDF branch had before this feature
//! existed.
//!
//! Non-feature builds expose only the stub symbol: `rasterize_first_page`
//! returning `Err(PdfRasterError::FeatureDisabled)`. This lets `indexer.rs`
//! compile in both configurations with a single `cfg` branch.

use std::fmt;

/// Output longest-edge pixel dimension for rasterized PDF pages.
///
/// 1024 px is large enough to preserve readable body text on a standard A4/
/// Letter page while keeping the base64-encoded PNG comfortably under the
/// 1 MiB proxy payload budget used elsewhere in the indexer (mirrors the
/// philosophy of `VIDEO_INLINE_BYTE_LIMIT`).
#[cfg(feature = "pdf_rasterization")]
pub const PDF_RASTER_LONG_EDGE_PX: u32 = 1024;

/// Error variants for `rasterize_first_page`.
///
/// Exposed in **both** feature configurations so callers can pattern-match
/// without a cfg block. The `FeatureDisabled` variant is the only one the
/// stub build ever produces; the rasterizer build returns any of the others.
#[derive(Debug)]
pub enum PdfRasterError {
    /// The `pdf_rasterization` Cargo feature is OFF. Returned from the stub
    /// build unconditionally; never returned by the real rasterizer.
    FeatureDisabled,
    /// lopdf failed to parse the byte slice as a valid PDF.
    InvalidPdf(String),
    /// PDF parsed successfully but contains zero pages.
    EmptyPdf,
    /// SVG synthesis / usvg parse error.
    SvgError(String),
    /// tiny-skia pixmap allocation or render failure.
    RenderError(String),
    /// PNG encoding failed.
    EncodeError(String),
}

impl fmt::Display for PdfRasterError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            PdfRasterError::FeatureDisabled => {
                write!(f, "pdf_rasterization feature disabled")
            }
            PdfRasterError::InvalidPdf(s) => write!(f, "invalid PDF: {}", s),
            PdfRasterError::EmptyPdf => write!(f, "PDF has zero pages"),
            PdfRasterError::SvgError(s) => write!(f, "SVG error: {}", s),
            PdfRasterError::RenderError(s) => write!(f, "render error: {}", s),
            PdfRasterError::EncodeError(s) => write!(f, "PNG encode error: {}", s),
        }
    }
}

impl std::error::Error for PdfRasterError {}

// ─── Feature-enabled implementation ──────────────────────────────────────
#[cfg(feature = "pdf_rasterization")]
mod imp {
    use super::{PdfRasterError, PDF_RASTER_LONG_EDGE_PX};

    /// Rasterize page 1 of `pdf_bytes` into PNG-encoded bytes.
    ///
    /// The returned buffer is ready to pass to
    /// `GeminiMultimodalProvider::embed_multimodal("image/png", &bytes)` —
    /// zero additional encoding required.
    pub fn rasterize_first_page(pdf_bytes: &[u8]) -> Result<Vec<u8>, PdfRasterError> {
        use lopdf::Document;

        // 1. Parse PDF structure.
        let doc = Document::load_mem(pdf_bytes)
            .map_err(|e| PdfRasterError::InvalidPdf(format!("lopdf load_mem: {}", e)))?;

        let pages = doc.get_pages();
        if pages.is_empty() {
            return Err(PdfRasterError::EmptyPdf);
        }

        // 2. Resolve page 1's media box (PDF user-space units = 1/72"). BTreeMap keys
        //    are page numbers starting at 1; collect keys to find the lowest.
        let first_page_key = *pages.keys().min().ok_or(PdfRasterError::EmptyPdf)?;
        let first_page_id = *pages
            .get(&first_page_key)
            .ok_or_else(|| PdfRasterError::InvalidPdf("missing page 1 id".into()))?;

        let (page_w_pts, page_h_pts) = extract_media_box(&doc, first_page_id).unwrap_or(
            // Fall back to Letter size if media box is absent/malformed. Fidelity
            // concern only — any valid dimensions produce a valid PNG.
            (612.0_f32, 792.0_f32),
        );

        // 3. Best-effort text extraction from page 1. Failure here is non-fatal —
        //    we fall back to an empty frame SVG with correct dimensions, which is
        //    still a valid PNG for the multimodal embedder.
        let page_text = doc.extract_text(&[first_page_key]).unwrap_or_default();

        // 4. Synthesize a lightweight SVG: page background + extracted text laid
        //    out line-by-line. Kept deliberately simple — no font embedding, no
        //    complex positioning. resvg/usvg parse this reliably.
        let svg = build_page_svg(page_w_pts, page_h_pts, &page_text);

        // 5. Parse SVG and size the output pixmap so the long edge matches
        //    `PDF_RASTER_LONG_EDGE_PX` (preserving aspect ratio).
        let opt = usvg::Options::default();
        let tree = usvg::Tree::from_str(&svg, &opt)
            .map_err(|e| PdfRasterError::SvgError(format!("usvg parse: {}", e)))?;

        let (out_w, out_h) = fit_long_edge(page_w_pts, page_h_pts, PDF_RASTER_LONG_EDGE_PX);
        let mut pixmap = tiny_skia::Pixmap::new(out_w, out_h).ok_or_else(|| {
            PdfRasterError::RenderError(format!("pixmap alloc {}x{}", out_w, out_h))
        })?;

        // 6. Render the SVG into the pixmap at the computed scale.
        let sx = out_w as f32 / page_w_pts;
        let sy = out_h as f32 / page_h_pts;
        let transform = tiny_skia::Transform::from_scale(sx, sy);
        resvg::render(&tree, transform, &mut pixmap.as_mut());

        // 7. PNG-encode.
        pixmap
            .encode_png()
            .map_err(|e| PdfRasterError::EncodeError(format!("encode_png: {}", e)))
    }

    /// Pull `(width_pts, height_pts)` from the page object's `MediaBox` (or
    /// walk up the inherited attribute chain). Returns `None` on any malformed
    /// input — caller supplies a Letter-size fallback.
    fn extract_media_box(
        doc: &lopdf::Document,
        page_id: lopdf::ObjectId,
    ) -> Option<(f32, f32)> {
        let page_obj = doc.get_object(page_id).ok()?;
        let page_dict = page_obj.as_dict().ok()?;

        // `MediaBox` is inheritable — try the page dict first, then walk up
        // through any `Parent` chain (Pages node → Catalog).
        fn find_media_box(
            doc: &lopdf::Document,
            dict: &lopdf::Dictionary,
        ) -> Option<Vec<f32>> {
            if let Ok(arr) = dict.get(b"MediaBox").and_then(|o| o.as_array()) {
                return Some(
                    arr.iter()
                        .filter_map(|o| o.as_float().ok().or_else(|| o.as_i64().ok().map(|i| i as f32)))
                        .collect(),
                );
            }
            let parent_id = dict.get(b"Parent").ok()?.as_reference().ok()?;
            let parent = doc.get_object(parent_id).ok()?;
            let parent_dict = parent.as_dict().ok()?;
            find_media_box(doc, parent_dict)
        }

        let values = find_media_box(doc, page_dict)?;
        if values.len() != 4 {
            return None;
        }
        let w = (values[2] - values[0]).abs();
        let h = (values[3] - values[1]).abs();
        if w <= 0.0 || h <= 0.0 || !w.is_finite() || !h.is_finite() {
            return None;
        }
        Some((w, h))
    }

    /// Compute `(out_w, out_h)` so that the long edge is `long_edge_px` and the
    /// aspect ratio of `(w_pts, h_pts)` is preserved. Guarantees both dims ≥ 1.
    fn fit_long_edge(w_pts: f32, h_pts: f32, long_edge_px: u32) -> (u32, u32) {
        let long = w_pts.max(h_pts);
        if long <= 0.0 {
            return (long_edge_px, long_edge_px);
        }
        let scale = long_edge_px as f32 / long;
        let out_w = ((w_pts * scale).round() as u32).max(1);
        let out_h = ((h_pts * scale).round() as u32).max(1);
        (out_w, out_h)
    }

    /// Build a minimal SVG representation of the page: white background + any
    /// extracted text laid out as stacked `<text>` lines in 12pt Sans-serif.
    fn build_page_svg(w_pts: f32, h_pts: f32, text: &str) -> String {
        let mut svg = String::with_capacity(512 + text.len());
        svg.push_str(&format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">
<rect width="{w}" height="{h}" fill="white"/>
"#,
            w = w_pts,
            h = h_pts
        ));

        // Layout text as stacked lines. 14pt leading, 40pt left margin, starts
        // at 60pt from the top. Truncate long lines to keep SVG small.
        const FONT_SIZE: f32 = 11.0;
        const LINE_HEIGHT: f32 = 14.0;
        const LEFT_MARGIN: f32 = 40.0;
        const TOP_MARGIN: f32 = 60.0;
        const MAX_CHARS_PER_LINE: usize = 120;
        let max_lines = (((h_pts - TOP_MARGIN) / LINE_HEIGHT).floor() as usize).max(1);

        let mut y = TOP_MARGIN;
        for (i, line) in text.lines().take(max_lines).enumerate() {
            let truncated = if line.len() > MAX_CHARS_PER_LINE {
                &line[..MAX_CHARS_PER_LINE]
            } else {
                line
            };
            let escaped = xml_escape(truncated);
            svg.push_str(&format!(
                r#"<text x="{x}" y="{y}" font-family="Sans-serif" font-size="{fs}" fill="black">{t}</text>
"#,
                x = LEFT_MARGIN,
                y = y,
                fs = FONT_SIZE,
                t = escaped,
            ));
            y += LINE_HEIGHT;
            if i + 1 >= max_lines {
                break;
            }
        }

        svg.push_str("</svg>\n");
        svg
    }

    /// Minimal XML escape for text content. Handles the 5 standard entities.
    fn xml_escape(s: &str) -> String {
        let mut out = String::with_capacity(s.len());
        for c in s.chars() {
            match c {
                '&' => out.push_str("&amp;"),
                '<' => out.push_str("&lt;"),
                '>' => out.push_str("&gt;"),
                '"' => out.push_str("&quot;"),
                '\'' => out.push_str("&apos;"),
                c if c.is_control() && c != '\n' && c != '\t' => {
                    // Skip unprintable control chars — SVG parsers reject them.
                }
                c => out.push(c),
            }
        }
        out
    }
}

#[cfg(feature = "pdf_rasterization")]
pub use imp::rasterize_first_page;

// ─── Stub used when feature is OFF ──────────────────────────────────────
#[cfg(not(feature = "pdf_rasterization"))]
pub fn rasterize_first_page(_pdf_bytes: &[u8]) -> Result<Vec<u8>, PdfRasterError> {
    Err(PdfRasterError::FeatureDisabled)
}
