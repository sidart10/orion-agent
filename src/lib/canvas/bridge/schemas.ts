/**
 * OrionBridge — Zod schemas (P7a / IMPL-017)
 *
 * Single source of truth for the parent<->iframe RPC contract. Every bridge
 * method has an InputSchema (validated when the iframe calls into the parent)
 * and an OutputSchema (validated when the parent returns to the iframe).
 *
 * SECURITY POSTURE (NomShub Cursor sandbox-breakout CVE lesson):
 *   Every message crossing the iframe boundary is treated as UNTRUSTED, even
 *   though the canvas is "ours." These schemas are the parent-boundary gate.
 *   - Path inputs reject `..` traversal AND absolute paths at the schema level.
 *   - State keys are constrained to a safe charset (alphanumeric + dots + dashes).
 *   - All strings are length-bounded to blunt resource-exhaustion attempts.
 *
 * SCHEMA <-> TYPE LOCK-STEP:
 *   types.ts derives every TS type via `z.infer<typeof XSchema>`. Never define a
 *   TS type for a bridge payload separately — that is how schema/type drift
 *   begins (see this task's risks[].mitigation).
 */

import { z } from 'zod';

// =============================================================================
// Shared primitives
// =============================================================================

/** Upper bound on any free-form string crossing the bridge (anti-DoS). */
const MAX_STRING = 2048;

/** Upper bound on a serialized JSON value persisted via state.save. */
const MAX_STATE_VALUE = 1_000_000; // ~1 MB serialized

/**
 * A vault-relative media/file path.
 *
 * REJECTS:
 *  - empty strings
 *  - oversized strings (> 2048 chars)
 *  - parent-directory traversal (`..` anywhere — including `a/../b`)
 *  - absolute POSIX paths (leading `/`)
 *  - Windows drive-absolute paths (`C:\`) and UNC (`\\`)
 *  - `file://` / `asset://` / any scheme:// prefix (the parent resolves the
 *    real asset URL; the iframe must never hand us a pre-resolved one)
 *  - NUL bytes
 */
const SafePathSchema = z
  .string()
  .min(1, 'path must not be empty')
  .max(MAX_STRING, 'path too long')
  .refine((p) => !p.includes('\0'), { message: 'path must not contain NUL bytes' })
  .refine((p) => !/(^|[\\/])\.\.([\\/]|$)/.test(p), {
    message: 'path must not contain parent-directory traversal (..)',
  })
  .refine((p) => !p.startsWith('/'), { message: 'path must be vault-relative, not absolute' })
  .refine((p) => !/^[a-zA-Z]:[\\/]/.test(p), { message: 'path must not be drive-absolute' })
  .refine((p) => !p.startsWith('\\\\'), { message: 'path must not be a UNC path' })
  .refine((p) => !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(p), {
    message: 'path must not include a URL scheme',
  });

/**
 * A state key for state.save / state.load.
 * Constrained to alphanumerics, dots, dashes, and underscores — no path
 * separators, no traversal, no whitespace. Bounded to 256 chars.
 */
const StateKeySchema = z
  .string()
  .min(1, 'state key must not be empty')
  .max(256, 'state key too long')
  .regex(/^[A-Za-z0-9_.-]+$/, 'state key must be alphanumeric with dots, dashes, underscores only')
  .refine((k) => !k.includes('..'), { message: 'state key must not contain ..' });

/**
 * An event name for events.emit / events.on.
 * Namespaced lower-camel/dotted identifiers (e.g. `theme.changed`, `formSubmit`).
 */
const EventNameSchema = z
  .string()
  .min(1, 'event name must not be empty')
  .max(128, 'event name too long')
  .regex(/^[A-Za-z][A-Za-z0-9_.:-]*$/, 'event name must start with a letter and use safe chars');

/**
 * A bridge tool name for tools.invoke (e.g. `mcp__canvas__canvas`).
 * Bounded + restricted to the MCP tool-name charset; the actual allow/deny is
 * enforced later by canUseTool (IMPL-021), this is only the shape gate.
 */
const ToolNameSchema = z
  .string()
  .min(1, 'tool name must not be empty')
  .max(256, 'tool name too long')
  .regex(/^[A-Za-z0-9_:.-]+$/, 'tool name uses an unexpected charset');

