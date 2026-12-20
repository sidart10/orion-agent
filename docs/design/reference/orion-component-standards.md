> Last verified against code: **2026-11-11**.

# Orion Component Standards

The patterns UI code uses for buttons, status, hover, radius, banners and section headers. Token choice is in [orion-design-tokens.md](orion-design-tokens.md); the visual intent behind each rule is in repo-root `DESIGN.md`.

## Rule 1: Use Design System Components, Not Raw HTML

| HTML Element | Use Instead | Import |
|-------------|-------------|--------|
| `<button>` | `<Button variant="..." size="...">` | `@/components/ui` |
| Status badge | `<Badge variant="success\|error\|warning\|info\|active\|muted\|gold\|outline\|default">` | `@/components/ui` |
| Tag / chip | `<Pill variant="default\|gold\|status-active\|status-running\|status-error">` (+ `PillDot`) | `@/components/ui` |
| Section header | `<SectionLabel showLine={false}>` (see Rule 6) | `@/components/ui` |
| Alert/warning box | `<Alert variant="warning\|error\|success\|info\|default">` (see Rule 5) | `@/components/ui` |

Full primitive list: `src/components/ui/index.ts` (it exports every primitive except `chart`).

Enforcement covers `src/components/ui` only (`npm run design:primitives-lint` and the `brand-gate-check` workflow; every gate is listed in [design-gates.md](design-gates.md)). Many components outside that directory still render a raw `<button>`; new code uses the primitive.

### Button Variants

