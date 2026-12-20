> Last verified against code: **2026-11-11**.

# Icons

This doc describes how icons are rendered in the Orion app UI: which libraries supply them, the shared wrappers and what they set, how third-party brand logos are resolved, where the desktop app icons live, and how to add an icon. It is for anyone touching UI code. The design rules for icons (Lucide only, stroke weight, gold usage, the semantic icon map) live in root [`DESIGN.md`](../../../DESIGN.md) §9; this doc covers the mechanics behind them. Shared primitives are covered in [orion-component-standards.md](orion-component-standards.md), color tokens in [orion-design-tokens.md](orion-design-tokens.md). Generated HTML artifacts in the canvas do not use the app's icon packages: the artifact template in `src/lib/canvas/html-artifact-template.ts` loads a version-pinned Lucide UMD build from unpkg and calls `lucide.createIcons()` inside the artifact. Canvas rendering itself is covered in [canvas-widget-rendering.md](canvas-widget-rendering.md).

## Libraries and versions

| Package | Role | Declared in |
|---|---|---|
| `lucide-react` | All in-app UI icons, imported as React components | `package.json` `dependencies` |
| `@iconify/react` | Renders icons by string id (`logos:slack-icon`, `lucide:check`) and offline icon data objects | `package.json` `dependencies` |
| `@iconify-icons/simple-icons` | Per-icon Simple Icons data modules, bundled at build time | `package.json` `dependencies` |
| `@iconify/types` | The `IconifyIcon` type used by `AppLogo` and `ConnectorLogo` | transitive; not a direct dependency |

`package.json` holds the semver ranges; the installed versions are pinned in `package-lock.json`. Read both with:

```bash
rg -n "lucide-react|@iconify" package.json
rg -n -A1 "\"node_modules/(lucide-react|@iconify/react|@iconify-icons/simple-icons|@iconify/types)\": \{" package-lock.json
```

Two config files also name Lucide: `next.config.ts` lists `lucide-react` in `experimental.optimizePackageImports`, and `components.json` sets `"iconLibrary": "lucide"`, so primitives generated with the shadcn CLI import from `lucide-react`.

No lint gate checks icon imports. `npm run design:primitives-lint` (`scripts/design-primitives-lint.mjs`) checks token rules (raw Tailwind colors, `dark:` variants, undefined `orion-*` tokens) in `src/components/ui` only; it does not look at icon libraries, sizes or stroke widths.

## In-app icons: direct Lucide imports

The normal pattern is a direct named import from `lucide-react`, rendered as a component with Tailwind size classes or a `size` prop. List the files that do this:

```bash
rg -l "from ['\"]lucide-react['\"]" src -g '!*.stories.tsx' -g '!*.spec.*'
```

A direct import gets Lucide's own default stroke width. Files that want the Orion weight pass `strokeWidth={1.5}` themselves; list them with `rg -l "strokeWidth=\{1\.5\}" src -g '!*.stories.tsx' -g '!*.spec.*'`. Nothing enforces this, so a direct import that omits the prop renders at Lucide's default weight.

Color comes from a Tailwind text color class, set either on the icon itself or on an ancestor. For example, `SidebarNavItem` sets `text-orion-fg-muted` on the row and `text-orion-gold` when active, and passes no color to the icon; `src/components/context/FileActionMenu.tsx` puts `text-orion-fg-muted` (and `strokeWidth={1.8}`) on the icon directly.

### Sidebar navigation icons

`src/components/sidebar/SidebarNavItem.tsx` maps nav labels to Lucide components in `ICON_MAP`. The lookup is by the exact `label` string; an unknown label falls back to `Folder`. The icon renders inside a 15px box at `opacity-90` when the sidebar is expanded, and a 24px (`w-6 h-6`) box when collapsed. The current assignments are the `ICON_MAP` object itself; `DESIGN.md` §9 carries the canonical table.

## The `<Icon>` wrapper

`src/components/ui/icon.tsx` exports `Icon` (re-exported from the `src/components/ui/index.ts` barrel). It takes a `LucideIcon` component and sets:

| Prop | Values | Default |
|---|---|---|
| `size` | `xs` 12px, `sm` 16px, `default` 14px, `md` 20px, `lg` 24px | `md` |
| `color` | `default` (`text-orion-fg`), `muted` (`text-orion-fg-muted`), `active` (`text-orion-gold`), `disabled` (`text-orion-fg-faint`) | `default` |
| `strokeWidth` | always `1.5`, overridable by passing `strokeWidth` (spread props win) | `1.5` |
| `aria-hidden` | `true` unless set to `false`; pass `aria-label` when the icon carries meaning | `true` |

