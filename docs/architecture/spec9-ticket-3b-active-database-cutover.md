> Last verified against code: **2026-11-11**.

# Spec 9 Ticket 3B: Active-Database Publication Cutover

The sidecar publishes the active-database profile envelope through a frozen core at
`src-tauri/sidecar/lib/active-database-publication-core.mjs`, reached only through the adapter
`src-tauri/sidecar/lib/active-database-publication-runtime.mjs`. Both host-protocol boundaries
are at version 3: `HOST_PROTOCOL_VERSION` in `src-tauri/sidecar/protocol/host-birth.mjs` and
`SUPPORTED_PROTOCOL_VERSION` in `src-tauri/src/sidecar/events.rs`. `sdk-runner.mjs` calls
`initializeActiveDatabasePublicationRuntime` before it emits the `ready` line.

This file is the **contract** those pieces cite: the adapter's header comment and both
release-gate steps in `.github/workflows/release.yml` link here, and
`tests/unit/scripts/verify-active-db-authority-dormancy.spec.ts` builds this file's path from
its name and asserts that nine phrases below are present (`toContain`, so each phrase must stay
on one line). Do not rename this file or re-wrap the numbered list and the gate section without
updating that spec.

The boundary is one atomic unit, defined by these six steps. A change to it keeps every one of
them true and lands them together:

1. Add exactly one runtime adapter at
   `src-tauri/sidecar/lib/active-database-publication-runtime.mjs`.
2. Move, rather than copy, the exact frozen dormant core into the packaged
   sidecar. Its frozen SHA-256 (`FROZEN_DORMANT_CORE_SHA256` in the verifier) is
   `be084ae216dc1d6e79c0c7d87b518ce8272b783db525f066b7f889f413e7c57a`.
3. Raise both protocol boundaries to protocol 3 in the same change. Rust and
   Node must reject a mixed protocol-2/protocol-3 process pair.
4. Publish the profile envelope at sidecar birth before the process reports
   readiness. No query, bot, cron, autopilot, or utility ingress may race ahead
   of the birth publication.
5. Preserve the controller-owned settlement-promise contract: the returned Q
   is not the callback promise P; every Q observer runs only after lease handles
   are revoked or closed. Fulfillment, rejection, synchronous throw, abort,
   profile revocation, shutdown, and revocation failure all follow that order.
6. Update the raw boundary manifest, Tauri resource mapping, adapter reference
   allowlist, protocol tests, package-absence tests, and frozen hashes in the
   same commit. A source or artifact gate must never be temporarily disabled.

## Artifact-gate insertion points

The artifact-mode verifier (`verify-active-db-authority-dormancy.mjs --artifact-root`) sits
in the `release` matrix job:

- macOS: after **Verify packaged Pi runtime contract**, before **Verify Claude
  runtime absence**, and before signing/notarization. Audit
  `src-tauri/target/release/bundle/macos/Orion.app/Contents/Resources` with its
  bundled `node/bin/node` and
  `sidecar/scripts/verify-active-db-authority-dormancy.mjs`.
- Windows: after the NSIS silent-install Pi contract step and before **Verify
  Claude runtime absence** deletes the installed test tree. Derive the resource
  root from the installed `node/bin/node.exe`, then run the same verifier in
  artifact mode.

`tauri-action` (`tauri-apps/tauri-action@v0`) combines build and draft upload
(`releaseDraft: true`), and both gate steps run after it. These insertion points block
signing, canonical updater upload, and promotion, but not the initial draft upload. A strict
pre-upload gate requires separating plain build from release upload.

## Source-mode gate and the hash manifest

`npm run check:active-db-authority-dormancy` (`package.json`; run in CI by
`.github/workflows/test.yml`) runs the same verifier with `--repo-root .`. It checks the frozen
core and every file pinned in `src-tauri/dormant-sidecar/active-database-dormancy-manifest.json`.
Which files are pinned, the allowlists and how to update a pin after an edit are in
[active-database-authority.md](active-database-authority.md) ("Changing this safely").

## Related docs

- [active-database-authority.md](active-database-authority.md): the living reference for the publication, dispatch gate and lifecycle
- [host-protocol.md](host-protocol.md): the protocol-3 hello/ready handshake and birth variables
- [rust-sidecar-layer.md](rust-sidecar-layer.md): how Rust launches hosts through `configure_sidecar_env`
- [../development/release-pipeline.md](../development/release-pipeline.md): the release jobs that carry the artifact-mode gate
- [../development/ci-pipeline.md](../development/ci-pipeline.md): the CI job that runs the source-mode gate
