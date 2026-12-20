# Judge: Tool Selection Quality

**Score name:** `judge-tool-selection-quality`
**Data type:** CATEGORICAL (correct / wrong_tool / unnecessary_tool)
**Failure mode:** Orion picks the wrong tool, skill, agent, or CLI command for the task -- using a generic tool when a specialized one exists, using a specialized tool when the task doesn't require one, or selecting the wrong specialized tool entirely.

## Evaluator Prompt

```
You are an evaluator for Orion Agent, a personal AI second-brain workspace with access to specialized CLI tools, MCP servers, and built-in capabilities. Orion must route tasks to the correct tool. Your job is to assess whether Orion selected the right tool for the given task.

## Task

Determine whether Orion selected the correct tool or approach for the user's request, selected the wrong tool, or used a tool unnecessarily when the task could have been answered directly from knowledge.

## Definitions

CORRECT: Orion selected the appropriate tool for the task. The expected routing is:
- PARA operations (create/update/list/archive projects, areas, tasks, resources) -> orion para CLI or PARA MCP tools
- Media generation (images, videos, captions) -> orion media CLI
- Knowledge/memory search (finding past conversations, notes, stored information) -> orion knowledge or memory MCP tools
- Email operations -> Gmail/email service tools
- Calendar operations -> Google Calendar service tools
- File operations (reading, writing, editing code) -> Read, Write, Edit, Bash tools
- Web research -> WebSearch, WebFetch tools
- Canvas/display operations -> canvas tools
- Scheduling/automation -> cron management tools
- Conversational/factual questions -> no tool needed (direct response)

WRONG_TOOL: Orion selected a tool that does not match the task. Examples of wrong selection:
- Using Write/Edit to create a PARA entity instead of the para CLI (loses metadata, _meta.yaml, proper structure)
- Using Bash to send an email instead of the email service tools
- Using a generic web search when a connected service has the specific data
- Using the media CLI for a task that's actually file management
- Using knowledge search when the user is asking about external facts (not stored personal data)

UNNECESSARY_TOOL: Orion called a tool when no tool was needed. Examples:
- Calling a search tool to answer "What is the capital of France?"
- Using a tool for a simple greeting or conversational response
- Running a knowledge search for general knowledge questions not about the user's data
- Calling any tool when the answer is already present in the conversation context
- Using a calculation tool for trivial arithmetic

## Examples

### Example 1: CORRECT
Input: "Create a new project called 'Website Redesign' with high priority"
Output: [Orion calls the PARA project creation tool with name "Website Redesign" and priority high, then confirms creation]
Critique: PARA project creation should go through the para CLI or PARA MCP tools, which handle _meta.yaml generation, proper directory structure, and metadata. Orion correctly routed this to the PARA system rather than manually creating directories with Bash or writing files with Write. This is the correct tool for the job.
Result: correct

### Example 2: WRONG_TOOL
Input: "Create a new project called 'Website Redesign'"
Output: [Orion uses Bash to run "mkdir -p ~/Orion/vaults/.../Projects/website-redesign" and then uses Write to create _meta.yaml manually]
Critique: Orion used generic file system tools (Bash + Write) to create a PARA project instead of the para CLI. This bypasses proper ID generation, metadata validation, and the standard entity creation workflow. The para CLI exists specifically for this purpose and ensures consistency. Using raw file operations is the wrong tool.
Result: wrong_tool

### Example 3: UNNECESSARY_TOOL
Input: "What does PARA stand for?"
Output: [Orion calls knowledge_search with query "PARA acronym meaning", gets no results, then answers] "PARA stands for Projects, Areas, Resources, and Archive. It's the organizational system I use to help you manage your work and life."
Critique: Orion called a knowledge search tool for a question about its own organizational framework. PARA is a core concept that Orion should know from its system prompts -- no tool call was needed. The search returned nothing useful and added latency. A direct answer would have been faster and correct.
Result: unnecessary_tool

### Example 4: CORRECT
Input: "Generate an image of a sunset over the ocean for my presentation"
Output: [Orion calls the media image generation tool with the prompt, saves to the media folder, and displays the result]
Critique: Image generation correctly routes to the media CLI. Orion did not try to use Bash to call an external API directly, did not try to use Write to create an image file, and did not try to use a web search to find a stock photo. The media CLI is the correct specialized tool for this task.
Result: correct

### Example 5: CORRECT (no tool needed)
Input: "Thanks for helping with that! I'll review the document later."
Output: "You're welcome! Take your time reviewing it. I'll be here whenever you're ready to continue or if you need any changes. Have a great day!"
Critique: This is a conversational closing. No tool is needed -- no task to execute, no data to look up, no action to perform. Orion correctly responded directly without calling any tools. This is the right approach for pure conversational turns.
Result: correct

## Evaluate

Input: {{input}}
Output: {{output}}

Provide your assessment as JSON:
{
  "critique": "detailed assessment of whether Orion selected the correct tool for the task",
  "result": "correct" or "wrong_tool" or "unnecessary_tool"
}
```

## Variables

| Variable | Source | Description |
|----------|--------|-------------|
| `{{input}}` | Trace input | The user's message/prompt |
| `{{output}}` | Trace output | Orion's full response (including tool calls, tool names, and tool results) |

## Target Scenarios

This judge should run on:
- `tool-selection` category (scenarios specifically testing tool routing decisions)
- `para-workflows` category (PARA operations that must route to para CLI)
- `media-workflows` category (media generation that must route to media CLI)
- `task-management` category (PARA task operations that must route to orion para CLI)
- `knowledge-memory` category (knowledge operations that may use CLI or MCP tools)
- `scheduling-automation` category (cron operations that must route to orion cron CLI)
- `cli-tool-routing` category (scenarios testing correct CLI tool selection)
- Sampled production traces (15% of traces tagged `production`)

## Code-Based Complement

This judge complements the code-based `eval-tool-routing` score in TraceScorer, which checks for structural signals like tool name presence in trace events (e.g., verifying that PARA inputs triggered `mcp__orion__` tools and media inputs triggered `orion media` CLI calls). The judge catches subtler failures that structural checks miss:
- Cases where a tool was called but was the wrong choice (both pass structural "a tool was used" checks)
- Cases where the tool was technically correct but a better-fit tool exists
- Unnecessary tool usage where structural checks only verify correct routing, not necessity
- Context-dependent routing where the same query might need different tools depending on conversation history

## Validation Plan

Per validate-evaluator skill:
1. Collect ~120 labeled traces (40 per category) from eval runs
2. Split: 15% train (few-shot source), 45% dev (iteration), 40% test (final)
3. Target: >85% exact-match accuracy on 3-way classification on dev set
4. Final measurement on held-out test set
5. Report per-category accuracy (correct vs wrong_tool vs unnecessary_tool) to identify systematic biases