Shipped values from `src/components/ui/button.tsx` (the file marks the sizing "D4 locked"; `DESIGN.md` §10 and §15 #4):

| Variant | When |
|---------|------|
| `default` | Primary action (gold bg, `#1A1A1A` text) — max one per view |
| `secondary` | Secondary action (gold border + gold text) |
| `tertiary` | Ghost/subtle action (underlined `fg` text, gold on hover) |
| `destructive` | Destructive action (red text) |

| Size | Height |
|------|------|
| `default` | 36px (`h-9 px-4 py-2`, 12.5px) |
| `sm` | 32px (`h-8 px-3`, 11px) |
| `lg` | 40px (`h-10 px-5`) |
| `icon` | 28×28px (`h-7 w-7`) |

```tsx
// WRONG — raw <button> with inline styles
<button className="px-4 py-2 bg-blue-600 text-white hover:bg-blue-500 rounded">
  Save
</button>

// RIGHT — design system component
<Button variant="default" onClick={handleSave}>Save</Button>

// RIGHT — icon button
<Button size="icon" variant="tertiary" onClick={handleClose}>
  <XIcon className="w-4 h-4" />
</Button>

// RIGHT — destructive
<Button variant="destructive" onClick={handleDisconnect}>Disconnect</Button>
```

## Rule 2: Status Indicator Pattern

Use a `*_STYLES` constant object that maps status → Orion tokens:

```tsx
const STATUS_STYLES = {
  ok:      { bg: 'bg-orion-success/20', text: 'text-orion-success', dot: 'bg-orion-success' },
  error:   { bg: 'bg-orion-error/20',   text: 'text-orion-error',   dot: 'bg-orion-error' },
  warning: { bg: 'bg-orion-warning/20', text: 'text-orion-warning', dot: 'bg-orion-warning' },
  active:  { bg: 'bg-orion-gold/20',    text: 'text-orion-gold',    dot: 'bg-orion-gold' },
  muted:   { bg: 'bg-orion-fg-muted/20', text: 'text-orion-fg-muted', dot: 'bg-orion-fg-muted/50' },
} as const

// Status dot:   <span className={`w-2 h-2 rounded-dot ${STATUS_STYLES[status].dot}`} />
// Status badge: <span className={`px-2 py-0.5 text-xs font-medium ${style.bg} ${style.text}`}>
```

**Pattern:** Background = token at `/20` opacity. Text = full strength. Dot = full strength (or `/50` for muted), always with `rounded-dot` (Rule 4).

## Rule 3: Canonical Hover Patterns

The four patterns from `DESIGN.md` §10 ("Canonical hover patterns"):

```tsx
// A — Ghost icon button (most common)
"text-orion-fg-muted hover:text-orion-fg transition-colors"

// B — Interactive row/surface
"hover:bg-orion-gold/[0.04] transition-colors duration-100"

// C — Gold emphasis (nav items, active states)
"hover:bg-orion-gold/20 hover:text-orion-gold"

// D — Faint ghost (secondary controls)
"text-orion-fg-subtle hover:text-orion-fg-muted transition-colors"
```

`DESIGN.md` §10 "Cards & rows" also allows `hover:bg-orion-bg-tertiary` on list rows. The `item-hover` (`rgba(255, 255, 255, 0.02)`) and `attn-hover` `@utility` classes in `src/app/globals.css` have no component users (`rg -n '\b(item-hover|attn-hover)\b' src`). Other hover tints in shipped code are drift (`DESIGN.md` §10 "Known drift", §15 #12). Hover changes color/background, never size.

## Rule 4: Radius — sharp by default, BUT use the Orion carve-out classes for round things

`design-system/styles/globals.css` sets `border-radius: 0 !important` on every element (`*, *::before, *::after`). **Tailwind's own `rounded-*` utilities are silently stripped** — `rounded-full`, `rounded-lg`, `rounded-md`, `rounded-[9999px]`, `rounded-[6px]` all do nothing.

Dots are circles, tags are pills, cards and menus have radius. These come from **carve-out classes** defined as unlayered `[class~="…"]` attribute selectors in `design-system/styles/globals.css`; they beat the universal reset on specificity (0,1,0 > 0,0,0). Use these class names, never the Tailwind `rounded-*` equivalents. Why they are attribute selectors: [tailwind-v4-conventions.md](tailwind-v4-conventions.md).

| Need | Use this class | Renders | NEVER use |
|------|----------------|---------|-----------|
| Status dot (project/session/automation/agent) | `rounded-dot` | `border-radius: 50%` → **circle** | `rounded-full`, `rounded-[Npx]` (→ square) |
| Tag / chip / count pill | `rounded-pill` | `border-radius: 100px` | `rounded-full` |
| Card / panel / elevated surface | `rounded-card` | 8px | `rounded-lg`/`rounded-xl` |
| Small UI chrome (kbd/chips 2–3, composer 4, nav item 5, menu 6, popover/hero CTA 10–12) | `rounded-2`, `-3`, `-4`, `-5`, `-6`, `-10`, `-12` (no other sizes exist) | 2–12px | `rounded-sm`/`rounded-md` |
| User chat bubble | `rounded-userbubble` | `12px 12px 2px 12px` | — |
| Explicit override | `sharp` / `round` (`@utility` in `src/app/globals.css`) | 0 / 9999px | — |

Rounded without any class:
- ARIA overlays: `[role="listbox"]`, `[role="menu"]`, `[role="tooltip"]` → 8px (unlayered attribute selectors placed before the carve-outs, so an explicit `rounded-N` class still wins).
- `.animate-spin` (spinners) and `.timeline-dot` → 9999px via `@layer base` with `!important`.
- Inside a `[data-pptx-slide]` subtree, `src/app/globals.css` sets `border-radius: revert !important`, so library-generated slide shapes keep their own radius.

```tsx
// WRONG — Tailwind rounded-* is stripped → a SQUARE dot / square tag
<span className="w-1.5 h-1.5 rounded-full bg-orion-gold" />        // square!
<span className="px-2 py-0.5 rounded-md bg-orion-gold/10">Tag</span> // square!

// RIGHT — Orion carve-out classes → real circle / pill
<span className="w-1.5 h-1.5 rounded-dot bg-orion-gold" />
<span className="px-2 py-0.5 rounded-pill bg-orion-gold/10 text-orion-gold">Tag</span>

// RIGHT — structural containers stay sharp (the default; add nothing)
<div className="bg-orion-surface p-4">
```

**Reference:** `src/components/sidebar/sessionRowState.tsx` ("Dots use `rounded-dot` — never `rounded-full`"); the carve-out block in `design-system/styles/globals.css` (search `[class~="rounded-dot"]`). Some shipped components still use `rounded-full` and render square corners (`rg -l 'rounded-full' src/components`). **Verify in the live app** when you add any dot or pill — a stripped `rounded-full` looks fine in code and renders as a square.

## Rule 5: Warning/Error Banner Pattern

Use `<Alert>` from `@/components/ui`; its `warning`, `error`, `success` and `info` variants apply the token pattern (`src/components/ui/alert.tsx`). The equivalent hand-written classes:

```tsx
// Warning banner
<div className="bg-orion-warning/10 border border-orion-warning/30 px-4 py-3">
  <p className="text-sm text-orion-warning">Warning message</p>
</div>

// Error banner
<div className="bg-orion-error/10 border border-orion-error/30 px-4 py-3">
  <p className="text-sm text-orion-error">Error message</p>
</div>
```

## Rule 6: Section Headers — label only, no trailing line

Section labels are 10px Inter 600, uppercase, letter-spacing ≥0.1em, faint fg (`DESIGN.md` §4). **No trailing hairline or gradient rule** — `DESIGN.md` §2 and §7 ban label+flex-line section dividers as decorative lines.

```tsx
<SectionLabel showLine={false}>Section Title</SectionLabel>
```

Drift: the `SectionLabel` primitive (`src/components/ui/section-label.tsx`) defaults to `showLine = true` (a `bg-gradient-to-r` hairline), and `src/components/chat/LaunchpadView.tsx` has a local `SectionLabel` that always draws it. `DESIGN.md` wins: pass `showLine={false}`.

## Rule 7: Test Assertions Must Match Tokens

When changing class names from raw Tailwind to Orion tokens, grep the tests for the old class names:

```bash
grep -rn "text-red-400\|bg-green-500\|border-gray-200" tests/
```

Update every `toHaveClass()`, `toContain()`, and `toMatch()` assertion.

## Gold Button Text Contrast

Text on gold is always `#1A1A1A`, never white (`DESIGN.md` §2, "Text on gold"):

```tsx
// WRONG — white on gold fails WCAG AA
className="bg-orion-gold text-white"

// RIGHT — accessible
className="bg-orion-gold text-[#1A1A1A]"

// BEST — use the Button component (handles this automatically)
<Button variant="default">Action</Button>  // gold bg + #1A1A1A text built in
```

## Reference implementations

- `src/components/settings/CronRunHistory.tsx` — `STATUS_STYLES` (keys `bg` / `text` / `label`) and status dots with `rounded-dot`.
- `src/components/sidebar/sessionRowState.tsx` — session-row dots.
- `src/components/ui/pill.tsx` — `Pill` with `rounded-pill`, `PillDot` with `rounded-dot`.

## Related docs

- [orion-design-tokens.md](orion-design-tokens.md): the token contract these patterns consume
- [tailwind-v4-conventions.md](tailwind-v4-conventions.md): `@theme`, CSS layers and why the radius carve-outs are unlayered
- [design-gates.md](design-gates.md): what `design:primitives-lint` and the brand gate check
- [theme-cascade.md](theme-cascade.md): which token layer renders in each theme
- [motion-conventions.md](motion-conventions.md): motion rules; hover stays CSS
- [icons.md](icons.md): icon sources and sizes
