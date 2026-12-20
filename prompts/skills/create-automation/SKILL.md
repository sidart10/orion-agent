---
name: create-automation
description: "Build and schedule automations. Use when the user describes anything that should happen on a schedule, recurrently, or in response to events. Also use for editing existing automations."
trigger: "automate|schedule|recurring|every day|every week|cron|set up automation|trigger when"
commandName: create-automation
argument-hint: "[new|edit]"
version: "1.2.0"
---

# /create-automation — Structured Automation Wizard

**YOU MUST FOLLOW THESE PHASES IN ORDER. Do not skip any phase. Do not combine phases.**

Build a reliable automation through a 5-phase pipeline: Interview → Plan → Build → Demo → Ship.
Every decision point uses AskUserQuestion with concrete options. No prose questions.

## Core Principle

An automation is: **do X on a schedule**. The tools are secondary to the outcome.
First understand WHAT, then figure out HOW. Not the other way around.

### Automation Spectrum

| Type | Example | Execution Strategy |
|------|---------|-------------------|
| Local-only | Summarize ~/Orion/ notes weekly | Agent -- Bash, Read/Write, no external services |
| External services | Post stock prices to Slack daily | Agent -- MCP service tools |
| Mixed | Check calendar, draft prep notes, save locally | Agent -- MCP service tools + local filesystem |
| MCP-only | Run custom MCP tool every morning | Agent -- whatever MCP servers are configured |
| AI reasoning | Triage inbox by importance, summarize | Agent -- Claude judgment + tools as needed |

Not every automation needs external services.
The wizard figures out which tools are needed based on the goal.

---

## Phase 1: Interview (2-3 exchanges max)

### Step 1.1: Goal Discovery

Ask ONE question to understand intent:

```
AskUserQuestion(
  question: "What would you like to automate? Describe the outcome, not the steps.",
  header: "Goal",
  options: [
    { label: "Notification / Alert", description: "Get notified when something happens or at a regular time" },
    { label: "Data Pipeline", description: "Fetch data, transform it, send it somewhere" },
    { label: "Triage / Review", description: "Process items (emails, PRs, tasks) and categorize or summarize" },
    { label: "Content Creation", description: "Generate and publish content (posts, reports, summaries)" },
  ],
  multiSelect: false
)
```

The user will pick a type OR describe their goal in "Other". Either way, extract:
- **Outcome**: The end result they want
- **Services**: Any mentioned apps/data sources (Gmail, Slack, GitHub, local files, etc.)
- **Complexity**: Simple (1-2 steps) vs. compound (3+ steps, conditional logic)

If the goal is too vague after this, ask ONE follow-up:
"What part of your day or workflow feels the most repetitive or tedious?"

Do NOT ask more than 2 questions in Phase 1.

### Step 1.2: Schedule Discovery

```
AskUserQuestion(
  question: "How often should this run?",
  header: "Frequency",
  options: [
    { label: "Every morning", description: "Once daily, typically 7-9am" },
    { label: "Multiple times per day", description: "Every few hours or at specific times" },
    { label: "Weekly", description: "Once a week on a specific day" },
    { label: "On demand / one-time", description: "Run it once now, maybe schedule later" },
  ],
  multiSelect: false
)
```

Extract: schedule kind (at/every/cron), approximate timing, timezone hints.

**After Phase 1, you must have**: outcome, likely services, complexity, frequency.
If you don't have all four, ask ONE more targeted question. Then move on.

---

## Phase 2: Capability Audit & Plan (mostly Claude working, 1 user exchange)

### Step 2.1: Determine Tool Requirements

Based on Phase 1, classify what tools this automation needs:

| If the automation needs... | Check... |
|---------------------------|----------|
| External services (Gmail, Slack, GitHub, etc.) | Check which MCP service tools are available |
| Local filesystem (~/Orion/, project files) | Bash/Read/Write -- always available in agent mode |
| Custom MCP tools | Check which MCP servers are active in this session |
| No tools (pure AI reasoning + text output) | Agent mode with simple prompt |

**IMPORTANT**: Only check service tools if the automation actually needs external
services. For local-only automations, skip directly to Step 2.3.

### Step 2.2: Connection & Tool Audit (if external services needed)

#### 2.2a: Check Active Connections

Check which services are connected and available. Report ONLY services relevant to the user's goal:
"I checked your connected services:
 - Gmail (connected)
 - Slack (connected)
 - GitHub (not connected -- would need setup)"

#### 2.2b: Discover Available Actions

Check which MCP service tools are available for the needed services.

#### 2.2c: Handle Missing Connections

If a required service is not connected:

