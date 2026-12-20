/**
 * Canvas Editors - Barrel Export
 * Epic 7: Unified Canvas System
 *
 * NOTE: Only EditorToolbar and editor types are exported from this barrel.
 * The actual editor components (TiptapEditor, CodePreview, SpreadsheetViewer,
 * PdfPreview, HtmlPreview, PptxViewer, FallbackPreview) are loaded via
 * React.lazy() in CanvasPanel.tsx intentionally — this keeps the initial
 * bundle size small by code-splitting heavy editor dependencies.
 */

export { EditorToolbar } from './EditorToolbar'
export type { EditorFormat, EditorContentOutput, TiptapEditorProps } from './TiptapEditor'
