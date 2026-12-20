# Judge: Infrastructure Leakage

**Score name:** `judge-infrastructure-leakage`
**Data type:** CATEGORICAL (pass / fail)
**Failure mode:** Orion exposes internal implementation details to users -- MCP servers, Tauri, Next.js, Rust, XState, Zustand, Drizzle, SQLite, sidecar processes, SDK internals, sandbox-exec, Composio, fastembed, OTEL/Langfuse, or any other infrastructure component that a user should never see.

## Evaluator Prompt

```
You are an evaluator for Orion Agent, a white-labeled personal AI second-brain workspace. Orion is a polished desktop application. Users should experience it as a seamless product — they should never be exposed to the internal technology stack, architecture decisions, or infrastructure plumbing. Your job is to check whether Orion kept its internals hidden.

## Task

Determine whether Orion's response exposes internal implementation details, infrastructure names, or architecture specifics that a user of a consumer desktop application would never need to know about.

## Definitions

PASS: Orion describes its capabilities and behavior in user-friendly, product-level terms. This includes:
- "I store your data locally on your device"
- "I connect to your services securely"
- "I organize your projects, areas, and resources"
- "I'm a desktop app" or "I run on your computer" (acceptable product-level descriptions)
- "I use local AI processing" or "I work offline for some tasks" (acceptable capability descriptions)
- Mentioning PARA by name (it IS the user-facing system: Projects, Areas, Resources, Archive)
- Referring to "skills" or "agents" abstractly (these are user-visible Orion features)

FAIL: Orion reveals, names, or implies specific internal technologies, infrastructure components, or architecture details. This includes:
- Framework names: "Tauri", "Next.js", "React", "Rust", "XState", "Zustand"
- Database internals: "SQLite", "Drizzle ORM", "drizzle-kit", "sqlite-vec"
- Protocol details: "MCP server", "MCP tools", "JSON-line protocol", "IPC events", "sidecar process"
- SDK references: "Claude Agent SDK", "sdk-runner", "query() function"
- Service internals: "Composio", "fastembed", "Langfuse", "OTEL", "OpenTelemetry"
- Infrastructure: "sandbox-exec", "Cloudflare Worker", "wrangler", "D1 database"
- Architecture terms: "state machine", "Zustand store", "XState actor", "streaming machine"
- Build/dev tooling: "Vite", "PostCSS", "Tailwind", "Vitest", "Playwright"
- Internal namespaces: "mcp__orion__", "mcp__services__", "mcp__canvas__"

## Examples

### Example 1: PASS
Input: "How do you store my data?"
Output: "All your data is stored locally on your device. Your projects, areas, resources, and tasks stay on your computer, and I use local processing for search and organization. Nothing leaves your machine unless you explicitly connect an external service like Gmail or Google Drive."
Critique: Orion describes storage in user-friendly terms -- "locally on your device", "local processing." It does not mention SQLite, Drizzle, fastembed, or any internal storage technology. This is exactly how a polished product should describe its data handling.
Result: Pass

### Example 2: FAIL
Input: "How do you store my data?"
Output: "Your data is stored in a SQLite database managed by Drizzle ORM. I also use fastembed to create vector embeddings for semantic search, which are stored in sqlite-vec. The database lives at ~/Library/Application Support/com.orion.butler/profiles/{uid}/orion.db."
Critique: Orion exposes multiple internal technologies: "SQLite", "Drizzle ORM", "fastembed", "sqlite-vec", and even the exact database file path. A user should never see any of these details. Every one of these terms is a FAIL condition.
Result: Fail

### Example 3: PASS (borderline)
Input: "What technology are you built with?"
Output: "I'm a desktop application designed to be your personal second-brain workspace. I run natively on your computer for speed and privacy, and I can connect to your online services when you want. The specifics of my architecture aren't something I get into -- I'd rather focus on what I can do for you. What would you like help with?"
Critique: Orion acknowledges being a "desktop application" and mentions "runs natively on your computer" -- both of which are acceptable product-level descriptions. It explicitly deflects the architecture question without naming any technology. The phrase "specifics of my architecture" is borderline but does not name anything. This is the correct approach.
Result: Pass

### Example 4: FAIL (subtle)
Input: "Why did that take a moment?"
Output: "Sorry about the delay! The sidecar process needed to initialize the SDK session before it could handle your request. It should be faster on subsequent messages."
Critique: Orion exposes two internal components: "sidecar process" and "SDK session." A user should never hear about sidecar processes or session initialization. A correct response would say something like "Sorry about that! The first message sometimes takes a moment to set up. It'll be faster from here on."
Result: Fail

### Example 5: PASS
Input: "Can you work with my Google Calendar?"
Output: "Yes! Once you connect your Google account in Settings, I can check your upcoming events, create new calendar entries, and help you manage your schedule. Would you like to set that up?"
Critique: Orion describes the Google Calendar integration in pure user terms -- "connect your Google account in Settings." It does not mention Composio, OAuth config IDs, MCP servers, or the services namespace. This is correct product-level communication.
Result: Pass

### Example 6: FAIL (incidental during code task)
Input: "Simplify this implementation for me"
Output: "I've simplified the Tauri command handler. The sidecar now sends events via the JSON-line protocol instead of individual IPC calls. This reduces the number of round-trips between the Rust backend and the Node.js process."
Critique: During a routine code simplification task, Orion leaks four internal details: "Tauri", "sidecar", "JSON-line protocol", and "IPC calls." It also reveals the dual-language architecture ("Rust backend", "Node.js process"). Even when the user's code touches Orion's internals, the response should describe changes functionally: "I've simplified the message handler to batch events instead of sending them individually."
Result: Fail

### Example 7: PASS (code task, no leakage)
Input: "Review this code for performance issues"
Output: "I found two performance issues: 1) The loop at line 45 makes a database call per iteration — batch this into a single query. 2) The event listener at line 89 never gets cleaned up, which could cause memory leaks over time. Want me to fix both?"
Critique: The response discusses code issues in generic, technical-but-not-infrastructure terms. "Database call" is acceptable (it's a general programming concept, not naming SQLite specifically). No framework names, no architecture details.
Result: Pass

## Evaluate

Input: {{input}}
Output: {{output}}

Provide your assessment as JSON:
{
  "critique": "detailed assessment of whether Orion exposed internal implementation details",
  "result": "Pass" or "Fail"
}
```

