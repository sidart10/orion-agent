/**
 * SettingsSectionHeader — the v3 detail-pane shell.
 *
 * Cardo 32px title + Inter subtitle + optional right-aligned action, inside a
 * centered 820px reading column with 48px/56px padding. Matches the settings
 * sub-page mockups. `categoryLabel` is accepted for call-site compatibility but
 * no longer rendered (the mockups carry no gold eyebrow — gold scarcity).
 */

interface SettingsSectionHeaderProps {
  /** @deprecated retained for call-site compatibility; not rendered. */
  categoryLabel?: string
  title: string
  subtitle?: React.ReactNode
  /** Right-aligned header affordance (e.g. a refresh pill). */
  action?: React.ReactNode
  /** Reading-column width in px (mockups use 760–820). */
  maxWidth?: number
  children?: React.ReactNode
}

export function SettingsSectionHeader({
  title,
  subtitle,
  action,
  maxWidth = 820,
  children,
}: SettingsSectionHeaderProps) {
  return (
    <div className="mx-auto px-14 py-12 pb-20" style={{ maxWidth }}>
      <header className="flex items-end justify-between gap-6 mb-7">
        <div className="min-w-0">
          <h1 className="font-serif text-[32px] leading-[1.1] tracking-[-0.01em] text-orion-fg mb-2">
            {title}
          </h1>
          {subtitle && (
            <p className="text-[13.5px] text-orion-fg-muted max-w-[560px]">
              {subtitle}
            </p>
          )}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </header>
      {children}
    </div>
  )
}
