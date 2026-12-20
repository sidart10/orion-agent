# Permission wire-contract fixtures

Cross-process fixtures for the permission prompt lifecycle. Every file is
asserted from BOTH sides of the Node ⇄ Rust boundary so a payload-shape drift
fails loudly in both suites (#587 Phase A, user story 35):

- Sidecar (Vitest): `tests/unit/sidecar/permissions/permission-wire-contract.spec.ts`
- Rust (cargo): `src-tauri/tests/permission_wire_contract.rs`

| File | Direction | Producer | Consumer |
| --- | --- | --- | --- |
| `permission-request.*.event.json` | Node → Rust | `permissions/permission-request-event.mjs` | `SidecarEvent::PermissionRequest` (`events.rs`) |
| `permission-response.*.command.json` | Rust → Node | `SidecarCommand::PermissionResponse` (`types.rs`) | `permissions/pending.mjs` `handlePermissionResponse` |
| `permission-prepare/abort/commit.command.json` | Rust → Node | `SidecarCommand::Permission{Prepare,Abort,Commit}` | `sdk-runner.mjs` dispatch → `pending.mjs` |
| `permission-scope.*.json` | UI → Rust | `src/lib/ipc/permission.ts` `scope` | `commands::permission::PermissionScope` |
| `run-policy-generation.json` | Rust → Node | `access_policy::compute_rule_generation` (`sha256(JSON(rules) + "\n" + JSON(grants))`) | `permissions/run-policy-context.mjs` `computeRuleGeneration` (#587 Phase C2) |

`permission-scope.project-folder.json` carries the Phase C2 path-grant
`target` (`file` | `directory`); Rust derives the actual path from the pending
record, never from the renderer.

The response contract is the **`allowed` boolean**. `decision: 'allow'` is a
legacy alias the sidecar still accepts, but no producer emits it.
