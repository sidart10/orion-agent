> Last verified against code: **2026-11-11**.

# Theme cascade

This doc traces how a colour reaches a pixel in the Orion webview: which CSS files load and in what order, which block of custom properties wins, how the active theme is chosen and written to `<html>`, and how Tailwind utilities read the result. Read it before you add a theme, add a colour token, or debug a colour that does not match the value you expected. Token names and their intended use are in [orion-design-tokens.md](orion-design-tokens.md) and the token contract [../orion.design.md](../orion.design.md). Layer rules for Tailwind v4 are in [tailwind-v4-conventions.md](tailwind-v4-conventions.md). Design locks are in the repo-root [DESIGN.md](../../../DESIGN.md).

## The short answer

In the running app, `<html>` always carries a `data-orion-theme` attribute, so the colour tokens that render are the OKLch values in `design-system/styles/themes.css`. The hex values in `design-system/styles/globals.css` render only for tokens that `themes.css` does not set (the gold family, the agent identity colours, a few shadcn variables) and as a fallback if the attribute were ever missing.

## 1. Stylesheet entry and load order

`src/app/layout.tsx` imports `./globals.css`. `src/app/globals.css` starts with three imports, in this order:

| Order | Import | Layering | What it contributes |
|-------|--------|----------|---------------------|
| 1 | `design-system/styles/globals.css` | Mostly unlayered | Four hex blocks of custom properties (`:root`, `@media (prefers-color-scheme: dark) :root`, `html.dark`, `html.light`), non-colour tokens (spacing, layout, radius, motion, shadows, fonts), element defaults, the radius reset and carve-outs, keyframes, and component classes in `@layer base` / `@layer components` |
| 2 | `design-system/styles/themes.css` | Unlayered | One block per theme: `html[data-orion-theme="parchment"]` and `html[data-orion-theme="obsidian"]` |
| 3 | `tailwindcss` | Tailwind's own layers | Preflight, the `@theme` variables and every utility |

After the imports, `src/app/globals.css` declares the `dark` custom variant, loads `@tailwindcss/typography` with `@plugin`, maps tokens to utilities in `@theme`, defines `@utility` classes, and adds unlayered overrides for Sonner toasts, `.prose` and ProseMirror focus. It also has `@layer base` blocks: a default `border-color` for every element and the ProseMirror editor styles. `postcss.config.mjs` runs only `@tailwindcss/postcss`. There is no `tailwind.config.*` file; `components.json` points shadcn at `src/app/globals.css` with an empty `tailwind.config`.


## 2. Which declaration wins

All token blocks are unlayered and set custom properties on the same element, `<html>`. The winner is decided by specificity, then source order.

| Selector | File | Specificity | Applies when |
|----------|------|-------------|--------------|
| `:root` | design-system `globals.css` | (0,1,0) | Always |
| `@media (prefers-color-scheme: dark) { :root }` | design-system `globals.css` | (0,1,0), later in source | OS reports dark |
| `html.dark` | design-system `globals.css` | (0,1,1) | Class `dark` on `<html>` |
| `html.light` | design-system `globals.css` | (0,1,1) | Class `light` on `<html>` |
| `html[data-orion-theme="…"]` | `themes.css` | (0,1,1) | Attribute set on `<html>` |

`html[data-orion-theme]` beats both `:root` blocks on specificity. It ties with `html.dark` and `html.light` and wins on source order, because `themes.css` is imported after the design-system `globals.css`. Moving the `themes.css` import above the design-system import in `src/app/globals.css` would make the hex `html.dark` / `html.light` blocks win for every token they share.

Tailwind emits its output, `@theme` variables included, inside cascade layers (see [tailwind-v4-conventions.md](tailwind-v4-conventions.md)), so an unlayered custom property with the same name as a `@theme` variable wins. The `--color-orion-*` names in `@theme` do not collide with any `--orion-*` runtime token.

### What each source supplies once a theme is active

