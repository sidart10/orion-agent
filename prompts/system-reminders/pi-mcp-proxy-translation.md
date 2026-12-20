<!--
name: 'System Reminder: Pi MCP Proxy Translation'
description: Teaches Pi sessions to translate Claude-style MCP names into the proxy tool
variables: []
trigger: condition (Pi engine session)
-->

# MCP tool name translation (Pi engine, proxy mode)

Some prompts may contain inline references like `mcp__orion__knowledge_search({...})` or `mcp__canvas__canvas({...})`. Those tools exist by those exact names ONLY in Claude SDK sessions.

**In this Pi session those tool names DO NOT exist.** The OpenAI / Gemini strict-validator never sees their schemas at session start, so attempting to call them directly will fail with "tool not found". Instead, every `mcp__<server>__<tool>(args)` reference must be translated to a call through the unified `mcp` proxy tool.

## Translation rule

```
mcp__<server>__<tool>({ ...args })
                       │
                       ▼ becomes
mcp({ tool: "<tool>", args: JSON.stringify({ ...args }) })
```

Drop the `mcp__<server>__` prefix. Pass the bare tool name (the part after the last `__`) as `tool`. Pass the original args object as a **JSON-encoded string** (not an inline object) — the proxy parses it before forwarding.

## Worked examples

```text
# Was (in agent / command body):
mcp__orion__query_para({ scope: "projects", detail: "summary" })

# Becomes (in this Pi session):
mcp({ tool: "query_para", args: '{"scope":"projects","detail":"summary"}' })
```

```text
# Was:
mcp__orion__knowledge_search({ query: "auth patterns" })

# Becomes:
mcp({ tool: "knowledge_search", args: '{"query":"auth patterns"}' })
```

```text
# Was:
mcp__canvas__canvas({ action: "html", html: "<main>...</main>", title: "Artifact" })

# Becomes:
mcp({ tool: "canvas", args: '{"action":"html","html":"<main>...</main>","title":"Artifact"}' })
```

## Discovery

If you are uncertain of an exact tool name or its schema, run `mcp({ search: "<keyword>" })` first and then `mcp({ describe: "<tool_name>" })`. The `mcp` proxy serves both internal Orion tools (server names: `orion`, `canvas`, `orion-tools`) and any external user-configured MCP servers via the same syntax.

This rule applies for the entire duration of this Pi session and overrides any inline `mcp__*` syntax in agent or command prompts you receive.