/**
 * Canonical error shape returned by any bridge method when it cannot fulfill
 * the request. Discriminated by `ok: false` against the success outputs.
 */
export const BridgeErrorSchema = z.object({
  ok: z.literal(false),
  error: z.object({
    code: z.enum([
      'notImplemented',
      'invalidInput',
      'denied',
      'notFound',
      'internal',
    ]),
    message: z.string().max(MAX_STRING),
  }),
});
export type BridgeError = z.infer<typeof BridgeErrorSchema>;

/** A JSON-serializable value (recursive). Used for state + tool args/results. */
export const JsonValueSchema: z.ZodType<unknown> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(JsonValueSchema),
    z.record(z.string(), JsonValueSchema),
  ]),
);

// =============================================================================
// 1. resolveMedia(path) — vault-relative path -> asset:// (or https) URL
// =============================================================================

export const ResolveMediaInputSchema = z.object({
  path: SafePathSchema,
});

export const ResolveMediaOutputSchema = z.union([
  z.object({
    ok: z.literal(true),
    // asset://, http(s)://, blob:, data: are all acceptable resolved forms.
    assetUrl: z.url(),
  }),
  BridgeErrorSchema,
]);

// =============================================================================
// 2. vault.list({ category, query, limit }) — enumerate vault entries
// =============================================================================

