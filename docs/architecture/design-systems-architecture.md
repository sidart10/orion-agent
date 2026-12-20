> Last verified against code: **2026-11-11**.

# Design Systems (brand layer for generated artifacts)

The brand-style layer applied to agent-generated artifacts (decks, reports, landing pages). Three trees are involved:

- **Systems (data):** `prompts/design-systems/<slug>/` plus `prompts/design-systems/index.json`. Count them with `ls -d prompts/design-systems/*/ | wc -l`. Every system has `DESIGN.md`, `USAGE.md`, `tokens.css` and `manifest.json`; most also carry `design-tokens.json`, `components.manifest.json`, `components.html` and `tailwind-v4.css`. Five entries with `category: "Direction"` in `index.json` (`brutalist`, `editorial-monocle`, `human-approachable`, `modern-minimal`, `tech-utility`) are style directions that ship only the four core files. Never hand-edit counts into `index.json`.
- **Craft rules:** `prompts/craft/<name>.md`.
- **Tooling:** `src-tauri/sidecar/design-systems/` (`loader.mjs`, `inject.mjs`, `skill-od-meta.mjs`, `import.mjs`, `pending.mjs`, `lint-artifact.mjs`, `token-contract.mjs`, `extract-css.mjs`, `extract-tailwind.mjs`, `extract-shadcn.mjs`). It contains no systems.

## Layers and selection

`design-systems/loader.mjs` reads two layers: bundled `prompts/design-systems/<slug>/` and user `<vault>/.orion/design-systems/<slug>/`; a user entry overrides a bundled one with the same slug. A folder counts only if it has `DESIGN.md`. `scanLayer` skips names starting with `.` or `_`.

The active system is resolved per query, project first:

1. Project: `<project>/.orion/design-system.json` (`{"default": "<slug>"}`), falling back to `design_system:` in the project's `index.md` frontmatter.
2. User default: `<vault>/.orion/design-system.json`.
3. None: nothing is injected.

Settings writes both files through `src-tauri/src/commands/design_systems.rs` (`set_design_system_default`, `set_project_design_system`); the UI is `src/components/settings/DesignSystemSection.tsx`.

## Prompt injection

`engine/pi-session-host.mjs` calls `resolveDesignSystemSectionForQuery({vaultRoot, projectPath})` (`design-systems/inject.mjs`) and passes the string to `buildOrionSystemPrompt` (`engine/pi-system-prompt.mjs`), which appends it. When a system is active the section contains its `USAGE.md`, `DESIGN.md`, `tokens.css` and component manifest, then the craft docs: the five `CORE_CRAFT` docs plus every name listed in `od.craft.requires` by a bundled skill, a bundled design template or a vault skill (`collectCraftNames`, cached for the life of the sidecar process). Craft docs nobody requires stay on disk unread. With no active system the section is empty and no craft is injected.

## Import, crystallize, author (review-gated)

`orion design` (`src-tauri/sidecar/cli/commands/design.mjs`) has four verbs:

| Verb | Input | Output |
| --- | --- | --- |
| `import --from <src>` | A `.css` file, a `tailwind.config.*`, a shadcn registry-item `.json`, a directory (auto-detects CSS and a tailwind config), a URL (brand homepage or registry `.json`), or `github:owner/repo[@branch]`; resolved by `resolveSourceCss` | A staged candidate |
| `crystallize --from <artifact.html>` | A generated artifact's `:root` block | A staged candidate |
| `author --from <:root.css>` | A model-authored `:root` block (driven by the `create-design-system` skill) | A staged candidate with `authored` provenance |
| `list` | | The available systems |

The `import-design-system` skill wraps `import`. Extraction uses `extract-css.mjs`, `extract-tailwind.mjs` and `extract-shadcn.mjs`; `token-contract.mjs` binds source tokens to the contract and type-checks exact-name matches, so a wrong-typed source value (for example `--accent: 0.5rem`) is not bound.