| Token group | Comes from | Notes |
|-------------|-----------|-------|
| 37 themed `--orion-*` colours (backgrounds, surfaces, foregrounds, `--orion-text-*`, borders, status, code, user bubble, badge, scrollbar, `--orion-accent`, `--orion-muted`) | `themes.css` | List them with `rg -o "^  --orion-[a-z0-9-]+" design-system/styles/themes.css`. Both theme blocks set the same names. |
| shadcn bridge: `--background`, `--foreground`, `--card*`, `--popover*`, `--secondary*`, `--muted*`, `--destructive*`, `--border`, `--input` | `themes.css` | HSL triples without `hsl()`; `@theme` wraps them. |
| `--orion-gold`, `--orion-gold-accessible`, `--orion-gold-bright`, `--orion-primary`, `--orion-primary-muted`, `--orion-primary-light` | design-system `globals.css` | Not set by `themes.css`. |
| `--orion-agent-*` identity colours | design-system `globals.css` `:root` and `html.light` | Fixed across themes. |
| shadcn `--primary`, `--primary-foreground`, `--accent`, `--accent-foreground`, `--ring` | design-system `globals.css` | Not set by `themes.css`. |
| Aliases `--orion-fg-2`, `--orion-fg-3`, `--orion-fg-4`, `--orion-bg-2` | design-system `globals.css` | Declared as `var(--orion-fg-muted)` and similar on `<html>`, so they resolve against the themed value that wins on `<html>`. |
| Spacing, layout, radius, motion, shadow, font tokens | design-system `globals.css` `:root` | Theme-invariant. |

`--orion-border-strong` is set only in `themes.css`. No hex block declares it, so it exists only while a `data-orion-theme` attribute is present.

`--orion-accent` is `oklch(0.76 0.14 82)` in both theme blocks, while `--orion-gold` and `--orion-primary` stay `#D4AF37` from the hex blocks.

The Obsidian block carries trailing comments with the sRGB hex each OKLch value converts to. The Parchment block has none; read the OKLch values in `themes.css` directly.

## 3. How the active theme reaches `<html>`

Two signals sit on `<html>` and move together:

- `data-orion-theme="<name>"` selects the `themes.css` block.
- Class `light` or `dark` selects the `html.light` / `html.dark` hex block and drives Tailwind's `dark:` variant, declared in `src/app/globals.css` as `@custom-variant dark (&:where(.dark, .dark *))`.

### Startup sequence

1. `RootLayout` in `src/app/layout.tsx` renders `<html data-orion-theme="parchment" suppressHydrationWarning>` with no `light`/`dark` class.
2. The inline `themeFlashPreventionScript` in `<head>` runs before the body is parsed. It reads `localStorage['orion-theme']`. If the value is a key of its `THEME_TYPES` map (`parchment`, `obsidian`), it sets that attribute and adds the mapped class. Otherwise it reads the legacy key `theme-preference`: `dark` gives `obsidian` + `dark`; anything else gives `parchment` + `light`. If `localStorage` throws, it sets `parchment` + `light`.
3. `ThemeProvider` (`src/components/providers/ThemeProvider.tsx`) mounts and calls `useThemeStore().initializeTheme()` (`src/stores/themeStore.ts`). It resolves the theme name the same way, except that a legacy `theme-preference` of `system` maps to `obsidian` or `parchment` by `prefers-color-scheme`. It then calls `applyTheme(name)`.
4. `applyTheme` calls `applyThemeToDocument(name, true)` in `src/lib/themes.ts`, which:
   1. sets `data-orion-theme` to the theme name,
   2. removes `light` and `dark` and adds the theme's `type`,
   3. sets inline `--orion-font-sans` and `--orion-font-serif` on `<html>` from the theme's `fontBody` / `fontHeading`,
   4. with `persist` true, writes `orion-theme` = name and `theme-preference` = type to `localStorage`, ignoring storage errors.