The component comment marks `default` (14px) as the size to prefer for new code. Find its users:

```bash
rg -n "import \{[^}]*\bIcon\b[^}]*\} from ['\"]@/components/ui|from ['\"]@/components/ui/icon['\"]" src
```

## The icon catalog module

`src/lib/icon-catalog.ts` exports `icons`, a `const` object grouping a small set of Lucide components into four categories (`navigation`, `actions`, `gtd`, `status`), plus the `IconCategory` and `IconName<T>` types. No component imports it; its only importer is `tests/unit/lib/icon-catalog.spec.ts`. Check with `rg -n "icon-catalog" src tests`. Adding an icon to the catalog does not make it appear anywhere; components import from `lucide-react` directly.

## Iconify: brand logos and string-named icons

Iconify is used in two modes, which behave differently.

| Mode | Import | How the icon data arrives | Used by |
|---|---|---|---|
| Offline | `Icon` from `@iconify/react/offline` | An `IconifyIcon` data object imported from `@iconify-icons/simple-icons/<name>` and bundled | `src/components/settings/AppLogo.tsx`, `src/components/studio/ConnectorLogo.tsx` |
| By string id | `Icon` from `@iconify/react`, or the `IconifyIcon` wrapper in `src/components/ui/IconifyIcon.tsx` | A string such as `logos:slack-icon` or `lucide:check`; no icon set is registered locally (see the command below) | `chat/ActivityStreamV3/ToolItemV3.tsx`, `chat/ActivityStreamV3/ActivityStreamV3.tsx`, `chat/ActivityStreamV3/QuestionItemV3.tsx`, `context/TodoPanel.tsx`, `context/WorkflowProgress.tsx` |

List every Iconify importer with `rg -l "from ['\"]@iconify/react" src`, and every Iconify string id in `src` (render sites, the integrations registry, the service-catalog schema and migration, and the `iconifyIcon` fields of the generated `src/lib/generated/cli-registry.json`) with `rg -n "(lucide|logos|simple-icons|mdi):[a-z0-9]" src`. `rg -n "addCollection|addIcon" src` prints nothing: the app registers no Iconify icon data, so string ids are resolved by `@iconify/react` itself.

The unit test `tests/unit/components/ui/IconifyIcon.spec.tsx` mocks `@iconify/react` so that rendering by string id makes no network request under test.

### `IconifyIcon` wrapper

`src/components/ui/IconifyIcon.tsx` wraps the by-string-id `Icon`. It accepts `icon` (string id), `className`, `width` and `height`, adds `inline-block`, and always sets `aria-hidden="true"`. It is exported from the `src/components/ui` barrel.

### Activity stream tool logos

`src/components/chat/ActivityStreamV3/utils/toolLogos.ts` maps tool names to Iconify string ids:

