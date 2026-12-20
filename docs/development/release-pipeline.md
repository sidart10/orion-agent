> Last verified against code: **2026-11-11**.

# Release pipeline

This doc covers how an Orion desktop release is cut, built, gated, signed, published and promoted to the stable updater channel, and how promotion rolls back. It is for whoever tags a release or edits `.github/workflows/release.yml` or `.github/workflows/promote-release.yml`. CI checks are in [ci-pipeline.md](ci-pipeline.md). Bundled resources are in [tauri-resource-bundling.md](../architecture/tauri-resource-bundling.md). The release states (candidate, published, promoted) are defined under Release states below. How an installed app checks for and applies updates is in [auto-update.md](auto-update.md).

## Release states

A release moves through three states. Each workflow moves it one step forward.

| State | GitHub release | Worker stable channel | Set by |
|---|---|---|---|
| Draft candidate | `draft: true` | unchanged | `tauri-apps/tauri-action` in the `release` job (`releaseDraft: true`) |
| Published, non-latest | `draft: false`, not latest, not prerelease | unchanged | last step of the `release-manifest` job (`gh release edit --draft=false --latest=false`) |
| Promoted | marked latest | KV key `update:stable_tag` holds the tag | `promote-release.yml`, run by hand |

Installed apps and the public download page see a release only after promotion (see [Where artifacts are served](#where-artifacts-are-served)).

## Cutting a candidate

1. Bump the version: `scripts/bump-version.sh <X.Y.Z>`. It rewrites the version in the three files below. It uses BSD `sed -i ''`, so it runs on macOS only.
2. Commit those three files, tag the commit `vX.Y.Z`, and push the commit and the tag. The script prints these commands.
3. The tag push starts `release.yml` (`on: push: tags: ['v*']`). It has no other trigger.

`bump-version.sh` accepts a prerelease suffix such as `1.0.0-beta.1`. The release workflow does not: `release-preflight` requires the tag to match `^v[0-9]+\.[0-9]+\.[0-9]+$` and fails on anything else. Use plain `X.Y.Z`.

### Version sources that must agree

`validateVersionFiles` in `scripts/verify-updater-release.mjs` reads all three and fails if any differs from the tag.

| File | Field read |
|---|---|
| `package.json` | top-level `version` |
| `src-tauri/tauri.conf.json` | top-level `version` |
| `src-tauri/Cargo.toml` | first `version = "..."` line (the `[package]` table) |

The `release-manifest` job reads `src-tauri/tauri.conf.json` `version` as the version written into `latest.json`.

A separate pairing rule also blocks a release. `scripts/check-tauri-pairing.mjs` requires the `tauri` crate version locked in `src-tauri/Cargo.lock` and the `@tauri-apps/api` version in `package.json` to share major.minor. It also requires an exact pin for `@tauri-apps/api`, a tilde (or `=`) pin for `tauri` in `src-tauri/Cargo.toml`, and agreement between `package-lock.json` and `package.json`. Bump both sides together.

## release.yml

Three jobs run in sequence. The workflow-level `concurrency` group `orion-release` (with `cancel-in-progress: false`) is shared with `promote-release.yml`, so a candidate build and a promotion never run at the same time.

Workflow-level env:

| Variable | Value | Used by |
|---|---|---|
| `UPDATE_ENDPOINT` | the Worker `/update/latest.json` URL | not read by any `release.yml` step; `promote-release.yml` uses its own copy |
| `OTA_PLATFORMS` | `darwin-aarch64,windows-x86_64` | `release-manifest` |
| `WINDOWS_OTA_ENABLED` | `'true'` | Windows upload steps and `release-manifest` |

### Job 1: release-preflight (ubuntu-latest)

1. Fails unless the ref is a tag and the tag matches `vX.Y.Z` exactly.
2. Runs `node scripts/verify-updater-release.mjs --version X.Y.Z --tag vX.Y.Z --version-only` (the version-file check above).
3. Runs `node scripts/check-tauri-pairing.mjs`.
4. Looks up the GitHub release for the tag. A 404 passes. An existing release passes only if it is still a draft. A published release can never be rebuilt by this workflow.

### Job 2: release (build matrix)

`fail-fast: false`, `timeout-minutes: 360`, `permissions: contents: write`.

| `platform` (runner) | `rust_target` | `ota_platform` |
|---|---|---|
| `macos-14` | `aarch64-apple-darwin` | `darwin-aarch64` |
| `windows-latest` | `x86_64-pc-windows-msvc` | `windows-x86_64` |

No Intel macOS, Linux or Windows ARM build exists.

Job env sets `NODE_OPTIONS=--max-old-space-size=4096` and `ORION_BUILD_SOURCE_COMMIT=${{ github.sha }}`. `scripts/stage-orion-pi-runtime.mjs` writes that commit into the staged runtime's build provenance. Without it the stager writes the literal `development-unattested`, and the packaged canary run with `--require-attested` rejects that.

Shared setup steps, in order:

1. Checkout, Node from `.nvmrc`, Rust stable with the matrix target, Rust cache.
2. `npm ci --legacy-peer-deps`, then `npm run install:sidecar:locked`.
3. macOS only: import the Apple certificate into a temporary `build.keychain` (the step's `if:` is `runner.os == 'macOS' && env.APPLE_CERTIFICATE != ''`), then validate the notarization credentials with `xcrun notarytool history`. A credential failure stops the job before the build.
4. Write `src-tauri/.env.bundle` (see [Langfuse keys in the bundle](#langfuse-keys-in-the-bundle)).
5. Delete Python dev artifacts under `tools/`.
6. Download the Node version pinned in `.nvmrc` from nodejs.org, check its SHA-256 against the official `SHASUMS256.txt`, and copy `node` (or `node.exe`) and npm into `src-tauri/node/`. On Windows, npm is moved from `node_modules/npm` to `lib/node_modules/npm`. The step fails if the copied binary's `--version` does not match `.nvmrc`. `scripts/download-bundled-node.sh` is the local equivalent and must stay in sync.
7. Download the `agent-browser` binary (version pinned in the step) into `src-tauri/agent-browser/bin/`. This step has `continue-on-error: true`. A failed download ships a build without it.
8. Pre-build Pi gate: `npm run stage:pi-runtime`, then `src-tauri/sidecar/scripts/pi-runtime-contract-canary.mjs` run by the downloaded Node, `scripts/check-runtime-compat.mjs` against that Node, and `scripts/check-offered-models.mjs`.

The build itself runs `tauri-apps/tauri-action@v0` with `tauriScript: npx tauri`, `releaseDraft: true` and `includeUpdaterJson: false`. Tauri's `beforeBuildCommand` (in `src-tauri/tauri.conf.json`) runs `npm run install:sidecar:locked && npm run build && bash src-tauri/sidecar/scripts/copy-wasm-grammars.sh`. `npm run build` triggers the `prebuild` script, which runs `migrate:agents`, the `generate:*` registry scripts, `check:handler-size` and `stage:pi-runtime` again (read `prebuild` in `package.json` for the exact chain). A failure in any of them fails the build. The Windows build passes `args: --bundles nsis`. The macOS build passes no `args`.

### Release gates

Every step below is blocking unless the table says otherwise. The gates do not all run before signing. The `tauri-action` build step already receives the Tauri signing key and produces updater `.sig` files, and the YAML comment in the macOS upload step notes that `tauri-action` can upload a pre-notarization updater archive to the draft. On macOS the four bundle gates run after the build and before the workflow's own `codesign`, notarization and upload steps. On Windows the installed-tree gates run after the build and before "Upload Windows updater artifact". The last three rows run after signing.

| Gate | Platform | What it runs | Fails when |
|---|---|---|---|
| Exact tag and versions | preflight | `verify-updater-release.mjs --version-only` | tag is not `vX.Y.Z`, or a version file disagrees |
| Tauri pairing | preflight | `check-tauri-pairing.mjs` | crate and `@tauri-apps/api` major.minor differ, or a pin rule is broken |
| Draft-only reuse | preflight | GitHub releases API | a non-draft release already exists for the tag |
| Notary credentials | macOS | `xcrun notarytool history` | `APPLE_ID` / `APPLE_PASSWORD` / `APPLE_TEAM_ID` are rejected |
| Bundled Node integrity | both | SHA-256 against `SHASUMS256.txt`; `--version` check | checksum or version mismatch |
| Pre-build Pi contract | both | `pi-runtime-contract-canary.mjs`, `check-runtime-compat.mjs`, `check-offered-models.mjs` | the staged runtime, Node/package engines or offered-model inventory fail their checks |
| Required sidecar resources | macOS | a fixed `required=(...)` list checked under `Orion.app/Contents/Resources` | any listed path is missing |
| Packaged Pi contract | macOS | bundled Node runs the bundled canary with `--require-attested`, plus `check-runtime-compat.mjs` on the bundle | provenance is `development-unattested`, or the contract fails |
| Active-database publication boundary | macOS | bundled `verify-active-db-authority-dormancy.mjs --artifact-root` | see [spec9-ticket-3b-active-database-cutover.md](../architecture/spec9-ticket-3b-active-database-cutover.md) |
| Claude runtime absence | macOS | bundled `verify-claude-sdk-absence.mjs --sidecar-root` | the removed Claude Agent SDK runtime (ADR-008) survives in the bundled sidecar |
| Resource layout | Windows | lists paths under `src-tauri/target/release` | never; the step is informational and says so |
| Installed Pi contract | Windows | silent NSIS install (`/S /D=<RUNNER_TEMP>/orion-pi-runtime-contract`), then the installed canary with `--require-attested` and `check-runtime-compat.mjs` | install fails, or either check fails |
| Installed active-database boundary | Windows | installed `verify-active-db-authority-dormancy.mjs --artifact-root` | as on macOS |
| Installed Claude runtime absence | Windows | installed `verify-claude-sdk-absence.mjs --sidecar-root`; this step then deletes the install tree | as on macOS |
| Updater signature format | macOS | decodes `Orion.app.tar.gz.sig` and checks for the minisign `untrusted comment:` header | the `.sig` is missing, empty or not base64 minisign |
| Provenance receipt | both | `release-candidate-provenance.mjs record` | an expected asset file is missing or empty, or the asset names differ from `expectedAssetNames` |
| Candidate manifest | release-manifest | see [Job 3](#job-3-release-manifest-ubuntu-latest) | any check there fails |

To list the required macOS paths, read the `required=(` array in the "Verify sidecar resources bundled in Orion.app" step of `.github/workflows/release.yml`.

The source-tree form of the absence gate is `npm run check:claude-absence`. `.github/workflows/test.yml` runs it (see [ci-pipeline.md](ci-pipeline.md)). The release workflow runs only the bundled and installed forms above.

`scripts/run-pi-installed-smoke.mjs` (`npm run smoke:pi-installed`), `scripts/build-pi-only-candidate.mjs` and `scripts/verify-pi-only-bundle.mjs` are not invoked by either release workflow. They are local tools.

### Job 3: release-manifest (ubuntu-latest)

`needs: release`. It runs only when both matrix legs succeed.

1. Reads the draft release. Fails if it is not a draft or the tag differs.
2. Builds `latest.json` in an inline Node script: `version` from `src-tauri/tauri.conf.json`, and one entry per platform in `OTA_PLATFORMS`. Each entry's `signature` is the downloaded `.sig` file contents. Each entry's `url` is `https://your-proxy.example.com/update/download/<asset>`. The script fails if the release's updater assets (names ending `.app.tar.gz`, `.nsis.zip` or `.msi.zip`, with or without `.sig`) are not exactly the expected set.
3. Validates it with `verify-updater-release.mjs --manifest latest.json --platforms "$OTA_PLATFORMS"`. Every URL must be HTTPS and start with the Worker download prefix, and every signature must be base64 minisign.
4. Uploads `latest.json` to the draft, downloads it back, byte-compares it, and validates it again.
5. Downloads the per-platform receipts uploaded by the matrix legs (pattern `release-provenance-*-<run_attempt>`, current attempt only) and the release assets. Then `release-candidate-provenance.mjs assemble` writes `candidate-manifest.json`: tag, source commit, run id, run attempt, size and SHA-256 of every asset, and size and SHA-256 of `latest.json`. Before writing, `assemble` fails unless there is exactly one receipt per required platform with the same tag, commit, run id and attempt; the downloaded assets are exactly the receipt assets with the same sizes and SHA-256s that the build runners recorded; `latest.json` carries the tag's version and exactly the required platform keys; each platform URL ends in that platform's archive name; and each embedded signature is byte-identical to the downloaded `.sig`. The manifest is uploaded to the release and byte-compared after download.
6. Uploads `latest.json` and `candidate-manifest.json` as the workflow artifact `release-candidate-manifests-<run_attempt>` (`retention-days: 90`). Promotion compares against this copy.
7. Publishes the release as non-latest, then re-checks it. It must be non-draft, not latest, not prerelease, and match the tag. The assets downloaded from the published release must re-assemble to the identical `candidate-manifest.json`, and `latest.json` must re-validate. If any check fails, an `EXIT` trap returns the release to draft.

## Code signing and notarization

### macOS

The YAML comment at the macOS build step explains the order: Tauri does not sign files in `bundle.resources`, so the app is built first, then signed, then notarized.

1. `tauri-action` builds with `APPLE_SIGNING_IDENTITY` and the updater key. It does not receive `APPLE_ID`, `APPLE_PASSWORD` or `APPLE_TEAM_ID`; the YAML comment states this is deliberate, to skip notarization in the build.
2. The four bundle gates run against the unsigned `Orion.app` (see the table above).
3. "Sign all Mach-O binaries inside .app bundle":
   1. Every file under `Contents/Resources` and `Contents/Frameworks` that `file` reports as Mach-O is signed with `codesign --force --options runtime --timestamp`.
   2. The bundled `node` is re-signed with `src-tauri/node-entitlements.plist`.
   3. `Contents/MacOS/orion-agent` is re-signed, then the `.app` itself, both with `src-tauri/Entitlements.plist`.
   4. The step ends with `codesign --verify --deep --strict`.

   Both entitlement files grant `com.apple.security.cs.allow-jit` and `com.apple.security.cs.allow-unsigned-executable-memory`. A failed nested `codesign` prints `FAILED` and the loop continues. The final `--verify` and notarization are what stop a bad bundle.
4. "Submit for notarization and wait" zips the `.app` with `ditto` and submits it with `xcrun notarytool submit`. It then polls `notarytool info` every 5 minutes, up to 60 attempts. `Invalid` or `Rejected` prints the notary log and fails. On `Accepted` it staples the ticket to the `.app` with `xcrun stapler staple`.
5. "Re-package and upload notarized artifacts":
   1. Rebuilds the DMG around the notarized `.app` with `hdiutil`.
   2. Notarizes the DMG the same way (2-minute polls, 60 attempts), staples it, and uploads it with `gh release upload --clobber`.
   3. Re-creates `Orion.app.tar.gz` from the notarized `.app`, signs it with `npx tauri signer sign`, and uploads the tarball and its `.sig`.
   4. Deletes any other `*.app.tar.gz` or `*.app.tar.gz.sig` asset that `tauri-action` uploaded, so the draft holds only the notarized pair.

### Windows

The Windows build is `tauri-action` with `--bundles nsis`. No Windows Authenticode signing is configured. `src-tauri/tauri.conf.json` has no Windows signing settings, and the Windows job receives no code-signing certificate secret. The NSIS `*-setup.exe` ships without an Authenticode signature. The only signatures on Windows artifacts are the Tauri updater (minisign) signatures described next.

"Upload Windows updater artifact" uploads the first `*.nsis.zip` and its `.sig` from `src-tauri/target/release/bundle/nsis/`. It fails if either is missing. The workflow never uploads `*-setup.exe` or `*-setup.exe.sig` itself, but the provenance record step requires both files to exist in that folder. The release-manifest download also expects them on the release.

### Updater artifact signing

Updater artifacts are signed with the Tauri signer key from secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. `src-tauri/tauri.conf.json` sets `bundle.createUpdaterArtifacts: "v1Compatible"` and carries the matching public key in `plugins.updater.pubkey`. The workflows check only the signature format (base64 minisign with an `untrusted comment:` header). They never verify a signature against that public key.

| Platform | Updater archive | Signed by |
|---|---|---|
| `darwin-aarch64` | `Orion.app.tar.gz` (+ `.sig`) | `npx tauri signer sign` in the workflow, after notarization |
| `windows-x86_64` | `Orion_<version>_x64-setup.nsis.zip` (+ `.sig`) | the Tauri build |

`scripts/sign-updater.sh` and the `scripts/tauri-signer/` crate are a standalone signer. Neither workflow calls them.

## Published assets

`release-candidate-provenance.mjs` `expectedAssetNames` fixes the asset set. `REQUIRED_PLATFORMS` in the same file is `darwin-aarch64` and `windows-x86_64`. A candidate must carry both platforms.

| Platform | Assets |
|---|---|
| `darwin-aarch64` | `Orion.app.tar.gz`, `Orion.app.tar.gz.sig`, `Orion_<version>_aarch64.dmg` |
| `windows-x86_64` | `Orion_<version>_x64-setup.nsis.zip` and `.sig`, `Orion_<version>_x64-setup.exe` and `.sig` |
| release-wide | `latest.json`, `candidate-manifest.json` |

Assets live on the GitHub release for the tag. Workflow artifacts hold the provenance receipts and the immutable manifest copies for 90 days.

### Windows OTA switch

`WINDOWS_OTA_ENABLED` gates the Windows updater upload and receipt steps. When it is not `'true'`, "Record Windows manual-only release mode" runs instead. The rest of the pipeline still requires Windows. `release-manifest` throws if `windows-x86_64` is in `OTA_PLATFORMS` while the switch is off. `assemble` requires exactly two receipts, one per required platform. Turning the switch off without also changing `OTA_PLATFORMS` and `REQUIRED_PLATFORMS` fails every candidate.

### Where artifacts are served

The repository's releases are read through the Worker. The Worker fetches them from the GitHub API with its `GITHUB_TOKEN` binding (`orion-worker/src/index.ts`).

| Route | Release it reads |
|---|---|
| `GET /update/latest.json` | the tag in KV `update:stable_tag` if it matches `^v\d+\.\d+\.\d+`, otherwise GitHub "latest" (`resolveUpdateReleaseApi`). It serves that release's `latest.json` asset after `validateUpdaterManifestJson`, with `Cache-Control: no-store`. |
| `GET /update/download/:asset` | the same release; the name must match `ALLOWED_ASSET_RE` |

A published non-latest candidate is therefore invisible to installed apps and to the download page. Both move only when it is promoted.

The `/update/*` status codes (a KV read error returns 500 rather than falling back to GitHub latest; a missing `GITHUB_TOKEN` returns 503) are listed in [auto-update.md](auto-update.md#worker-update-contract). Apart from a 429 when its per-IP rate limit is exceeded, `/download` answers 200: without the `GITHUB_TOKEN` binding, or when the GitHub API call fails, it renders the page with version `0.0.0` and no installers.

The download page lists assets from GitHub "latest", but each link points at `/update/download/<name>`, which resolves the release through `update:stable_tag`. If the two disagree (for example between the KV write and `gh release edit --latest` during promotion, or after a partial rollback), a listed installer whose name is not on the stable-tag release returns 404.

## Promotion: promote-release.yml

Trigger: `workflow_dispatch` only. Inputs:

| Input | Required value |
|---|---|
| `tag` | an exact `vX.Y.Z` tag of a published candidate |
| `confirm` | the literal string `PROMOTE vX.Y.Z` for the same tag |

### Job 1: preflight

1. `github.actor` and `github.triggering_actor` must both be `sidart10`. The dispatch ref must be `refs/heads/main`.
2. Checks out the dispatched `main` commit (the code that runs) and, separately, the tag (`candidate-source/`). The tag commit must be an ancestor of the dispatched `main` commit. The candidate's version files must match the tag.
3. The GitHub release must have `target_commitish` equal to the tag commit, be published, not latest and not prerelease. It must hold exactly one non-empty `latest.json`, exactly one `candidate-manifest.json`, and exactly four updater assets.
4. Downloads the release assets and runs `release-candidate-provenance.mjs verify` (sizes and SHA-256s against `candidate-manifest.json`) and `verify-updater-release.mjs` on `latest.json`.
5. Looks up the source run named in `candidate-manifest.json`. It must be `.github/workflows/release.yml`, event `push`, for this tag and commit, completed with `success`, and on the same run attempt.
6. Downloads `release-candidate-manifests-<attempt>` and both provenance receipts from that run. The release copies must byte-match the immutable copies. Re-assembling from receipts and assets must reproduce `candidate-manifest.json` exactly.

### Job 2: promote

Requires secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, and fails early if either is empty. It installs the Worker's pinned tooling (`npm ci --prefix orion-worker --ignore-scripts`) and drives `wrangler` against the `RATE_LIMIT_KV` binding with `--remote`.

1. Reads `update:stable_tag`. It must already hold a valid `vX.Y.Z` and must differ from the candidate. The workflow never seeds this key, so the first promotion needs the key set by hand (the KV namespace is described in [worker-operations.md](worker-operations.md#kv-namespace-rate_limit_kv)).
2. Validates the current production endpoint for the previous stable version with `verify-updater-release.mjs --manifest-version <prev> --endpoint "$UPDATE_ENDPOINT" --check-urls`. `--check-urls` sends a `HEAD` request to each platform URL. If that is not OK or has no `Content-Length`, it sends a `GET` with `Range: bytes=0-0`. Each URL must return OK with a positive `Content-Length`.
3. Re-checks the candidate: the tag has not moved or been deleted, the release identity and state are unchanged, the provenance re-verifies against the immutable manifests and receipts, `runId`/`runAttempt` are unchanged, and `latest.json` re-validates. It does not repeat the actor and dispatch-ref checks, the version-file check or the source-run conclusion check; those run only in the preflight job.
4. Re-reads `update:stable_tag`. It refuses to continue if the key changed since step 1.
5. Writes the candidate tag to `update:stable_tag` and reads it back.
6. Polls the production endpoint up to 12 times, 10 seconds apart, until it serves the new version for both `OTA_PLATFORMS` with reachable URLs.
7. Marks the GitHub release latest (`gh release edit --latest`). This moves the `/download` page.

### Automatic rollback

A failure in steps 5 to 7 calls `fail_with_rollback`, which:

1. writes the previous tag back to `update:stable_tag` and confirms the read-back;
2. polls the endpoint until it serves the previous version again;
3. returns the candidate release to draft.

If any of these fails, the job prints `CRITICAL: rollback was incomplete` and still exits non-zero. A failure in steps 1 to 4 changes nothing and needs no rollback.

## Failure and recovery

| Situation | State left behind | Recovery the code allows |
|---|---|---|
| A preflight or build gate fails | draft release, possibly with some assets | Re-run all jobs for the same tag (a re-run builds the same tag commit). Preflight accepts an existing draft. Receipt and manifest artifact names carry `run_attempt`, so a re-run does not collide with old artifacts. `release-manifest` downloads only receipts named for the current attempt, so a matrix leg that did not run in this attempt contributes no receipt and `assemble` fails: re-running only the failed leg does not produce a candidate. |
| `release-manifest` publication check fails | the `EXIT` trap returns the release to draft | Re-run as above. |
| The release is already published | preflight rejects any re-run for that tag | Cut a new version. |
| Promotion fails after the KV write | automatic rollback (above) | Read the job log for `CRITICAL` lines. If rollback was incomplete, inspect `update:stable_tag` and the GitHub release state by hand. |
| A promoted release must be withdrawn | no workflow does this | The Worker serves whatever valid tag `update:stable_tag` holds. `promote-release.yml` accepts any published, non-latest tag that passes its preflight. Its source-run artifacts expire after 90 days. |

## Secrets

Names only. Values live in GitHub Actions secrets, or in the Worker's bindings for `GITHUB_TOKEN` on the Worker side (see [cloudflare-secrets-pattern.md](../architecture/cloudflare-secrets-pattern.md)).

| Secret | Workflow | Used for |
|---|---|---|
| `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `KEYCHAIN_PASSWORD` | release | import the signing certificate into `build.keychain` |
| `APPLE_SIGNING_IDENTITY` | release | `tauri-action` and every `codesign` call |
| `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` | release | `notarytool` validation, submission and polling |
| `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | release | updater artifact signatures |
| `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` | release | written into `src-tauri/.env.bundle` |
| `GITHUB_TOKEN` (and `github.token`) | both | release create, edit, upload and download; run lookups |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | promote | `wrangler kv key get/put` on `update:stable_tag` |

### Langfuse keys in the bundle

"Generate runtime env for Langfuse observability" creates `src-tauri/.env.bundle`. When `LANGFUSE_PUBLIC_KEY` is set, it appends both Langfuse keys. `src-tauri/tauri.conf.json` maps `.env.bundle` into `bundle.resources`, so the file ships inside every installer. Tracing itself is covered in [langfuse-tracing-architecture.md](../architecture/langfuse-tracing-architecture.md).

## Changing the pipeline safely

- Workflow structure is pinned by unit specs that parse the YAML: `tests/unit/scripts/release-workflow.spec.ts`, `tests/unit/scripts/promote-release-workflow.spec.ts` and `tests/unit/scripts/pi-runtime-workflow-gates.spec.ts`. The scripts have their own specs in `tests/unit/scripts/` (`ls tests/unit/scripts/` lists them). Update the spec in the same change as the workflow.
- Adding a platform means changing `matrix.include`, `OTA_PLATFORMS` in both workflows, the per-platform branches of the inline `latest.json` builder in `release-manifest`, the `gh release download --pattern` lists in both workflows, `REQUIRED_PLATFORMS` and `expectedAssetNames` in `scripts/release-candidate-provenance.mjs`, the hard-coded four-updater-asset count in the promote preflight, the two receipt downloads in `promote-release.yml`, and `UPDATER_PLATFORM_ASSET_SUFFIXES` in `orion-worker/src/index.ts`. The Worker rejects a `latest.json` that names any other platform.
- A new bundled resource that the sidecar needs at runtime belongs in the macOS `required=(...)` list. Otherwise a missing resource ships silently. See [tauri-resource-bundling.md](../architecture/tauri-resource-bundling.md).
- Keep the Node download step and `scripts/download-bundled-node.sh` in step with each other. Both read `.nvmrc`.
- The updater URL prefix `https://your-proxy.example.com/update/download/` is hard-coded in `release.yml`, in `scripts/verify-updater-release.mjs` (`WORKER_DOWNLOAD_PREFIX`), in `orion-worker/src/index.ts` (`UPDATE_DOWNLOAD_PREFIX`) and in the client check `validatePlatformEntry` in `src/components/providers/UpdateProvider.tsx`, which rejects any platform URL outside that prefix. The endpoint is hard-coded in `src-tauri/tauri.conf.json` and in both workflows' `UPDATE_ENDPOINT`. Change all of them together.

## Key files

| Path | Owns |
|---|---|
| `.github/workflows/release.yml` | tag-triggered candidate build, gates, signing, notarization, publication as non-latest |
| `.github/workflows/promote-release.yml` | owner-dispatched promotion to the stable updater channel, with automatic rollback |
| `scripts/bump-version.sh` | rewrites the three version sources |
| `scripts/verify-updater-release.mjs` | version-file agreement, `latest.json` validation, live endpoint and URL checks |
| `scripts/check-tauri-pairing.mjs` | `tauri` crate / `@tauri-apps/api` pairing and pin rules |
| `scripts/release-candidate-provenance.mjs` | per-platform receipts, `candidate-manifest.json` assembly and verification, required platforms and asset names |
| `scripts/stage-orion-pi-runtime.mjs` | stages the Pi runtime and writes build provenance from `ORION_BUILD_SOURCE_COMMIT` |
| `src-tauri/sidecar/scripts/pi-runtime-contract-canary.mjs` | Pi runtime contract check; `--require-attested` rejects unattested provenance |
| `src-tauri/sidecar/scripts/verify-claude-sdk-absence.mjs` | removed Claude Agent SDK runtime (ADR-008) absence verifier |
| `src-tauri/sidecar/scripts/verify-active-db-authority-dormancy.mjs` | active-database publication boundary verifier |
| `scripts/check-runtime-compat.mjs`, `scripts/check-offered-models.mjs` | Node/package compatibility and offered-model gates |
| `scripts/download-bundled-node.sh` | local equivalent of the CI Node download |
| `src-tauri/tauri.conf.json` | version, `beforeBuildCommand`, bundle resources, updater public key and endpoint |
| `src-tauri/Entitlements.plist`, `src-tauri/node-entitlements.plist` | macOS hardened-runtime entitlements |
| `orion-worker/src/index.ts` | `/update/latest.json`, `/update/download/:asset`, `/download`, `update:stable_tag` lookup |

## Related docs

- [ci-pipeline.md](ci-pipeline.md): CI checks, including the source-tree absence gate
- [auto-update.md](auto-update.md): how an installed app checks for and applies updates
- [worker-operations.md](worker-operations.md): the Worker's KV namespace, including `update:stable_tag`
- [tauri-security-configuration.md](../architecture/tauri-security-configuration.md): the updater public key and the macOS entitlements
- [environment-variables.md](environment-variables.md): build and runtime environment variables
- [tauri-resource-bundling.md](../architecture/tauri-resource-bundling.md): bundle resource mappings
- [spec9-ticket-3b-active-database-cutover.md](../architecture/spec9-ticket-3b-active-database-cutover.md): the active-database artifact gate
- [ADR-008-pi-only-runtime.md](../adr/ADR-008-pi-only-runtime.md): why the Claude runtime absence gate exists
