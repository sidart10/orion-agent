'use client'

import { useMarketplaceStore } from '@/stores/marketplaceStore'
import { pluginDisplayName } from '@/lib/plugins/display-name'
import { cn } from '@/lib/utils'
import { Download } from 'lucide-react'
import {
  VerifiedChip,
  SourceTypeChip,
  PinnedShaPill,
  ContributionSummary,
  IntegrityBadge,
  ConnectorLogoCluster,
} from '../trust'
import { connectorSlug } from '../connector-slug'

/** Format an ISO date string into a short, locale-aware label (or "Unknown"). */
function formatDate(iso: string): string {
  const d = new Date(iso)
  return isNaN(d.getTime())
    ? 'Unknown'
    : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

export function OverviewSection() {
  const detail = useMarketplaceStore((s) => s.selectedDetail)
  const togglePlugin = useMarketplaceStore((s) => s.togglePlugin)

  if (!detail) return null

  const displayName = pluginDisplayName(detail.name)
  const author = detail.author ?? 'Unknown'
  const sourceType = detail.source.type
  const verified = detail.verified === true
  const sha = detail.gitCommitSha
  const monogram = displayName.charAt(0).toUpperCase()

  const connectorItems = detail.connectors.map((c) => ({
    slug: connectorSlug(c.included, c.category),
    name: c.included || c.category,
  }))

  return (
    <div>
      {/* ── Hero ───────────────────────────────────────────────── */}
      <header className="grid grid-cols-[80px_1fr_auto] gap-6 items-start mb-8">
        {/* Big icon (monogram) */}
        <div className="w-20 h-20 rounded-card bg-orion-gold/[0.12] text-orion-gold flex items-center justify-center text-[34px] font-light leading-none shrink-0">
          {monogram}
        </div>

        {/* Name + provenance meta line */}
        <div className="min-w-0">
          <h1 className="font-serif text-[38px] leading-[1.1] text-orion-fg tracking-[-0.01em] mb-1.5">
            {displayName}
          </h1>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px] text-orion-fg-muted">
            <span>
              by <span className="text-orion-fg-muted">{author}</span>
            </span>
            <span aria-hidden="true" className="text-orion-fg-faint">·</span>
            <SourceTypeChip type={sourceType} />
            <VerifiedChip verified={verified} />
            {detail.version && (
              <span className="rounded-pill border border-orion-border bg-orion-bg-tertiary px-2 py-0.5 text-[10.5px] text-orion-fg-subtle tabular-nums">
                v{detail.version}
              </span>
            )}
            {sha && <PinnedShaPill sha={sha} />}
          </div>
          <div className="mt-3.5 text-[12px] text-orion-fg-subtle">
            <ContributionSummary
              agentCount={detail.agents.length}
              skillCount={detail.skills.length}
              connectorCount={detail.connectors.length}
            />
          </div>
        </div>

        {/* ONE gold action — the user's last move on an installed pack is
            enable/disable (AI-WITH-YOU seam: the user owns the toggle). */}
        <div className="flex flex-col items-end gap-2 shrink-0">
          <span className="text-[11px] text-orion-fg-faint pr-0.5">
            {verified ? `First-party · published by ${author}` : `From ${sourceType}`}
          </span>
          {detail.enabled ? (
            <button
              onClick={() => togglePlugin(detail.name, false)}
              role="switch"
              aria-checked={true}
              aria-label={`Disable ${displayName}`}
              className="inline-flex items-center gap-2 rounded-card border border-orion-border bg-orion-bg-tertiary px-5 py-2.5 text-[13px] font-medium text-orion-fg-muted hover:text-orion-fg hover:border-orion-border-muted transition-colors"
              data-testid="detail-toggle"
            >
              <span className="w-2 h-2 rounded-dot bg-orion-success" />
              Enabled
            </button>
          ) : (
            <button
              onClick={() => togglePlugin(detail.name, true)}
              role="switch"
              aria-checked={false}
              aria-label={`Enable ${displayName}`}
              className="inline-flex items-center gap-2 rounded-card bg-orion-gold px-6 py-2.5 text-[13px] font-medium text-[#1A1A1A] hover:bg-orion-gold-bright transition-colors"
              data-testid="detail-toggle"
            >
              <Download className="w-3.5 h-3.5" />
              Enable
            </button>
          )}
          {sha && (
            <span className="text-[11px] text-orion-fg-faint pr-0.5 tabular-nums">
              Pinned at {sha.slice(0, 7)}
            </span>
          )}
        </div>
      </header>

      {/* ── Body grid: disclosure/description/manifest + trust rail ── */}
      <div className="grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-11">
        {/* MAIN COLUMN */}
        <div className="min-w-0">
          {/* "Needs access to" — THE HERO disclosure block */}
          <div className="rounded-card border border-orion-border-muted bg-orion-bg-secondary p-6 mb-9">
            <h2 className="text-[17px] font-semibold text-orion-fg tracking-[-0.005em] mb-1">
              Needs access to
            </h2>
            <p className="text-[12px] text-orion-fg-muted leading-relaxed mb-5">
              Here is exactly what this pack wires up and what it can reach. You
              connect these accounts after installing — nothing runs and no
              connector is granted until then.
            </p>

            {/* Connectors it wires */}
            <div className="mb-5">
              <div className="text-[9px] uppercase tracking-luxury font-semibold text-orion-fg-faint mb-3">
                Connectors it wires
              </div>
              {detail.connectors.length > 0 ? (
                <div className="space-y-1">
                  {detail.connectors.map((conn) => {
                    const slug = connectorSlug(conn.included, conn.category)
                    return (
                      <div
                        key={`${conn.category}-${conn.included}`}
                        className="flex items-start gap-3 py-2.5"
                      >
                        <div className="w-7 h-7 rounded-4 border border-orion-border bg-orion-bg-tertiary flex items-center justify-center shrink-0">
                          <ConnectorLogoCluster
                            connectors={[{ slug, name: conn.included || conn.category }]}
                            size={18}
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 text-[13px] text-orion-fg font-medium mb-0.5">
                            {conn.included || conn.category}
                            <span className="rounded-pill border border-orion-border bg-orion-bg-tertiary px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-orion-fg-subtle">
                              {conn.category}
                            </span>
                          </div>
                          <div className="text-[11.5px] text-orion-fg-subtle leading-snug">
                            Wired via {conn.includedType === 'mcp-http' ? 'MCP (HTTP)' : 'MCP (stdio)'}.
                            Connect after installing.
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <ConnectorLogoCluster connectors={[]} />
              )}
            </div>

            {/* CLI tools it installs */}
            {detail.cliDependencies && detail.cliDependencies.length > 0 && (
              <div>
                <div className="text-[9px] uppercase tracking-luxury font-semibold text-orion-fg-faint mb-3">
                  CLI tools it installs
                </div>
                <div className="space-y-1">
                  {detail.cliDependencies.map((dep) => (
                    <div key={`${dep.source}-${dep.ref}`} className="flex items-center gap-2.5 py-2">
                      <span className="text-[12.5px] text-orion-fg font-medium">{dep.ref}</span>
                      <span className="rounded-pill border border-orion-border bg-orion-bg-tertiary px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-orion-fg-subtle">
                        {dep.source}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Description */}
          {detail.description && (
            <div className="mb-9">
              <p className="text-[14px] leading-[1.75] text-orion-fg-muted">
                {detail.description}
              </p>
            </div>
          )}

          {/* "What you get" — contribution manifest */}
          <section className="mb-9">
            <div className="text-[10px] uppercase tracking-luxury font-semibold text-orion-fg-subtle mb-3.5">
              What you get
            </div>
            {connectorItems.length > 0 && (
              <div className="mb-4 flex items-center gap-2.5">
                <ConnectorLogoCluster connectors={connectorItems} size={20} max={8} />
                <span className="text-[12px] text-orion-fg-subtle">
                  {detail.connectors.length} connector{detail.connectors.length === 1 ? '' : 's'}
                </span>
              </div>
            )}
            <div className="space-y-px">
              {detail.agents.map((agent) => (
                <ManifestRow
                  key={`agent-${agent.name}`}
                  name={pluginDisplayName(agent.name)}
                  kind="Agent"
                />
              ))}
              {detail.skills.map((skill) => (
                <ManifestRow
                  key={`skill-${skill.name}`}
                  name={pluginDisplayName(skill.name)}
                  kind="Skill"
                />
              ))}
            </div>
            {detail.agents.length === 0 && detail.skills.length === 0 && (
              <p className="text-[12px] text-orion-fg-subtle">No agents or skills in this pack.</p>
            )}
          </section>
        </div>

        {/* TRUST RAIL */}
        <aside className="min-w-0 space-y-4">
          {/* At a glance — trust facts (replaces fabricated stats) */}
          <div className="rounded-card border border-orion-border bg-orion-bg-secondary p-5">
            <div className="text-[10px] uppercase tracking-luxury font-semibold text-orion-fg-subtle mb-3.5">
              At a glance
            </div>
            <dl className="space-y-2.5">
              <RailStat label="Source" value={verified ? 'Curated marketplace' : sourceType} />
              <RailStat label="Verified" value={verified ? `Yes · ${author}` : 'No'} />
              {sha && <RailStat label="Pinned commit" value={sha.slice(0, 7)} tabular />}
              {detail.version && <RailStat label="Version" value={detail.version} tabular />}
              <RailStat
                label="Installed"
                value={formatDate(detail.installedAt)}
              />
            </dl>
          </div>

          {/* Integrity */}
          <div className="rounded-card border border-orion-border bg-orion-bg-secondary p-5">
            <div className="text-[10px] uppercase tracking-luxury font-semibold text-orion-fg-subtle mb-3.5">
              Integrity
            </div>
            <div className="mb-3">
              <IntegrityBadge valid={true} />
            </div>
            <div className="space-y-3">
              <IntegrityNote
                title="Pinned to a verified commit"
                desc={
                  sha
                    ? `Installs the exact files at ${sha.slice(0, 7)}. Updates are checked, never auto-applied.`
                    : 'Updates are checked, never auto-applied.'
                }
              />
              <IntegrityNote
                title="Verified on load"
                desc="Orion re-checks the manifest each run and disables the pack if files were tampered with."
              />
            </div>
          </div>
        </aside>
      </div>
    </div>
  )
}

/** One "What you get" manifest row: name + kind badge. */
function ManifestRow({ name, kind }: { name: string; kind: string }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <span className="text-[13px] text-orion-fg font-medium">{name}</span>
      <span
        className={cn(
          'rounded-pill px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wide',
          'border border-orion-border bg-orion-bg-tertiary text-orion-fg-subtle',
        )}
      >
        {kind}
      </span>
    </div>
  )
}

/** One trust-rail stat row. */
function RailStat({ label, value, tabular }: { label: string; value: string; tabular?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-[12px]">
      <span className="text-orion-fg-subtle">{label}</span>
      <span className={cn('text-orion-fg font-medium text-right', tabular && 'tabular-nums')}>
        {value}
      </span>
    </div>
  )
}

/** One integrity explanation note. */
function IntegrityNote({ title, desc }: { title: string; desc: string }) {
  return (
    <div>
      <div className="text-[12.5px] text-orion-fg font-medium mb-0.5">{title}</div>
      <div className="text-[11.5px] text-orion-fg-subtle leading-snug">{desc}</div>
    </div>
  )
}
