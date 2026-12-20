/**
 * Derive a brand-logo slug from a connector's tool name.
 *
 * `ConnectorEntry.included` is the concrete tool name (e.g. "Gmail",
 * "Google Calendar", "GitHub PRs"). ConnectorLogo (`src/components/studio/
 * ConnectorLogo.tsx`) resolves logos by slug (case-insensitive) against its
 * MONO/COLOR maps, whose multi-word keys are HYPHENATED (e.g. `google-calendar`,
 * `google-drive`). So the canonical slug lowercases, then collapses every run of
 * non-alphanumerics to a single hyphen and trims stray hyphens — producing the
 * exact hyphenated form the resolver knows. Unknown names fall back to a
 * monogram tile downstream — never a fabricated brand mark.
 *
 * This is the SINGLE source of truth for connector → logo slug derivation.
 * `install-data.ts::slugForConnector` re-exports this function so both the
 * detail sections (ConnectorsSection, OverviewSection) and the install dialog
 * agree on the slug — `googlecalendar` (no hyphen) would NOT resolve.
 *
 * Pure: string in -> slug out. No data fetching.
 */
export function connectorSlug(included: string | undefined, category?: string): string {
  const raw = (included ?? category ?? '').trim()
  if (!raw) return ''
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}