export const VaultListInputSchema = z.object({
  category: z.enum(['images', 'videos', 'audio', 'documents', 'all']),
  query: z.string().max(MAX_STRING).optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

export const VaultListOutputSchema = z.union([
  z.object({
    ok: z.literal(true),
    items: z.array(
      z.object({
        path: z.string().max(MAX_STRING),
        name: z.string().max(MAX_STRING),
        category: z.enum(['images', 'videos', 'audio', 'documents']),
        sizeBytes: z.number().int().nonnegative().optional(),
        modifiedAt: z.string().max(64).optional(),
      }),
    ),
  }),
  BridgeErrorSchema,
]);

// =============================================================================
// 3. vault.readMedia(path) — read a vault media file as a resolvable URL/bytes
// =============================================================================

export const VaultReadMediaInputSchema = z.object({
  path: SafePathSchema,
});

export const VaultReadMediaOutputSchema = z.union([
  z.object({
    ok: z.literal(true),
    assetUrl: z.url(),
    mimeType: z.string().max(255).optional(),
    sizeBytes: z.number().int().nonnegative().optional(),
  }),
  BridgeErrorSchema,
]);

// =============================================================================
// 4. tools.invoke(name, args) — call an MCP tool (routed through canUseTool)
// =============================================================================

export const ToolsInvokeInputSchema = z.object({
  name: ToolNameSchema,
  args: z.record(z.string(), JsonValueSchema).optional(),
});

export const ToolsInvokeOutputSchema = z.union([
  z.object({
    ok: z.literal(true),
    result: JsonValueSchema,
  }),
  BridgeErrorSchema,
]);

// =============================================================================
// 5. state.save(key, value) — persist a value scoped to this artifact
// =============================================================================

export const StateSaveInputSchema = z.object({
  key: StateKeySchema,
  // Validate the serialized size guardrail on the structured value.
  value: JsonValueSchema.refine(
    (v) => {
      try {
        return JSON.stringify(v ?? null).length <= MAX_STATE_VALUE;
      } catch {
        return false;
      }
    },
    { message: 'state value too large or not serializable' },
  ),
});

export const StateSaveOutputSchema = z.union([
  z.object({
    ok: z.literal(true),
    saved: z.literal(true),
  }),
  BridgeErrorSchema,
]);

// =============================================================================
// 6. state.load(key) — read a previously-saved value
// =============================================================================

export const StateLoadInputSchema = z.object({
  key: StateKeySchema,
});

export const StateLoadOutputSchema = z.union([
  z.object({
    ok: z.literal(true),
    // `found:false` distinguishes "no value" from a stored `null`.
    found: z.boolean(),
    value: JsonValueSchema.optional(),
  }),
  BridgeErrorSchema,
]);

// =============================================================================
// 7. events.emit(name, payload) — iframe -> parent fire-and-forget event
// =============================================================================

export const EventsEmitInputSchema = z.object({
  name: EventNameSchema,
  payload: JsonValueSchema.optional(),
});

export const EventsEmitOutputSchema = z.union([
  z.object({
    ok: z.literal(true),
    emitted: z.literal(true),
  }),
  BridgeErrorSchema,
]);

// =============================================================================
// 8. events.on(name, handler) — subscribe to a parent->iframe event stream
//
// NOTE: the `handler` argument is a Comlink.proxy(callback) reference and is
// therefore NOT JSON-serializable — it cannot be Zod-validated as data. The
// InputSchema validates ONLY the serializable portion (the event name); the
// handler is checked at the type level (types.ts) as a callback. The
// OutputSchema validates the unsubscribe acknowledgement.
// =============================================================================

export const EventsOnInputSchema = z.object({
  name: EventNameSchema,
});

export const EventsOnOutputSchema = z.union([
  z.object({
    ok: z.literal(true),
    subscriptionId: z.string().min(1).max(128),
  }),
  BridgeErrorSchema,
]);

// =============================================================================
// 9. selection.select(payload) — visual-editor: iframe forwards a DOM selection
//    (Cursor visual-editor pattern — THE differentiator per oracle research)
// =============================================================================

export const SelectionSelectInputSchema = z.object({
  selector: z.string().min(1).max(MAX_STRING),
  computedStyle: z.record(z.string(), z.string()).optional(),
  dataAttrs: z.record(z.string(), z.string()).optional(),
  sourceFile: SafePathSchema.optional(),
  textContent: z.string().max(MAX_STRING).optional(),
});

export const SelectionSelectOutputSchema = z.union([
  z.object({
    ok: z.literal(true),
    accepted: z.literal(true),
  }),
  BridgeErrorSchema,
]);

// =============================================================================
// 10. vault.proposeWrite({ path, contents, summary? }) — propose (NEVER write)
//     a canvas-generated file into the vault (P10 / IMPL-028)
//
// AI-WITH-YOU GATE (`docs/design/reference/ai-with-you-gate.md` violation #7,
// `silent-capture-or-edit`): when canvas-generated code targets a vault file
// (e.g. the user asks "save this as Resources/notes/recipe.html"), Orion must
// NOT silently write. proposeWrite ONLY enqueues a pending proposal — the diff
// is surfaced in VaultWritePreviewPanel and the user owns the last move
// (Apply / Edit / Discard). The bridge handler NEVER touches the filesystem.
//
// The InputSchema is the parent-boundary gate (NomShub Cursor sandbox-breakout
// lesson — every iframe message is UNTRUSTED): `path` reuses SafePathSchema
// (rejects `..` traversal, absolute / drive / UNC paths, URL schemes, NUL
// bytes — i.e. it is vault-root-relative by construction), `contents` is capped
// at 5 MB (mirrors readMedia's MAX_READ_MEDIA_BYTES anti-DoS bound), and
// `summary` is an optional short human-readable note shown in the preview panel.
// =============================================================================

/** Upper bound on proposed file contents (anti-DoS — mirrors the 5 MB read cap). */
const MAX_PROPOSE_WRITE_CONTENTS = 5 * 1024 * 1024; // 5 MB

export const ProposeWriteInputSchema = z.object({
  // SafePathSchema already enforces vault-root-relative (rejects `..`, leading
  // `/`, drive-absolute, UNC, scheme://, NUL) — so the path can never escape the
  // vault root. The Apply seam later resolves it against the active vault root.
  path: SafePathSchema,
  contents: z
    .string()
    .max(MAX_PROPOSE_WRITE_CONTENTS, 'proposed file contents exceed the 5 MB limit'),
  summary: z.string().max(MAX_STRING).optional(),
});

export const ProposeWriteOutputSchema = z.union([
  z.object({
    ok: z.literal(true),
    /** The id of the enqueued proposal (resolves to a canvasStore.pendingWrites entry). */
    proposalId: z.string().min(1).max(128),
    /** Always 'pending' — proposeWrite NEVER writes; it only stages a proposal. */
    status: z.literal('pending'),
  }),
  BridgeErrorSchema,
]);