- `TOOL_LOGO_MAP` is built from `INTEGRATIONS` in `src/lib/integrations.ts` (each entry's `iconifyIcon`) plus a few standalone MCP server entries.
- `getToolLogo(toolName)` lowercases the name, strips `_` and `-`, and returns the first map entry whose normalized key is a substring of it, or `null`.
- `CLI_TOOL_LOGOS` maps `ccw cli --tool` values to ids; `ORION_CLI_GROUPS` maps `orion <group>` commands to a label and a `lucide:*` id.

`ToolItemV3` picks `cliLogoIcon || orionLogoIcon || getToolLogo(name)` and renders it through `IconifyIcon` when non-null. `ActivityStreamV3` collects the distinct `getToolLogo` results of the visible tool items (`getExternalLogos`) and shows at most three in `ActivitySummaryRow`, the toggle row above the item list. The CLI and `orion <group>` logos appear only on the individual tool rows.

The same `iconifyIcon` strings are also written to the `iconify_icon` column of the service catalog cache (`src/lib/ipc/catalog-reconciler.ts` passes them to `upsertCatalog` in `src/lib/ipc/connection-cache.ts`; schema `src/db/schema/serviceCatalog.ts`) and passed through as `icon` by `src/hooks/useCapabilities.ts`.

### `AppLogo` (Settings)

`src/components/settings/AppLogo.tsx` renders a service logo for a `slug`, used by `src/components/settings/AutomationSettingsView.tsx`. Resolution order:

1. `meta.logo` as an `<img>`, until it fires `onError`.
2. A bundled Simple Icons glyph from `SLUG_TO_ICON`, tinted with the entry's hex color.
3. A letter tile from `KNOWN_SERVICES`.
4. A generic first-letter tile.

Both `AutomationSettingsView` call sites pass only `slug` and `size`, so tier 1 does not fire there. `KNOWN_SERVICES` and `SLUG_TO_ICON` carry the same slugs, so tier 3 is reached only for a slug removed from `SLUG_TO_ICON`. A new service therefore needs a `SLUG_TO_ICON` entry to get a brand glyph.

`AppLogo` looks the slug up as given: it does not lowercase it, and its keys are unhyphenated (`googlecalendar`). `ConnectorLogo` (below) lowercases and uses hyphenated keys (`google-calendar`). The two maps are separate, so a brand added to one does not appear in the other.

### `ConnectorLogo` (Studio and Marketplace)

`src/components/studio/ConnectorLogo.tsx` renders a connector mark inside one neutral rounded tile (`size` prop, default 40px; the glyph is 52% of the tile). The slug is lowercased, then:

1. If the slug is in `MONO_PREFER` (black marks) and has a `MONO` entry, render the Simple Icons glyph in its near-white color.
2. Else if `src/lib/generated/connector-logos.json` has the slug, render that full-color SVG body as shipped. Entries flagged `dark` are drawn in `currentColor` set to near-white.
3. Else if `MONO` has the slug, render the tinted Simple Icons glyph.
4. Else render a first-letter monogram from `name` or `slug`.

The tile is `aria-hidden="true"`. Find its consumers with `rg -l "ConnectorLogo" src/components`. Marketplace surfaces mostly reach it through `ConnectorLogoCluster` (`src/components/marketplace/trust/ConnectorLogoCluster.tsx`), which renders a row of `ConnectorLogo` tiles (default 18px), collapses past `max` into a "+N" count, and shows a muted note when the list is empty.

Marketplace code derives the slug from a connector's display name with `connectorSlug` in `src/components/marketplace/connector-slug.ts`: lowercase, every run of non-alphanumerics becomes one hyphen, leading and trailing hyphens trimmed. A `MONO` or `connector-logos.json` key that does not match that form (for example `googlecalendar` instead of `google-calendar`) never resolves there, and the tile falls back to the monogram.

`connector-logos.json` is generated. `npm run update-connector-logos` runs `scripts/generate-connector-logos.mjs`, which fetches marks for the slugs in its `CANDIDATES` map from the `gilbarbara/logos` repository through jsDelivr, marks a logo `dark` when its brightest fill is below `DARK_LUMINANCE_THRESHOLD` (0.3) and rewrites its fills to `currentColor`, and overwrites the JSON. It needs network access; the app reads the JSON offline. A slug with no match is logged and left out, so `ConnectorLogo` falls through to the mono or monogram tier for it. The script fetches the `main` ref (`REF`), not a pinned commit, so a rerun can change marks that were already in the file; review the JSON diff. `ConnectorLogo` injects each `body` into its `<svg>` with `dangerouslySetInnerHTML`, and the generator does not sanitize it, so the JSON should only ever be written by this script.

## App and brand assets

| Asset | Location | Notes |
|---|---|---|
| Desktop bundle icons | `src-tauri/icons/` | `bundle.icon` in `src-tauri/tauri.conf.json` lists the files the bundler uses (`32x32.png`, `128x128.png`, `128x128@2x.png`, `icon.icns`, `icon.ico`) |
| Other generated sizes | `src-tauri/icons/ios/`, `src-tauri/icons/android/`, and the `Square*Logo.png`, `StoreLogo.png` and `64x64.png` files | Not listed in `bundle.icon` |
| Source image | `src-tauri/icons/icon.png` | Input for `npm run icon:gen`, which runs `npx tauri icon icons/icon.png --output icons/` from `src-tauri/` |
| Web favicon | `src/app/favicon.ico` | |
| Inline brand mark | `src/components/ui/OrionLogo.tsx` | SVG component exported from the `src/components/ui` barrel; only its story and the barrel reference it (`rg -l "OrionLogo" src`) |

`public/` holds no icon or logo files. The sidebar wordmark is rendered as text in `src/components/sidebar/Sidebar.tsx`; `DESIGN.md` (Brand assets) describes the wordmark spec.

## Adding an icon

1. UI glyph: import it by name from `lucide-react` in the component. Either wrap it in `<Icon icon={X} size="default" />` for stroke 1.5 and token colors, or render it directly with `strokeWidth={1.5}` and a size class. Do not add it to `src/lib/icon-catalog.ts` expecting it to be used.
2. New navigation item: add the label to `ICON_MAP` in `SidebarNavItem.tsx`; a missing label renders `Folder`. Update the semantic icon map in `DESIGN.md` §9 in the same change.
3. Brand logo for a connector: add the slug to `CANDIDATES` in `scripts/generate-connector-logos.mjs` and run `npm run update-connector-logos`, or, for a single-color mark, import the glyph from `@iconify-icons/simple-icons/<name>` and add a `MONO` entry (and a `MONO_PREFER` entry if the mark is black). Use the hyphenated slug form that `connectorSlug` produces. A `MONO` entry takes an `IconifyIcon` data object, not a string id, because `ConnectorLogo` renders through `@iconify/react/offline`.
4. Brand logo in the activity stream: set `iconifyIcon` on the integration in `src/lib/integrations.ts`, or add a key to `TOOL_LOGO_MAP`. Because matching is by substring, a short key can match unrelated tool names; check it against `getToolLogo`.
5. Desktop app icon: replace `src-tauri/icons/icon.png` and run `npm run icon:gen`. Keep the `bundle.icon` list in `src-tauri/tauri.conf.json` in step with the generated files; that file is SHA-256 pinned in `src-tauri/dormant-sidecar/active-database-dormancy-manifest.json` (checked by `src-tauri/sidecar/scripts/verify-active-db-authority-dormancy.mjs`), so any edit to it fails that check unless the pin is updated in the same change.

## Key files

| Path | Owns |
|---|---|
| `src/components/ui/icon.tsx` | `Icon` wrapper: Lucide sizes, token colors, stroke 1.5, `aria-hidden` default |
| `src/components/ui/IconifyIcon.tsx` | `IconifyIcon` wrapper for Iconify string ids |
| `src/lib/icon-catalog.ts` | `icons` catalog object and `IconCategory`/`IconName` types (test-only importer) |
| `src/components/sidebar/SidebarNavItem.tsx` | `ICON_MAP` nav label to Lucide mapping |
| `src/components/chat/ActivityStreamV3/utils/toolLogos.ts` | Tool name to Iconify id mapping (`TOOL_LOGO_MAP`, `getToolLogo`, `CLI_TOOL_LOGOS`, `ORION_CLI_GROUPS`) |
| `src/lib/integrations.ts` | `INTEGRATIONS` registry, including each service's `iconifyIcon` |
| `src/components/studio/ConnectorLogo.tsx` | Connector brand tile and its resolver |
| `src/components/marketplace/trust/ConnectorLogoCluster.tsx` | Row of `ConnectorLogo` tiles for Marketplace surfaces |
| `src/components/marketplace/connector-slug.ts` | `connectorSlug`: connector name to logo slug |
| `src/components/settings/AppLogo.tsx` | Settings service logo and its resolver |
| `src/lib/generated/connector-logos.json` | Generated full-color connector marks |
| `scripts/generate-connector-logos.mjs` | Generator for `connector-logos.json` (`npm run update-connector-logos`) |
| `src/components/ui/OrionLogo.tsx` | Inline SVG brand mark component |
| `src-tauri/icons/` | Desktop, iOS and Android app icons (`npm run icon:gen`) |
| `src-tauri/tauri.conf.json` | `bundle.icon` list |
| `src/lib/canvas/html-artifact-template.ts` | CDN Lucide script for generated HTML artifacts |

## Related docs

- [`DESIGN.md`](../../../DESIGN.md) §9 Iconography (design rules and the semantic icon map) and Brand assets
- [orion-component-standards.md](orion-component-standards.md)
- [orion-design-tokens.md](orion-design-tokens.md)
- [canvas-widget-rendering.md](canvas-widget-rendering.md) (Lucide loaded inside HTML artifacts)
- [../../architecture/studio.md](../../architecture/studio.md)
- [../../architecture/marketplace-frontend.md](../../architecture/marketplace-frontend.md)
