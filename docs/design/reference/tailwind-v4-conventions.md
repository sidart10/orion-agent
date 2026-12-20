> Last verified against code: **2026-11-11**.

# Tailwind v4 Conventions

Orion runs Tailwind CSS v4 (`tailwindcss` and `@tailwindcss/postcss` ^4.3 in `package.json`). There is no `tailwind.config.*`: configuration lives in CSS, in `src/app/globals.css`. Tailwind v4 emits its output into cascade layers (`@layer theme`, `base`, `components`, `utilities`), which changes how hand-written CSS interacts with utilities.

## Critical: CSS Layer Cascade

`src/app/globals.css` imports, in order, `design-system/styles/globals.css`, `design-system/styles/themes.css` and `tailwindcss`. Any of the design-system CSS that is not inside a `@layer` is unlayered.

For normal (non-`!important`) declarations, **unlayered styles beat all layered styles** regardless of specificity, so an unlayered rule clobbers Tailwind utilities.

For `!important` declarations the order inverts: a layered `!important` beats an unlayered `!important`. The `.animate-spin` and `.timeline-dot` radius carve-outs rely on this: they sit in `@layer base` with `!important` and still beat the unlayered `* { border-radius: 0 !important }` reset. The comments above those blocks in `design-system/styles/globals.css` state the same rule.

### The Bug Pattern

```css
/* design-system/styles/globals.css — imported before tailwindcss */
h3 { font-size: 48px; }                          /* unlayered */

/* Tailwind v4 — all output is layered */
@layer utilities { .text-sm { font-size: 14px; } }  /* layered, LOSES */
```

Result: `<h3 className="text-sm">` renders at 48px, not 14px. The shipped `h1`–`h6` rules sit in `@layer base` for this reason.

### Rules for design-system CSS

| CSS Pattern | Layer Requirement | Why |
|-------------|-------------------|-----|
| Element selectors (`h1`, `button`, `a`) | `@layer base { ... }` | Must be overridable by utilities |
| Custom classes (`.serif`, `.text-display`, `.tracking-*`, component classes) | `@layer components { ... }` | Otherwise they shadow utilities |
| New utility-style classes | `@utility` block in `src/app/globals.css`, with a name outside Tailwind's built-in namespaces (see the radius note below) | Emitted into `@layer utilities` like any Tailwind utility |
| `:root` / `html` variable declarations | No layer needed | Custom-property declarations do not conflict with utilities |

Two specs enforce this and fail with a pointer to this doc:
- `tests/unit/design-system/unlayered-selectors.spec.ts` — `h1`–`h6` sit in `@layer base`, and no audited element selector appears outside `@layer base` in `design-system/styles/globals.css` (`html`, `body`, `:root`, `*`, pseudo-elements and class-scoped selectors are exempt).
- `tests/unit/design-system/css-layer-components.spec.ts` — the listed component, animation, typography and layout classes sit inside `@layer components` or `@layer base`.

### When Adding CSS to `design-system/styles/globals.css`

1. **Element selectors** (h1, h2, button, input, etc.) → wrap in `@layer base`
2. **Component classes** → wrap in `@layer components`, or prefer an `@utility` block in `src/app/globals.css`
3. **CSS custom properties** on `:root` → no layer needed

### Why the radius carve-outs are attribute selectors

Per the comment above the carve-out block in `design-system/styles/globals.css`, a `@utility rounded-card` block or a plain `.rounded-card { }` rule does not reach the output: the name collides with Tailwind's built-in `rounded-*` namespace. The carve-outs are therefore unlayered `[class~="rounded-card"]` attribute selectors with `!important`. Both they and the `* { border-radius: 0 !important }` reset are unlayered and important, so specificity decides, and the attribute selector wins (0,1,0 over 0,0,0). The `.rounded-card`, `.rounded-pill` and `.rounded-dot` rules repeated in `@layer base` further down the file are not what the carve-outs rely on. The class list is in [orion-component-standards.md](orion-component-standards.md) Rule 4.

## Utility Class Names (v4 Renames)

| v3 (old) | v4 (current) |
|----------|-------------|
| `flex-shrink-0` | `shrink-0` |
| `flex-grow` | `grow` |
| `outline-none` | `outline-hidden` |
| `shadow-sm` | `shadow-xs` |
| `shadow` | `shadow-sm` (shifted) |
| `rounded-sm` | `rounded-xs` |
| `rounded` | `rounded-sm` (shifted) |
| `backdrop-blur-sm` | `backdrop-blur-xs` |
| `origin-[--var]` | `origin-(--var)` (parens not brackets for vars) |

Use the v4 names in new code. Some components still carry v3 names; list them with `rg -n '\b(outline-none|flex-shrink-0)\b' src`.

`tailwind-merge` (^3.6) handles the v4 names. Tailwind's `rounded-*` utilities are stripped by the global radius reset anyway — use Orion's carve-out classes (`orion-component-standards.md` Rule 4).

## CSS Config Architecture

| What | Where | Notes |
|------|-------|-------|
| Custom theme tokens | `src/app/globals.css` → `@theme { }` | Additive — extends defaults, doesn't replace |
| Custom variants | `@custom-variant dark (&:where(.dark, .dark *))` | Replaces `darkMode: 'class'`. The variant exists, but components do not use `dark:` — tokens auto-adapt (`orion-design-tokens.md`; `DESIGN.md` §3.6) |
| Plugins | `@plugin "@tailwindcss/typography"` | Replaces `plugins: []` in config |
| Custom utilities | `@utility name { }` blocks in `src/app/globals.css` | Replaces `addUtilities()` in a plugin |
| PostCSS | `postcss.config.mjs` → `@tailwindcss/postcss` | Single plugin; no `tailwindcss` + `autoprefixer` pair |
| shadcn config | `components.json` → `"config": ""`, `"css": "src/app/globals.css"` | Empty string, not a path to a config file |

## `@theme` Gotchas

1. **Additive by default** — `--text-xs: 10px` overrides just `text-xs`, keeps all other defaults
2. **Circular var() refs** — don't put `--tracking-luxury: var(--tracking-luxury)` in `@theme` (it references itself). The shipped value is the literal `--tracking-luxury: 0.15em`
3. **`--line-height` suffix** — `--text-xs--line-height: 1.4` sets the paired line-height for `text-xs`

## Test Patterns

- There is no `tailwind.config.ts` to import. Tests read the `@theme` block of `src/app/globals.css` instead.
- Class name assertions use v4 names (`outline-hidden`, not `outline-none`).
- Baseline comparison: run the suite on `main` and on your branch (separate worktrees — never a bare `git stash` / `pop`, the stash stack is shared) to isolate regressions. Vitest carries pre-existing failures (`AGENTS.md` → Testing).

## Related docs

- [theme-cascade.md](theme-cascade.md): stylesheet import order, which token block wins, `@theme` to utility mapping
- [orion-design-tokens.md](orion-design-tokens.md): which `orion-*` utility to use for a colour
- [orion-component-standards.md](orion-component-standards.md): radius carve-out classes (Rule 4)
- [design-gates.md](design-gates.md): the specs and lints that enforce the layer rules
- [DESIGN.md](../../../DESIGN.md): §6 Radius and the design locks