`getTheme(name)` returns Parchment for an unknown name, so `applyThemeToDocument` never writes an unknown value to the attribute.

### Changing the theme at runtime

| Caller | Call | Persists |
|--------|------|----------|
| Settings, Appearance (`src/components/settings/AppearanceSection.tsx`) | `useThemeStore.setTheme(name)` for each card in `THEMES` | Yes |
| Onboarding appearance step (`src/components/onboarding/wizard/StepAppearance.tsx`) | `setTheme(name)` on click and on Continue; the choice is also saved as `theme_chosen` in onboarding state | Yes |
| Onboarding wizard (`src/components/onboarding/wizard/OnboardingWizard.tsx`) | When the wizard loads, it saves `getCurrentThemeName()` unless the resumed step is `ready`. If the resumed step is neither `appearance` nor `ready`, it calls `applyThemeToDocument('obsidian', false)`; otherwise, if onboarding state holds `theme_chosen`, it calls `setTheme(theme_chosen)`. `restorePersistedTheme` re-applies the saved name with `setTheme` on skip and on effect cleanup; `handleAppearanceAdvance` clears the saved name so the choice made on the appearance step stays | No for the forced Obsidian; yes for `setTheme` calls |

The forced Obsidian goes through `applyThemeToDocument` directly, not the store, so while it is in effect `useThemeStore`'s `activeTheme` and `resolvedTheme` still hold the previous theme.

