import { invoke } from '@tauri-apps/api/core'

/** Key brand tokens (from tokens.css) for rendering a visual preview. */
export interface DesignSystemPreview {
  bg: string | null
  surface: string | null
  fg: string | null
  muted: string | null
  border: string | null
  accent: string | null
  fontDisplay: string | null
  fontBody: string | null
}

/** One available design system (bundled or user/vault). */
export interface DesignSystemSummary {
  slug: string
  name: string
  category: string | null
  source: 'bundled' | 'user'
  preview: DesignSystemPreview
}

/** A design system plus its raw tokens.css payload (for artifact rendering). */
export interface DesignSystemTokens extends DesignSystemSummary {
  tokensCss: string | null
}

/** List available design systems (bundled + vault, vault-over-bundle). */
export async function listDesignSystems(): Promise<DesignSystemSummary[]> {
  return invoke<DesignSystemSummary[]>('list_design_systems')
}

/** Read a design system's raw tokens.css payload for artifact rendering. */
export async function getDesignSystemTokens(slug: string): Promise<DesignSystemTokens | null> {
  return invoke<DesignSystemTokens | null>('get_design_system_tokens', { slug })
}

/** Read the per-vault default design-system slug ("house style"), or null. */
export async function getDesignSystemDefault(): Promise<string | null> {
  return invoke<string | null>('get_design_system_default')
}

/** Set the per-vault default design system; pass null to clear it. */
export async function setDesignSystemDefault(slug: string | null): Promise<void> {
  await invoke('set_design_system_default', { slug })
}

/** Read a project's design-system override (its active slug), or null. */
export async function getProjectDesignSystem(projectDir: string): Promise<string | null> {
  return invoke<string | null>('get_project_design_system', { projectDir })
}

/** Set a project's design-system override; pass null to clear it (inherit the house style). */
export async function setProjectDesignSystem(
  projectDir: string,
  slug: string | null,
): Promise<void> {
  await invoke('set_project_design_system', { projectDir, slug })
}

// ── D.4 review-gated authoring seam: pending (staged) candidates ─────────────

/** A staged import awaiting accept/reject (D.4). Provenance + self-check shown
 *  in the Settings "Pending" section; the user PROMOTES (accept) or discards. */
export interface PendingDesignSystem {
  slug: string
  name: string
  category: string | null
  /** `{ type, origin }` the brand was imported from (staged provenance). */
  source: { type?: string; origin?: string } | null
  /** Token-capture report. */
  grade: string | null
  score: number | null
  coreSourceBacked: number | null
  coreTokens: number | null
  /** Token-contract self-check rollup. */
  selfCheckOk: boolean
  selfCheckErrorCount: number
  selfCheckWarnCount: number
  /** Brand preview tokens (swatches + fonts) for the review card. */
  preview: DesignSystemPreview
}

/** List staged candidates awaiting review (empty when none). */
export async function listPendingDesignSystems(): Promise<PendingDesignSystem[]> {
  return invoke<PendingDesignSystem[]>('list_pending_design_systems')
}

/** Promote a staged candidate to live (D.4 accept). `force` replaces an existing live slug. */
export async function acceptDesignSystem(slug: string, force = false): Promise<void> {
  await invoke('accept_design_system', { slug, force })
}

/** Discard a staged candidate (D.4 reject). Idempotent. */
export async function rejectDesignSystem(slug: string): Promise<void> {
  await invoke('reject_design_system', { slug })
}