**Review gate.** `import`, `crystallize` and `author` all stage through `pending.mjs` into `<vault>/.orion/design-systems/.pending/<slug>/`, stamped with provenance and the `validateTokens` self-check. The dot prefix hides the candidate from the loader. Only the user promotes it: Settings, Design Systems, Pending calls `accept_design_system` or `reject_design_system` in `design_systems.rs`. There is no CLI accept verb, because the agent runs the import and must not approve its own output.

## Anti-slop lint gate

`src-tauri/sidecar/hooks/lint-html-artifact-hook.mjs` is a PostToolUse command hook registered in `prompts/settings.json` on matcher `mcp__canvas__canvas`. For the `html` action it runs `lintArtifact` (`design-systems/lint-artifact.mjs`) on the HTML in the tool input. It responds only when at least one P0 or P1 finding exists, and then returns all findings (P2 included) as an `<artifact-lint>` block built by `renderFindingsForAgent`, in `hookSpecificOutput.additionalContext`. `engine/pi-hook-adapter.mjs` appends that text as `[Hook feedback: ...]` to the result `details`, because the canvas tool result's `content` is an array, not a string. The hook never edits the artifact and never blocks the tool. On a proxy-mode route (OpenAI Responses) the call arrives under the tool name `mcp`, so the matcher does not fire. Findings, severities and what the agent sees: [design-gates.md](../design/reference/design-gates.md); where the hook sits in the artifact pipeline: [canvas-panel.md](canvas-panel.md#html-artifact-pipeline). Hook dispatch, matchers and failure behaviour are in [hooks.md](hooks.md).

## Design templates (Studio Resources)

Renderable recipes live in `prompts/design-templates/<slug>/` with a manifest in `prompts/design-templates/index.json`. Studio lists them under the Resources tab. Studio and the runtime read the catalog differently (Studio reads only the manifest; the runtime reads the folders and skips `hidden` entries); both readers are described in [studio.md](studio.md#resources-tab-and-the-design-templates-catalog). `resolveDesignTemplateSectionForQuery({prompt})` (`src-tauri/sidecar/design-templates/loader.mjs`) picks at most one template per query:

1. An explicit phrase in the prompt: `use design template <slug>`, `design template: <slug>` or `template: <slug>`. Studio writes `Use design template "<slug>": ...` into the prompt (`src/lib/studio/designTemplates.ts`).
2. Otherwise inference from each template's trigger phrases and the `TEMPLATE_INTENT_ALIASES` table, highest score first, then lowest `featured`, then name.

`engine/pi-session-host.mjs` passes the resulting section to `buildOrionSystemPrompt`. Deliverable recipes such as meeting-notes, weekly-update, invoice, dashboard and saas-landing exist only as templates, not as skills.

## Canvas re-skin

`wrapWithLibraryTemplate` (`src/lib/canvas/html-artifact-template.ts`) injects the active brand's tokens into artifact HTML when a `brand` is passed. `src/components/canvas/editors/HtmlPreview.tsx` passes it in artifact mode, for both the streaming (`wrapStreamingPreview`) and final render. `src/components/canvas-app/CanvasAppView.tsx` and `src/components/gallery/ArtifactThumbnail.tsx` call it without a brand, so those surfaces are not re-skinned.

## Bundling requirement

`prompts/design-systems/`, `prompts/craft/` and `prompts/design-templates/` must stay whole-directory entries in `bundle.resources` in `src-tauri/tauri.conf.json`. Every reader fails closed, so a missing entry makes the feature silently absent from the shipped `.app` while it still works in `tauri:dev`, which reads the source tree via `resolve_project_root`. See [tauri-resource-bundling.md](tauri-resource-bundling.md).

## Related docs

- [canvas-widget-rendering.md](../design/reference/canvas-widget-rendering.md): the artifact template the brand tokens are injected into
- [canvas-panel.md](canvas-panel.md): the HTML artifact pipeline the lint hook runs in
- [design-gates.md](../design/reference/design-gates.md): every design gate, including the artifact lint findings
- [hooks.md](hooks.md): how PostToolUse command hooks run on Pi
- [orion-cli.md](orion-cli.md): the `orion design` command family
- [studio.md](studio.md): the Studio Resources tab that lists design templates
- [tauri-resource-bundling.md](tauri-resource-bundling.md): `bundle.resources` and the dev-versus-bundle path split
