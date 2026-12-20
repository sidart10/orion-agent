# brand-gate-check

A regex scanner that flags design-token violations in `.ts` and `.tsx` source. CI runs it on pull requests that touch `src/components/ui/**`. The design rules it approximates live in root `DESIGN.md`.

Files:

- `scanner.mjs`: CLI entry point. Walks the target, applies the rules, prints findings.
- `rules.mjs`: the `RULES` array (id, regex, severity, message, optional guard or count threshold).
- `test.mjs`: smoke test against `fixtures/clean.tsx` and `fixtures/violations.tsx`. Run it by hand with `node scripts/brand-gate-check/test.mjs`; no workflow or npm script runs it.

## Rules

Every rule except `multi-gold-primary` is matched line by line.

| Rule id | Severity | What the regex flags |
| --- | --- | --- |
| `raw-tailwind-color` | error | `text-`, `bg-` or `border-` followed by `gray`, `red`, `blue`, `green`, `amber`, `emerald`, `yellow` or `zinc` and a number, e.g. `bg-gray-500`. |
| `dark-variant` | error | `dark:text-`, `dark:bg-` and `dark:border-`. Other `dark:` utilities are not flagged. |
| `mono-font` | error | `font-mono`, and `font-family:` values of `monospace`, JetBrains, SF Mono or Menlo. |
| `italic` | error | The word `italic` anywhere on a line. |
| `rounded-without-spin` | warning | The word `rounded` with any suffix (`rounded`, `rounded-lg`, `rounded-full`, `rounded-6`, `rounded-[6px]`), except `rounded-dot`, `rounded-card` and `rounded-pill`. A line is skipped when it contains `animate-spin` or starts with `//`, `*` or `/*`. |
| `multi-gold-primary` | warning | Two or more matches per file of solid `bg-orion-gold` (no `/opacity` suffix) or `variant="default"`. Reported once per file, at the first match. `text-orion-gold` and tinted gold are not counted. |

## Usage

```bash
node scripts/brand-gate-check/scanner.mjs --path <file-or-dir> [--blocking] [--format=text|json|github]
```

- `--path` (or `--path=<p>`) is required. A file is scanned only if it ends in `.ts` or `.tsx`. A directory is walked recursively.
- Directories named `thoughts`, `node_modules`, `.storybook`, `.next` or `dist` are skipped, as is any path containing `tests/fixtures/`.
- `--format` (or `--format <f>`): `text` (default) prints `file:line [rule:severity] message — snippet`; `json` prints the findings array; `github` prints `::error` / `::warning` workflow annotations.
- Unknown arguments are ignored.

Exit codes:

| Code | When |
| --- | --- |
| 0 | No `--blocking`, or `--blocking` with no findings. |
| 1 | `--blocking` and at least one finding of any severity (warnings fail too). |
| 1 | `--path` missing, or an unsupported `--format`. |

A `--path` that does not exist makes `statSync` throw, which also exits non-zero.

## CI

`.github/workflows/brand-gate-check.yml` runs on `pull_request` events whose changes touch `src/components/ui/**`. It has two independent jobs, each on `ubuntu-latest` with the Node version from `.nvmrc`:

| Job | Command |
| --- | --- |
| `blocking-button` | `node scripts/brand-gate-check/scanner.mjs --path src/components/ui/button.tsx --blocking` |
| `blocking-sweep-ui` | `node scripts/brand-gate-check/scanner.mjs --path src/components/ui/ --blocking --format=github` |

Because both jobs pass `--blocking`, a warning fails the job just like an error.

The rest of the CI pipeline is mapped in [docs/development/ci-pipeline.md](../../docs/development/ci-pipeline.md).

## Known gaps

- `rounded-without-spin` also matches the carve-out classes that DESIGN.md §6 allows (`rounded-2` to `rounded-6`, `rounded-10`, `rounded-12`, `rounded-userbubble`): the regex excludes only `dot`, `card` and `pill`. They are reported as warnings wherever they occur, so under `--blocking` they fail the CI jobs too.
- `italic` has no guard, so `not-italic`, comments and string literals that contain the word are flagged as errors.
- `scanner.mjs` calls `process.exit()` straight after `process.stdout.write()`. Large `--format=json` output piped into another process can be cut short; redirect it to a file instead.
- `test.mjs` is not run by CI.
