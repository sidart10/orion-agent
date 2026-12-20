/**
 * Canvas Selection Event Protocol
 *
 * Unified interface all canvas modes emit when user makes a selection.
 * The UniversalSelectionToolbar reads this to show contextual actions.
 */

export type SelectionContentType =
  | 'text'           // Document, code, PDF text
  | 'image-region'   // Rectangular area of an image
  | 'spreadsheet'    // Cell range

export interface TextSelection {
  type: 'text'
  /** The selected text content */
  text: string
  /** Source mode for display context */
  sourceMode: 'document' | 'code' | 'pdf'
  /** Optional: markdown-formatted version (from Tiptap) */
  markdown?: string
  /** Optional: HTML version */
  html?: string
}

export interface ImageRegionSelection {
  type: 'image-region'
  /**
   * @deprecated T1 visual annotation mode replaces image-region marquee as the
   * image editing/send contract. Kept until the image surface is fully migrated.
   */
  /** Absolute path to the source image file */
  imagePath: string
  /** Crop rectangle in natural image coordinates (px) */
  region: { x: number; y: number; width: number; height: number }
  /** Base64-encoded cropped image data (generated on selection confirm) */
  croppedBase64?: string
  /** MIME type of the cropped image */
  mimeType?: string
}

export interface SpreadsheetSelection {
  type: 'spreadsheet'
  /** Selected cell range as text (e.g., "A1:C5") */
  rangeLabel: string
  /** Tab-separated text representation */
  text: string
  /** Structured data: array of row objects */
  rows: Array<Record<string, string>>
  /** Column headers */
  headers: string[]
}

export type SelectionEvent =
  | TextSelection
  | ImageRegionSelection
  | SpreadsheetSelection

/** Toolbar actions available for each selection type */
export interface SelectionToolbarActions {
  sendToChat: boolean
  copy: boolean
  editWithAI: boolean    // image-region only
  formatText: boolean    // text selections in document mode only
}

/** Get available actions for a selection type */
export function getActionsForSelection(sel: SelectionEvent): SelectionToolbarActions {
  return {
    sendToChat: true,                          // Always available
    copy: true,                                // Always available
    editWithAI: sel.type === 'image-region',   // Image regions only
    formatText: sel.type === 'text' && sel.sourceMode === 'document',
  }
}

/**
 * Virtual element for Floating UI positioning.
 * Represents the bounding rect of the current selection.
 */
export interface SelectionRect {
  x: number
  y: number
  width: number
  height: number
}
