/**
 * Canvas Library - Barrel Export
 * Epic 7: Unified Canvas System
 */

export { isCanvasEditable, getCanvasMode, getCanvasModeForFile, getCanvasModeOrFallback, getExtension, extensionToShikiLang, DIRECT_OPEN_EXTENSIONS } from './file-router'
export { readCanvasFile, writeCanvasFile } from './file-io'
export type { FileReadResult } from './file-io'
export { parseSpreadsheet, writeSpreadsheet, workbookToJson } from './spreadsheet-io'
export type { WorkbookData, SheetData } from './spreadsheet-io'
export { saveCanvasState, loadCanvasState, deleteCanvasState } from './canvas-persistence'
export type { CanvasStateToPersist } from './canvas-persistence'