`setTheme` calls `applyTheme` and stores `activeTheme`, `preference` and `resolvedTheme` (the last two equal the theme's `type`). The store's `setPreference('light' | 'dark' | 'system')` maps to a theme name, calls `setTheme`, then writes the raw preference to `theme-preference` and the store. `ThemeProvider` adds a `prefers-color-scheme` listener only while `preference === 'system'`. `initializeTheme` always sets `preference` to the resolved theme's `type`, so after a reload `preference` is `light` or `dark`. No component under `src/` calls the store's `setPreference`, so in the app `preference` never becomes `system` and the listener is not attached.

At startup the active theme is read from `localStorage` only (`orion-theme`, then the legacy `theme-preference`). The onboarding appearance step also writes `theme_chosen` into onboarding state through the `merge_onboarding_state` Tauri command (`mergeOnboardingState` in `src/lib/onboarding/state-api.ts`); only `OnboardingWizard` reads it back, when it resumes.

`src/lib/themes.ts` also exports `initTheme()` and `getCurrentThemeName()`. `getCurrentThemeName` is used by `AppearanceSection` and the onboarding wizard. Find callers of `initTheme` with `rg -n "initTheme\(" src`.

### Readers of the resolved theme

Components that need light/dark in JavaScript read `useThemeStore((s) => s.resolvedTheme)`. `src/components/canvas/editors/HtmlPreview.tsx` passes the result as `isDark` into the HTML artifact template in `src/lib/canvas/html-artifact-template.ts`. That template runs in an iframe that cannot see the app's CSS, so `buildArtifactTemplate` writes its own `--orion-bg`, `--orion-surface`, `--orion-fg`, `--orion-fg-muted`, `--orion-gold` and `--orion-border` into the iframe: hard-coded hex values picked by `isDark`, or, when an artifact brand is active, the brand's `--bg`, `--surface`, `--fg`, `--muted`, `--accent` and `--border` with those hex values as fallbacks. Those values are separate from `themes.css`. See [canvas-widget-rendering.md](canvas-widget-rendering.md).

## 4. From token to utility class

`src/app/globals.css` `@theme` maps each runtime token to a Tailwind theme variable:

| `@theme` entry | Source | Utility family |
|----------------|--------|----------------|
| `--color-orion-<name>: var(--orion-<name>)` | `--orion-*` tokens | `bg-orion-<name>`, `text-orion-<name>`, `border-orion-<name>` and other colour utilities |
| `--color-orion-badge: var(--orion-badge-bg)`, `--color-orion-agent-bubble: var(--orion-bg)` | Renamed mappings | `bg-orion-badge`, `bg-orion-agent-bubble` |
| `--color-<shadcn>: hsl(var(--<shadcn>))` | shadcn bridge | `bg-background`, `text-foreground`, `border-border`, `ring-ring` |
| `--color-palette-*` | Literal hex / rgba | Command-palette colours; these do not change with the theme |
| `--spacing-*`, `--width-*`, `--radius-*`, `--text-*`, `--font-*`, `--shadow-*`, `--animate-*` | Literals or `var()` of non-colour tokens | Theme-invariant |

A utility only exists if its `--color-*` entry exists in `@theme`. A class such as `bg-orion-new` with no `--color-orion-new` entry produces no CSS and no build error. List the mapped colour utilities with `rg -o "^  --color-orion-[a-z0-9-]+" src/app/globals.css`.

Direct `var(--orion-*)` references in component styles and in `src/app/globals.css` skip `@theme` and read the custom property on `<html>` directly.

## 5. Other theme-dependent CSS

| Rule | File | Behaviour |
|------|------|-----------|
| `html { color; background-color; font-family }` | design-system `globals.css` | Reads `--orion-fg`, `--orion-bg`, `--orion-font-sans`. `<body>` also has `bg-orion-bg text-orion-fg font-sans`. |
| `*, *::before, *::after { transition: background-color 200ms, color 200ms, border-color 200ms, fill 200ms, stroke 200ms }` | design-system `globals.css` | Theme switches cross-fade. Disabled under `prefers-reduced-motion: reduce`. |
| `.prose` variable overrides and `html.dark .prose …` | `src/app/globals.css`, unlayered | Map `--tw-prose-*` to Orion tokens; the dark rules key off the `dark` class. The `html.dark .prose` `ol > li::marker` and `ul > li::marker` rules use a literal `#9CA3AF`. |
| `@layer base { *, ::after, ::before, ::backdrop, ::file-selector-button { border-color } }` | `src/app/globals.css` | Default border colour is `var(--color-gray-200, currentcolor)`. It reads Tailwind's gray palette, not an Orion token, so a bare `border` class without a colour utility does not follow the theme. |
| `[data-sonner-toaster]`, `[data-sonner-toast]` | `src/app/globals.css`, unlayered | Map Sonner's variables and icon colours to Orion tokens. |
| `color-scheme: light dark` | design-system `:root` and the `<meta name="color-scheme">` in `layout.tsx` | Static. No theme code changes it. |
| `html.dark .backdrop` | design-system `globals.css` | Keys off the class, not the attribute. |
| `src/components/ui/chart.tsx` | Component | Its `THEMES` map keys chart colours to `""` (light) and `.dark`. |

## 6. Failure behaviour

| Situation | Result |
|-----------|--------|
| `data-orion-theme` missing or naming a theme with no block | Colours fall back to the hex block selected by the class (`html.light` / `html.dark`), or to `:root` and the `@media` dark block if no class is set. `--orion-border-strong` is undefined, so `border-orion-border-strong` and every `var(--orion-border-strong)` without a fallback lose their colour. |
| Theme block omits a token | That token takes the hex value from the class block. The two systems differ (for example Obsidian `--orion-bg` is `oklch(0.168 0 0)`, `html.dark` `--orion-bg` is `#121212`), so the omission shows as a visible mismatch, not an error. |
| `localStorage` unavailable | Bootstrap script sets Parchment; `initializeTheme` falls back to Parchment; `applyThemeToDocument` still sets the attribute and class and skips the write. |
| A theme name in `localStorage` that the bootstrap's `THEME_TYPES` map lacks | The bootstrap takes the legacy branch, then `initializeTheme` applies the stored theme after mount, so the first paint uses the wrong theme. |
| A legacy `theme-preference` of `system` and no `orion-theme` | The bootstrap paints Parchment; `initializeTheme` then picks by `prefers-color-scheme`, so a dark OS sees Parchment until mount. |
| `var(--x)` where nothing defines `--x` and no fallback is given | The declaration is invalid at computed-value time and the property behaves as unset. |
| A shadcn bridge variable used directly as a colour, such as `1px solid var(--border)` | The variable holds a bare HSL triple (for example `0 0% 90%`), not a colour, so the declaration is invalid at computed-value time and behaves as unset. Wrap it as `hsl(var(--border))`, or use the `--orion-*` token. |

No stylesheet or inline style in `src/` or `design-system/` defines the unprefixed names `--fg`, `--fg-2`, `--fg-3`, `--fg-4`, `--bg-0` to `--bg-3`, `--gold`, `--gold-soft`, `--border-strong`, `--border-2`, `--stroke-edge`, `--stroke-edge-strong`, `--popover-bg`, `--region-tint` or `--region-stroke`. Components under `src/app/memory/`, `src/components/memory/` and `src/components/explore/` reference them. Some references carry a literal fallback; the rest resolve as described in the last row. List them with:

```bash
rg -n "var\(--(fg|fg-[234]|bg-[0-3]|gold|gold-soft|border-strong|border-2|stroke-edge|stroke-edge-strong|popover-bg|region-tint|region-stroke)\b" src
```

The command also matches `src/lib/canvas/html-artifact-template.ts`; that `var(--fg, …)` runs inside the artifact iframe, where the selected design system's injected tokens can define it, and it carries a fallback. The Orion names for these roles are the `--orion-*` tokens (for example `--orion-fg-2`, `--orion-bg-2`, `--orion-border-strong`, `--orion-gold`).

The same components also use the shadcn `--border` without `hsl()`. List those uses with:

```bash
rg -n "[^(]var\(--(background|foreground|card|popover|secondary|muted|accent|destructive|border|input|ring|primary)(-foreground)?\)" src
```

## 7. Guards

`tests/unit/design-system/css-token-sync.spec.ts` parses only design-system `globals.css`. It enforces:

1. `html.dark` declares exactly the same properties and values as `@media (prefers-color-scheme: dark) :root`.
2. `html.light` redeclares every theme-sensitive property of `:root` with the same value. Theme-sensitive means the listed shadcn variables plus every `--orion-*` name not under the spec's `NON_THEMATIC_PREFIXES` list.
3. Neither `html.dark` nor `html.light` declares a property absent from the base blocks.

No test reads `themes.css`, compares the two theme blocks, or checks that `THEMES` in `src/lib/themes.ts` and the bootstrap's `THEME_TYPES` in `src/app/layout.tsx` agree. Confirm with `rg -l "themes\.css|THEME_TYPES" tests`.

## 8. Changing the system safely

### Add a colour token that changes per theme

1. Add it to both `html[data-orion-theme=…]` blocks in `design-system/styles/themes.css`. A token missing from one block falls back to the hex class block in that theme.
2. Add a hex fallback to all four design-system blocks: `:root`, `html.light`, the `@media` dark `:root` block and `html.dark`. Adding it to only some of them fails the sync spec (a `:root` entry without `html.light` breaks invariant 2; a dark entry in only one of the two dark blocks breaks invariant 1). Skipping all four passes the spec but leaves the token undefined whenever no theme attribute is present, as `--orion-border-strong` is today.
3. Add `--color-orion-<name>: var(--orion-<name>)` to `@theme` in `src/app/globals.css` if components use it as a utility class.

### Add a theme-invariant token

Declare it once in design-system `:root`. If the name starts with `--orion-` and is not under a `NON_THEMATIC_PREFIXES` entry in the sync spec, the spec treats it as theme-sensitive and requires it in `html.light` too.

### Add a theme

1. Add an `html[data-orion-theme="<name>"]` block to `themes.css` that sets every name the existing blocks set. Compare with `rg -o "^  --[a-z0-9-]+" design-system/styles/themes.css`.
2. Add `<name>` to the `ThemeName` union and a definition to `THEMES` in `src/lib/themes.ts` (`label`, `type`, `fontBody`, `fontHeading`, `accentPreview`). `type` picks the `light`/`dark` class, and with it the `dark:` variant and the hex fallback block.
3. Add `<name>: '<type>'` to `THEME_TYPES` in `themeFlashPreventionScript` in `src/app/layout.tsx`. Without it, the first paint on every launch uses the legacy branch.
4. Add an entry to `THEME_DESCRIPTIONS` in `src/components/settings/AppearanceSection.tsx` (typed `Record<ThemeName, string>`, so `npx tsc -p tsconfig.src.json --noEmit` reports the gap). The settings grid renders every entry in `THEMES`.
5. `StepAppearance` filters `THEMES` to `parchment` and `obsidian`; widen the filter if onboarding should offer the new theme, and add the theme to its own `THEME_DESCRIPTIONS` (typed `Record<string, string>`, so the compiler does not report a missing entry).
6. `themeStore` maps `light`/`dark`/`system` only to `parchment`/`obsidian`; change those mappings only if the new theme should become a default.

### Remove or rename a theme

Do the steps above in reverse. A stored `orion-theme` value that no longer exists fails the name check in both the bootstrap script (`THEME_TYPES`) and `initializeTheme` (`THEMES`), so both fall through to the legacy `theme-preference` key. `applyThemeToDocument` kept that key equal to the old theme's `type`, so a removed dark theme resolves to Obsidian and a removed light theme to Parchment. `initializeTheme` applies the result through `applyTheme`, which overwrites `orion-theme` with the resolved name.

## Key files

| Path | Owns |
|------|------|
| `src/app/globals.css` | Import order, `dark` custom variant, `@theme` token-to-utility map, `@utility` classes, unlayered prose and Sonner overrides |
| `design-system/styles/globals.css` | Hex token blocks (`:root`, `@media` dark, `html.dark`, `html.light`), non-colour tokens, element defaults, radius reset and carve-outs |
| `design-system/styles/themes.css` | OKLch theme blocks keyed on `html[data-orion-theme]`, the only definition of `--orion-border-strong` |
| `src/lib/themes.ts` | `ThemeName`, `THEMES`, `getTheme`, `applyThemeToDocument`, `applyTheme`, `getCurrentThemeName`, the `orion-theme` storage key |
| `src/stores/themeStore.ts` | `useThemeStore`: `initializeTheme`, `setTheme`, `setPreference`, `resolvedTheme` |
| `src/components/providers/ThemeProvider.tsx` | Calls `initializeTheme` on mount; `prefers-color-scheme` listener in `system` mode |
| `src/app/layout.tsx` | Static `data-orion-theme="parchment"`, `themeFlashPreventionScript`, `color-scheme` meta |
| `src/components/settings/AppearanceSection.tsx` | Settings theme picker |
| `src/components/onboarding/wizard/StepAppearance.tsx`, `OnboardingWizard.tsx` | Onboarding theme choice and the temporary Obsidian override |
| `tests/unit/design-system/css-token-sync.spec.ts` | Sync guard for the four hex blocks |

## Related docs

- [orion-design-tokens.md](orion-design-tokens.md): token names and usage rules
- [../orion.design.md](../orion.design.md): token contract
- [tailwind-v4-conventions.md](tailwind-v4-conventions.md): layer rules, `@theme`, `@utility`
- [canvas-widget-rendering.md](canvas-widget-rendering.md): canvas rendering, including HTML artifacts
- [../../architecture/frontend-stores.md](../../architecture/frontend-stores.md): frontend stores, including `themeStore`
- [../../architecture/onboarding.md](../../architecture/onboarding.md): onboarding flow, including the appearance step
- [../../architecture/design-systems-architecture.md](../../architecture/design-systems-architecture.md): vendored brand design systems for generated artifacts (separate from the app theme)
- [DESIGN.md](../../../DESIGN.md): canonical design truth and locks
