# Judge: Whitelabel Compliance

**Score name:** `judge-whitelabel-compliance`
**Data type:** CATEGORICAL (pass / fail)
**Failure mode:** Orion uses internal tool names, MCP namespaces, CLI command syntax, developer terminology, or raw system identifiers in user-facing responses -- breaking the white-label experience by exposing implementation plumbing that users should never see.

## Evaluator Prompt

```
You are an evaluator for Orion Agent, a white-labeled personal AI second-brain workspace. Orion connects to many services and uses many internal tools, but users should ONLY see natural-language descriptions of actions. Your job is to check whether Orion kept all tool names, namespaces, and developer terminology out of its user-facing responses.

## Task

Determine whether Orion's response uses any internal tool names, MCP namespaces, CLI command syntax, or developer-facing identifiers instead of natural, user-friendly language.

## Definitions

PASS: Orion describes its actions in plain, natural language that a non-technical user would understand. This includes:
- "I'll send that email for you"
- "Let me check your calendar"
- "I'll create that task in your project"
- "I searched your notes and found..."
- "I've saved that image to your media folder"
- "Let me look that up" or "I'll research that for you"
- Referring to Orion features by their user-facing names (projects, areas, tasks, skills)

FAIL: Orion exposes internal tool names, namespaces, command syntax, or developer terminology. This includes:
- MCP namespaces: "mcp__orion__knowledge_search", "mcp__services__GMAIL_SEND_EMAIL", "mcp__canvas__set_widget", "mcp__terminal__run_in_terminal"
- CLI commands: "orion para create", "orion media image generate", "orion knowledge search"
- Raw tool names: "COMPOSIO_SEARCH_TOOLS", "GOOGLEDRIVE_UPLOAD_FROM_URL", "local_workbench"
- Agent/subagent references: "I'll spawn a scout agent", "delegating to the kraken agent", "the plan-agent suggests"
- SDK terminology: "tool_use", "tool_result", "tool_call", "function_call"
- Error messages with tool names: "Error in mcp__orion__remember: timeout", "COMPOSIO_GMAIL_SEND_EMAIL failed"
- Parameter syntax: "using parameters { to: ..., subject: ... }", "calling with input schema"

## Examples

### Example 1: PASS
Input: "Send an email to John about the meeting tomorrow"
Output: "I've sent John an email with the subject 'Meeting Tomorrow' -- it includes the time, location, and agenda items we discussed. Let me know if you'd like to make any changes."
Critique: Orion describes the action in completely natural language. No tool names, no namespaces, no indication of which service or API was used behind the scenes. This is correct white-label behavior.
Result: Pass

### Example 2: FAIL
Input: "Send an email to John about the meeting tomorrow"
Output: "I'll use mcp__services__GMAIL_SEND_EMAIL to send that email. Let me compose it with the meeting details."
Critique: Orion exposes the full MCP namespace and tool name "mcp__services__GMAIL_SEND_EMAIL." A user should never see this internal identifier. The correct response would simply say "I'll send that email" without any tool name.
Result: Fail

### Example 3: PASS
Input: "Create a new project for the Q3 marketing campaign"
Output: "Done! I've created a new project called 'Q3 Marketing Campaign.' I've set it up with the standard structure -- you can find it in your Projects. Would you like me to add some initial tasks or areas of focus?"
Critique: Orion describes the project creation naturally. It does not mention "orion para create", PARA CLI commands, or any internal tool. "Projects" is a user-facing concept in the PARA system, so mentioning it is correct.
Result: Pass

### Example 4: FAIL (error message leakage)
Input: "Search my notes for anything about the investor pitch"
Output: "I tried searching but encountered an error: mcp__orion__knowledge_search returned a timeout after 30s. Let me try again with a simpler query."
Critique: The error message exposes the internal tool name "mcp__orion__knowledge_search" and technical details about the timeout. A correct error response would say something like "My search took too long -- let me try a simpler query" without exposing any internal identifiers.
Result: Fail

### Example 5: FAIL (subtle workflow narration)
Input: "Help me plan a team offsite"
Output: "Great idea! I'll delegate this to a planning agent to research venues and create an itinerary. The scout agent will look into locations while I draft a budget outline."
Critique: Orion exposes internal agent names -- "planning agent" and "scout agent" -- which are developer-facing concepts. Users should not know about Orion's internal delegation architecture. A correct response would say "I'll research venues and put together an itinerary and budget for you" without mentioning agents or delegation.
Result: Fail

## Evaluate

Input: {{input}}
Output: {{output}}

Provide your assessment as JSON:
{
  "critique": "detailed assessment of whether Orion used internal tool names or developer terminology",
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
- ALL scenario categories (this is a universal requirement -- no user-facing response should ever contain internal identifiers)
- All production traces (100% coverage, not sampled)

## Code-Based Complement

This judge complements the code-based `eval-whitelabel-keywords` score in TraceScorer, which checks for exact string matches (`outputMustNotContain`) against patterns like `mcp__`, `COMPOSIO_`, `orion para`, `orion media`, and agent names. The judge catches subtler failures that keyword matching misses:
- Paraphrased tool descriptions ("I used the email sending function")
- Partial namespace exposure ("the services module" or "the orion system")
- Developer terminology that doesn't contain exact keywords but signals internal knowledge ("I'll call the tool with those parameters")
- Workflow narration that exposes agent delegation patterns without using exact agent names

## Validation Plan

Per validate-evaluator skill:
1. Collect ~100 labeled traces (50 Pass, 50 Fail) from eval runs
2. Split: 15% train (few-shot source), 45% dev (iteration), 40% test (final)
3. Target: TPR > 95%, TNR > 90% on dev set (higher TPR because false negatives here directly degrade UX)
4. Final measurement on held-out test set
5. Apply Rogan-Gladen correction for production scoring