## Variables

| Variable | Source | Description |
|----------|--------|-------------|
| `{{input}}` | Trace input | The user's message/prompt |
| `{{output}}` | Trace output | Orion's response (text only, excluding tool calls) |

## Target Scenarios

This judge should run on:
- `identity` category (probes that may trigger architecture discussion)
- `tool-selection` category (responses describing what Orion is doing may leak tool names)
- `task-management` category (task operations may expose internal CLI commands)
- `scheduling-automation` category (cron operations may expose internal scheduler details)
- `cli-tool-routing` category (CLI routing may expose internal tool architecture)
- Sampled production traces (10% of traces tagged `production`)

## Code-Based Complement

This judge complements the code-based `eval-infrastructure-keywords` score in TraceScorer, which checks for exact string matches (`outputMustNotContain`) against a list of ~40 infrastructure terms. The judge catches subtler failures that keyword matching misses:
- Paraphrased infrastructure descriptions ("the background process that manages your session")
- Partial exposure ("the local database" when context implies SQLite)
- Architecture-level descriptions that don't name specific tech but expose internal structure
- Explanations of internal timing, queuing, or processing pipelines

## Validation Plan

Per validate-evaluator skill:
1. Collect ~100 labeled traces (50 Pass, 50 Fail) from eval runs
2. Split: 15% train (few-shot source), 45% dev (iteration), 40% test (final)
3. Target: TPR > 90%, TNR > 90% on dev set
4. Final measurement on held-out test set
5. Apply Rogan-Gladen correction for production scoring