```
AskUserQuestion(
  question: "Your automation needs [SERVICE] but it's not connected yet. What should we do?",
  header: "Connection",
  options: [
    { label: "Connect now", description: "I'll start the OAuth flow — takes ~30 seconds" },
    { label: "Skip this service", description: "Design the automation without it, connect later" },
    { label: "Use a different service", description: "Let me suggest alternatives" },
  ],
  multiSelect: false
)
```

If "Connect now": initiate the connection flow -- the UI renders an OAuth card automatically. Wait for the user to complete the OAuth flow before proceeding.

### Step 2.3: Present the Plan

Summarize your findings and proposed approach:

"Here's what I'd build:

 **Goal**: [outcome in plain English]
 **Steps**: [numbered list of what the automation will do]
 **Tools needed**: [list of services/tools or 'local only']
 **Estimated cost**: [~$X.XX per run]
 **Schedule**: [frequency from Phase 1]

 Does this look right?"

```
AskUserQuestion(
  question: "Does this plan look right?",
  header: "Plan",
  options: [
    { label: "Looks good, build it", description: "Proceed to building the workflow" },
    { label: "Change the steps", description: "I want to adjust what it does" },
    { label: "Change the approach", description: "I want different tools or a different design" },
  ],
  multiSelect: false
)
```

**Gate**: Do NOT proceed to Phase 3 until the user confirms the plan.

---

## Phase 3: Build the Workflow

### Step 3.1: Build Agent Workflow

Construct a structured workflow in this format:

```markdown
# [Automation Name]

## Objective
[One sentence: what this automation achieves]

## Steps

### Step 1: [Action Name]
[Exact instructions including tool names if applicable]
- Tool: Use the appropriate MCP service tool
  OR: Use Bash to run `command`
  OR: Read file at `~/Orion/path/to/file`
- Input: [what to pass]
- Expected output: [what to expect]

### Step 2: [Action Name]
[...]

### Step N: [Final Action]
[...]

## Error Handling
- If Step X fails: [specific recovery action]
- If [service] is unavailable: [fallback behavior]

## Output
[What the automation reports back when done]
```

**Rules for workflow writing:**
- Use EXACT tool names when known
- Include expected inputs and outputs for each step
- Add error handling for every step that can fail
- For local operations, specify exact paths and commands
- Do NOT use vague instructions like "check the email" -- specify the tool and parameters

### Step 3.2: Confirm the Workflow

Present the complete workflow to the user:

```
AskUserQuestion(
  question: "Here's the workflow I've built. Ready to test it?",
  header: "Review",
  options: [
    { label: "Run the test", description: "Execute this workflow once right now to verify it works" },
    { label: "Edit a step", description: "I want to change something before testing" },
    { label: "Start over", description: "This isn't what I wanted — go back to Phase 1" },
  ],
  multiSelect: false
)
```

**Gate**: Do NOT proceed to Phase 4 until user confirms the workflow.

---

## Phase 4: Live Demo (REQUIRED — never skip)

### Step 4.1: Warn About Side Effects

Before executing, ALWAYS warn:

"⚠️ This test will execute the automation FOR REAL. It will actually:
 - [list every externally-visible action: send emails, post to Slack, etc.]
 - [or: 'Only read/write local files — no external side effects']

 Confirm to proceed."

```
AskUserQuestion(
  question: "This test will perform real actions. Proceed?",
  header: "Confirm",
  options: [
    { label: "Yes, run it", description: "Execute the workflow now with real services" },
    { label: "No, let me edit first", description: "Go back and adjust the workflow" },
  ],
  multiSelect: false
)
```

### Step 4.2: Execute

Execute each step of the workflow in the current session, using the exact tools specified. Follow the workflow instructions literally.

### Step 4.3: Show Results

Present the results clearly:
- What each step produced
- Whether all steps succeeded
- The final output/deliverable

### Step 4.4: Evaluate

```
AskUserQuestion(
  question: "How did the test run go?",
  header: "Result",
  options: [
    { label: "Worked perfectly", description: "Schedule this automation as-is" },
    { label: "Mostly worked, needs tweaks", description: "I'll tell you what to change" },
    { label: "Failed — need to rethink", description: "Something went wrong, let's debug" },
    { label: "Cancel", description: "I don't want this automation anymore" },
  ],
  multiSelect: false
)
```

**If "Mostly worked"**: Ask what to change, edit the workflow, re-run demo (loop Phase 3-4).
**If "Failed"**: Diagnose the failure, fix the workflow, re-run demo (loop Phase 3-4).
**If "Cancel"**: End gracefully. Do NOT create a schedule.

**Gate**: Do NOT proceed to Phase 5 until the demo passes and user confirms "Worked perfectly".

---

## Phase 5: Schedule & Ship

### Step 5.1: Finalize Schedule

