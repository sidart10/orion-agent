/**
 * Memory components barrel.
 *
 * Shared across ISS-20260419-017 (Backlinks / Connections Rail),
 * ISS-20260419-020 (Memory Query / FilterChipBar), and ISS-20260419-019
 * (Local Graph). Each issue APPENDS its exports — never overwrite.
 */

// ─── ISS-20260419-020 (S-2) ───
export { FilterChipBar, type FilterChipBarProps } from "./FilterChipBar";

// ─── ISS-20260419-017 (S-1) ───
export {
  ConnectionsRail,
  type ConnectionsRailProps,
  type ConnectionsRailEntityType,
  provenanceLine,
} from "./ConnectionsRail";

// ─── ISS-20260419-019 (S-5) ───
export { LocalGraph, type LocalGraphProps } from "./LocalGraph";

// ─── ISS-20260419-021 (S-6) ───
export {
  SurroundingPopover,
  type SurroundingPopoverProps,
  type SurroundingPopoverState,
} from "./SurroundingPopover";

// ─── ISS-20260419-022 (S-8) — Ask the Archive ───
export { AskArchive, type AskArchiveProps } from "./AskArchive";
export { AnswerProse, type AnswerProseProps } from "./AnswerProse";
export {
  CitationFootnotes,
  type CitationFootnotesProps,
} from "./CitationFootnotes";
