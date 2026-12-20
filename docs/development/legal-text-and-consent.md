> Last verified against code: **2026-12-19**.

# Legal text and consent surfaces

This doc maps where the Terms of Service and Privacy Policy text lives, every place the app asks for consent or an acknowledgement, what each one records and where, and how to change consent copy. Read it before you edit legal wording, bump a consent version, or add a new consent moment. The Unrestricted access mode itself (what it unlocks, how tool calls are decided) belongs to [ADR-009](../adr/ADR-009-orion-owned-permissions-and-sandbox.md) and [`sdk-sandbox-and-permissions.md`](../architecture/sdk-sandbox-and-permissions.md); plugin provenance belongs to [`plugin-trust-model.md`](../architecture/plugin-trust-model.md); what data leaves the device belongs to [`outbound-data-flows.md`](../architecture/outbound-data-flows.md).

## Where the legal text lives

The only copy is the Markdown in `docs/legal/terms-of-service.md` and `docs/legal/privacy-policy.md`. Its version stamp is the YAML frontmatter (`version`, `lastUpdated`, `effectiveDate`) plus a bold `Last Updated` / `Effective Date` / `Version` block under each title. No code imports or renders these files.

The public website was taken down on 2026-12-19 (#743). The Worker no longer serves `/legal/terms`, `/legal/privacy`, `/help`, `/download`, `/changelog` or the landing page on any hostname; `orion-worker/test/public-pages-removed.test.ts` keeps those paths at 404. The app has no links to legal text, and there is no Terms and Privacy consent screen (see below).

## Consent and acknowledgement surfaces

| Surface | Trigger | What is recorded | Where | Version field |
| --- | --- | --- | --- | --- |
| Unrestricted access consent | Choosing Unrestricted in `ModeControl` without a current receipt | One row in `unrestricted_consent_receipts` | Same database; Rust is the only writer | `UNRESTRICTED_CONSENT_VERSION` (integer) in both `src/lib/unrestricted-consent.ts` and `src-tauri/src/unrestricted_consent.rs` |
| Unverified plugin install | Installing a plugin whose source is not verified | Nothing about the tick; the install proceeds with `allowUnverifiedSource: true` | n/a | n/a |
| Plugin post-install command | A local or GitHub install whose plugin declares or implies an install command | `postInstallSkipped` on the registry entry (the default handler always denies) | Plugin registry | n/a |
| Telemetry | The "Share usage telemetry" toggle in Settings → Privacy & Data | `telemetry_opt_out` = `'false'` (on) or `'true'` (off) | `user_preferences` | None; no timestamp |

### Terms and Privacy consent (removed)

The app used to stop signed-in users at a consent screen until they accepted the current Terms version, and the sign-in screen said that signing in meant agreeing to the Terms and Privacy Policy. Both were removed on 2026-12-19 (#743), along with `ConsentGate`, `LegalConsentScreen`, `useLegalConsent` and `src/lib/legal.ts`.

Users who accepted in an earlier version still have `tos_consent_version` and `tos_consent_timestamp` rows in `user_preferences`. Nothing reads them now. `reset_all_preferences` (`src-tauri/src/commands/permission.rs`) still keeps both rows, so a "Reset preferences" doesn't delete that record. The key names remain in `PREFERENCE_KEYS` (`TOS_CONSENT_VERSION`, `TOS_CONSENT_TIMESTAMP`) in `src/db/schema/userPreferences.ts`.

### Unrestricted access consent

The renderer shows the copy; Rust holds the authoritative receipt and enforces it on every chat query sent through `send_message`.

1. `ModeControl` (`src/components/chat/ModeControl.tsx`) refreshes the receipt state on mount through `useUnrestrictedConsentStore.refresh()` → `get_unrestricted_consent_state`.
2. Selecting Unrestricted without `consent.acknowledged` opens `UnrestrictedConsentDialog` instead of changing the mode.
3. The dialog lists `UNRESTRICTED_CONSENT_CONSEQUENCES` and `UNRESTRICTED_CONSENT_KEPT` from `src/lib/unrestricted-consent.ts`. Its heading, intro sentence and footnote are literal JSX in the dialog.
4. Acknowledge calls the store's `acknowledge()`, which sends `unrestrictedConsentCopyDigest()` to `acknowledge_unrestricted_consent`. The digest is FNV-1a 32-bit over `v<version>` plus the two arrays, formatted `fnv1a32-<8 hex>`. The JSX-only text is not part of the digest.
5. `acknowledge()` in `src-tauri/src/unrestricted_consent.rs` rejects a missing signed-in identity ("Sign in before enabling Unrestricted access") or an empty digest, reads the profile identity with `crate::db::read_database_instance_id`, and runs `INSERT OR IGNORE` of (`consent_version`, `user_identity` = Firebase UID, `profile_instance_id`, `copy_digest`). `acknowledged_at` defaults to `datetime('now')`. A repeat acknowledgement keeps the first row and its timestamp.
6. If the returned state is not acknowledged, or the call throws, the dialog shows an error and the mode stays Sandboxed.

On every chat query, `send_message` in `src-tauri/src/commands/chat.rs` calls `gate_access_mode`. A requested `unrestricted` mode is honoured only when a receipt exists for the current `UNRESTRICTED_CONSENT_VERSION`, the signed-in UID and the active database's instance id. Otherwise it becomes `sandboxed` with reason `identity_unavailable`, `consent_pending` or `state_unavailable` (any read error), and Rust emits `orion://access-mode/reduced`. `ModeControl` listens for that event and refreshes the receipt state.

The table is created two ways: `ensure_table` (called from `DbState::ensure_required_tables` in `src-tauri/src/db/mod.rs`) and migration 0064 (`applyMigration0064` in `src/db/migrations/runner.ts`, Drizzle schema `src/db/schema/unrestrictedConsentReceipts.ts`).

### Unverified plugin install

`InstallConfirmDialog` (`src/components/marketplace/install-dialog/InstallConfirmDialog.tsx`) shows `UnverifiedOptIn` ("I understand this source isn't verified") for an unverified source. "Install anyway" stays disabled until it is ticked, then passes `allowUnverifiedSource: true`. The `plugin_install` and `plugin_install_github` handlers in `src-tauri/sidecar/sdk-runner.mjs` throw without that flag. The tick itself is not stored. A verified marketplace item installs through `installFromMarketplace` and carries no flag.

Install-time commands have a separate consent hook, `requestInstallConsent` in `src-tauri/sidecar/plugins/plugin-registry.mjs`. No caller passes a handler (`rg -n "requestInstallConsent" src-tauri/sidecar src`), so the default `denyInstallConsent` skips every command and no UI asks the question.

What the flag and the install-time hook do and do not protect is in [`plugin-trust-model.md`](../architecture/plugin-trust-model.md) (invariants 3 and 4).

### Telemetry preference

The toggle in `src/components/settings/PrivacyDataSection.tsx` writes explicit `'false'`/`'true'` values to `telemetry_opt_out`. A missing row means off: `get_telemetry_opt_out` (`src-tauri/src/commands/sentry.rs`) returns opted out for a missing row or a locked database, and `read_capability_preferences` in `chat.rs` forwards a missing row as `'true'`. The env var `ORION_TELEMETRY_OPT_OUT` (`1` or `true`) forces opted out. A "Reset preferences" deletes the row, which turns telemetry off. The toggle does not govern every client: the native Rust Sentry reads only the env var. Which client reads which gate is in [`outbound-data-flows.md`](../architecture/outbound-data-flows.md#telemetry-and-bug-reports).

## Tests

| Test | What it pins |
| --- | --- |
| `orion-worker/test/public-pages-removed.test.ts` | The removed website paths return 404 on both hostnames |
| `tests/unit/db/preference-keys-legal.spec.ts` | The two `PREFERENCE_KEYS` values |
| `src-tauri/src/unrestricted_consent.rs` (`mod tests`) | Receipt binding to identity, profile database and version; fail-to-Sandboxed |

## Changing Unrestricted consent copy

1. Edit `UNRESTRICTED_CONSENT_CONSEQUENCES` / `UNRESTRICTED_CONSENT_KEPT` in `src/lib/unrestricted-consent.ts`. Any change alters the digest stored on new receipts.
2. If the consequences change materially, bump `UNRESTRICTED_CONSENT_VERSION` in both `src/lib/unrestricted-consent.ts` and `src-tauri/src/unrestricted_consent.rs`. Nothing checks that the two match. Rust looks up receipts by its own constant, so after a Rust bump every user is consent-pending and runs Sandboxed until they acknowledge again. Old rows stay in the table and stop counting.
3. Wording that lives only in the dialog JSX is not covered by the digest or the version. Move it into the constants if it states a consequence.

## Adding a consent surface

- Store a version and a timestamp, not a boolean, so a later bump can re-prompt.
- If the record lives in `user_preferences`, add its keys to the `NOT IN` list in `reset_all_preferences`, or "Reset preferences" wipes it.
- If the consent gates runtime behaviour, enforce it in Rust on the request path, as `gate_access_mode` does. A renderer-only check is advisory.

## Key files

| Path | What it owns |
| --- | --- |
| `docs/legal/terms-of-service.md`, `docs/legal/privacy-policy.md` | The legal text (not served or linked anywhere) |
| `src/db/schema/userPreferences.ts` | `PREFERENCE_KEYS` for the old consent rows |
| `src-tauri/src/commands/permission.rs` | `get_preference`, `set_preference`, `reset_all_preferences`, `get_unrestricted_consent_state`, `acknowledge_unrestricted_consent` |
| `src/lib/unrestricted-consent.ts` | Unrestricted consent copy, version and digest |
| `src/components/chat/UnrestrictedConsentDialog.tsx`, `src/components/chat/ModeControl.tsx` | Unrestricted consent UI and mode picker |
| `src/stores/unrestrictedConsentStore.ts`, `src/lib/ipc/unrestricted-consent.ts` | Renderer cache and IPC for the receipt |
| `src-tauri/src/unrestricted_consent.rs` | Receipt table, `read_state`, `acknowledge`, `gate_access_mode` |
| `src-tauri/src/commands/chat.rs` | Applies `gate_access_mode` on each query |
| `src/components/marketplace/install-dialog/InstallConfirmDialog.tsx`, `src/components/marketplace/install-dialog/UnverifiedOptIn.tsx` | Unverified plugin opt-in |
| `src-tauri/sidecar/plugins/plugin-registry.mjs` | `installPlugin`, `requestInstallConsent` default `denyInstallConsent` for post-install commands |
| `src/components/settings/PrivacyDataSection.tsx`, `src-tauri/src/commands/sentry.rs` | Telemetry toggle and its reader |

## Related docs

- [ADR-009: Orion-owned permissions and sandbox](../adr/ADR-009-orion-owned-permissions-and-sandbox.md)
- [`sdk-sandbox-and-permissions.md`](../architecture/sdk-sandbox-and-permissions.md)
- [`plugin-trust-model.md`](../architecture/plugin-trust-model.md)
- [`outbound-data-flows.md`](../architecture/outbound-data-flows.md)
- [`credentials-and-auth.md`](../architecture/credentials-and-auth.md)
- [`langfuse-tracing-architecture.md`](../architecture/langfuse-tracing-architecture.md)
- [`migrations.md`](migrations.md)
- [`worker-operations.md`](worker-operations.md)