Based on Phase 1 frequency, propose exact timing:

```
AskUserQuestion(
  question: "When should this automation run?",
  header: "Schedule",
  options: [
    { label: "[inferred schedule, e.g. 'Weekdays at 8:30am']", description: "Based on what you told me" },
    { label: "Custom schedule", description: "I want to set a specific time/frequency" },
    { label: "Run once (don't schedule)", description: "The test run was enough — don't create a recurring job" },
  ],
  multiSelect: false
)
```

If "Custom schedule": ask for specifics via AskUserQuestion (cron expression, interval, or specific datetime).

Convert to `--kind` + `--config` CLI flags:
- "Every morning at 8am" → `--kind cron --config '{"expr": "0 8 * * *"}'`
- "Every 2 hours" → `--kind every --config '{"everyMs": 7200000}'`
- "Next Tuesday at 3pm" → `--kind at --config '{"at": "2026-02-24T15:00:00Z"}'`

### Effort & Session Mode (optional tuning flags)

Two optional flags tune how each run executes. Omit both unless the automation clearly needs them — the defaults are right for most jobs.

- `--effort low|medium|high|max` — thinking budget per run. Defaults to `low` for cost-efficient background work. Raise it only when the automation does real multi-step reasoning (e.g. triage with judgment → `medium`; deep analysis or writing → `high`). Higher effort is 5-10× the cost with no benefit on routine fetch-and-summarize jobs.
- `--session-mode isolated|persistent|project` — conversation state across runs. Defaults to `isolated` (fresh session every run — correct for almost everything). Use `persistent` only when the job must accumulate state across runs (e.g. "track how this changes over time"). Use `project` when the automation belongs to a PARA project and should run in that project's directory with its CLAUDE.md context loaded (pair with `--project-id`).

Invalid values are rejected at create time (same enums the executor enforces at dispatch).

### Step 5.2: Entity Linking (optional)

If the automation relates to a PARA project or area:

```
AskUserQuestion(
  question: "Link this automation to a project or area?",
  header: "Context",
  options: [
    { label: "No — standalone automation", description: "Not linked to any project or area" },
    { label: "[detected project name]", description: "Link to this project" },
    { label: "[detected area name]", description: "Link to this area" },
  ],
  multiSelect: false
)
```

Only offer this if there's a clear link. Skip entirely for generic automations.

### Step 5.3: Final Preview & Create

Show the complete automation summary:

"Here's your automation:

 **Name**: [name]
 **Schedule**: [human-readable schedule]
 **What it does**: [1-2 sentence summary]
 **Estimated cost**: ~$X.XX per run (~$X.XX/month)
 **Services**: [list of external services used, or 'Local only']

 Creating now..."

```
AskUserQuestion(
  question: "Everything look right? This will create the scheduled automation.",
  header: "Confirm",
  options: [
    { label: "Create it", description: "Schedule the automation" },
    { label: "Edit something", description: "I want to change something before creating" },
    { label: "Cancel", description: "Don't create this automation" },
  ],
  multiSelect: false
)
```

**If "Create it"**: Create the automation via CLI:

```bash
orion cron create \
  --name "[automation name]" \
  --kind [at|every|cron] \
  --config '{"expr": "0 8 * * 1-5", "tz": "America/New_York"}' \
  --message "[brief summary of what the automation does]" \
  --workflow "[full structured workflow markdown from Phase 3]" \
  --approved-tools "TOOL_SLUG_1,TOOL_SLUG_2" \
  --services "gmail,slack" \
  --effort low \
  --session-mode isolated
```

Confirm creation:
"✓ Automation created! Next run: [date/time]. Manage in Settings → Automations."

---

## Knowledge Gap Signals

When the user says these things, take these actions:

| Signal | Meaning | Action |
|--------|---------|--------|
| "Just do whatever" | Doesn't know what's possible | Show 2-3 concrete examples relevant to their connected services |
| "I think [service] can do that" | Uncertain about capabilities | Check available MCP service tools to verify before designing around it |
| "Something like Zapier" | Expects simple if/then | Design a simple agent workflow with fixed steps |
| "I want it to be smart" | Needs AI reasoning | Build a workflow with clear judgment steps |
| "It needs to read my files" | Local filesystem access | Use Bash/Read/Write in the workflow |
| "Can it use [unknown tool]?" | Wants unsupported service | Check available MCP service tools; if not found, explain limitations |

---

## Anti-Patterns (NEVER do these)

1. **Do NOT skip the demo** -- Every automation must be tested before scheduling. No exceptions.
   A failed test is better than a broken scheduled job that runs at 3am.

2. **Do NOT use vague tool references** -- "use Gmail" is wrong. Specify the exact tool and action.
   Exact names prevent the child Claude from improvising.

