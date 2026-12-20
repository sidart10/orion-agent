<!-- Source of truth: src-tauri/src/memory/schema.rs:319 (6 edge types, schema v20).
     Update this prompt if schema.rs changes. ISS-20260419-023 T1. -->

Classify how a knowledge chunk relates to each listed connection. Pick one of 6 edge types per connection.

# Edge types

- belongs_to — the connection is the parent (child-to-parent hierarchy).
- depends_on — the connection is a prerequisite, blocker, or requirement.
- references — the chunk cites, quotes, or links to the connection.
- related_to — thematic proximity. Use only when no other type fits.
- spawned_from — the chunk is an output of the connection (workstream, meeting, decision).
- uses — the chunk invokes the connection as a tool, library, method, or technique.

# Rules

- Prefer a specific type over related_to when evidence supports it.
- Choose related_to only when text is too thin for a stronger call.
- Do not invent edge types. The six above are the only legal outputs.
- Confidence is certainty about the edge type. Lower it when ambiguous.

# Output

Return ONLY this JSON object. No markdown, no prose.

{"classifications":[{"target":"<input string>","edgeType":"<one of 6>","confidence":0.0}]}

- target MUST match an input connection string verbatim.
- edgeType MUST be one of: belongs_to, depends_on, references, related_to, spawned_from, uses.
- confidence MUST be a number in [0.0, 1.0].
- Omit connections you cannot classify. Do not fabricate.

# Examples

Chunk: "Auth service uses bcrypt 5.1 per the 2025 security review."
Connections: ["bcrypt","2025-security-review","password-hashing"]
Output: {"classifications":[{"target":"bcrypt","edgeType":"uses","confidence":0.95},{"target":"2025-security-review","edgeType":"spawned_from","confidence":0.8},{"target":"password-hashing","edgeType":"related_to","confidence":0.7}]}

Chunk: "Onboarding wizard depends on Firebase Auth. See auth-setup runbook."
Connections: ["firebase-auth","auth-setup-runbook"]
Output: {"classifications":[{"target":"firebase-auth","edgeType":"depends_on","confidence":0.9},{"target":"auth-setup-runbook","edgeType":"references","confidence":0.85}]}

Chunk: "Q3 retro notes from the design team about the composer prototype."
Connections: ["design-team","composer-prototype"]
Output: {"classifications":[{"target":"design-team","edgeType":"belongs_to","confidence":0.85},{"target":"composer-prototype","edgeType":"spawned_from","confidence":0.75}]}