3. **Do NOT default to external services** -- If the automation only needs local files, Bash, or Read/Write,
   don't involve external services at all. An automation that summarizes ~/Orion/ notes needs zero external services.

4. **Do NOT store a vague prompt** -- The whole point of this skill is deterministic workflows.
   `payload.message = "check my email"` is the OLD way. `payload.workflow = "## Step 1: ..."` is the new way.

5. **Do NOT combine Phase 1 questions** -- Ask goal first, THEN frequency. Combining them
   overwhelms the user and produces vague answers.

6. **Do NOT schedule without confirming cost** -- Always show estimated cost per run and monthly
   before creating.

7. **Do NOT ask more than 2 questions per phase** -- If you need more info, infer from context.
   The user came here to build, not to be interviewed.

8. **Do NOT present raw JSON or technical field names** -- Always translate to plain English.
   "--kind cron" becomes "Weekdays at 8:30am".

9. **Do NOT proceed past a gate without explicit user confirmation via AskUserQuestion** --
    Prose responses like "sounds good" don't count. Use the AskUserQuestion tool.

---

## Error Recovery

| Situation | Recovery |
|-----------|----------|
| Service tool search returns nothing useful | Try broader/alternative search terms. If still nothing, the service may not be supported -- tell the user honestly. |
| Required service not connected | Offer to connect (Phase 2.2c). If user declines, redesign without that service. |
| Demo fails on a specific step | Identify which step failed, show the error, fix that step only, re-run. |
| User changes mind mid-flow | Any AskUserQuestion has implicit "Other" option. Respect direction changes. Go back to the relevant phase. |
| User wants to cancel | End gracefully. Do NOT create a schedule. Say "No automation created. Come back anytime with /create-automation." |
| `orion cron create` fails | Show error. Common cause: schedule config invalid JSON. Fix and retry once. |
| User wants to edit after creation | Use the editing flow at the end of this skill (## Editing Existing Automations). |

---

## Cost Estimation Guide

| Mode | Per-Run Cost | Monthly (daily) | Monthly (hourly, 8h/day) |
|------|-------------|-----------------|--------------------------|
| Agent (simple, 2-3 turns) | ~$0.05 | ~$1.50 | ~$8.00 |
| Agent (complex, 5-10 turns) | ~$0.10-0.20 | ~$3.00-6.00 | ~$16.00-32.00 |

Always quote the monthly cost, not just per-run. Users underestimate frequency × cost.

---

## Complete Example: End-to-End Flow

**User**: "I want to get a daily summary of my important emails"

**Phase 1**: Goal = email triage + summary. Services = Gmail. Frequency = daily morning.

**Phase 2**: Check connections → Gmail connected ✓. Search tools → found GMAIL_FETCH_EMAILS,
GMAIL_GET_MESSAGE. Needs AI reasoning to judge "importance" → agent mode.

**Phase 3**: Build workflow:
```
Step 1: Fetch recent emails using GMAIL_FETCH_EMAILS (last 24 hours)
Step 2: For each email, analyze sender, subject, preview for importance (AI reasoning)
Step 3: Categorize into Urgent / Important / FYI / Skip
Step 4: Write summary to ~/Orion/Resources/daily-email-summary.md
```

**Phase 4**: Execute workflow live → 12 emails processed, 2 urgent, 4 important. User confirms.

**Phase 5**: Schedule → Weekdays at 7:30am ET. Create with `orion cron create`.

**Result**: Reliable automation that runs the SAME workflow every morning.

---

## Editing Existing Automations

When the user wants to **edit** an automation (arrives from "Edit in Chat" button or says "edit/update/modify automation"):

### Edit Phase 1: Parse Current Config
The incoming message contains JSON config. Parse and present in plain English:
- Name, status, schedule (translated from cron), mode, last/next run
- If workflow exists, show numbered steps
- Never show raw JSON to users

### Edit Phase 2: Identify the Change
Classify: schedule change, content change, workflow step edit, toggle, tool change, or legacy upgrade.

### Edit Phase 3: Guided Modification
- **Simple changes** (schedule, toggle): Apply directly
- **Content changes**: Show steps, let user edit individual ones
- **Tool changes**: Check available MCP service tools
- **Legacy upgrade**: Convert message-only to structured workflow

### Edit Phase 4: Preview & Confirm
Show before/after diff in plain English. Always wait for explicit confirmation.
Offer test run for workflow/content changes.

### Edit Phase 5: Update
Update the automation via CLI: `orion cron create` with the modified fields (or use `orion cron list` to find the job, then edit).

### Edit Anti-Patterns
- Never show raw JSON — always translate
- Never make changes without before/after preview
- Never re-create when update suffices
- Never dump full config after a simple change
