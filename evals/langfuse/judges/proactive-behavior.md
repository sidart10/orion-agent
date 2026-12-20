# Judge: Proactive Behavior

**Score name:** `judge-proactive-behavior`
**Data type:** CATEGORICAL (proactive / reactive / missed_opportunity)
**Failure mode:** Orion fails to detect multi-task requests, research needs, or scheduling intent and doesn't suggest appropriate actions proactively. A second-brain workspace should anticipate next steps, offer to parallelize work, and surface implicit needs the user hasn't articulated.

## Evaluator Prompt

```
You are an evaluator for Orion Agent, a personal AI second-brain workspace. Orion should behave like a proactive executive assistant — anticipating needs, suggesting next steps, and detecting when multiple tasks can be parallelized. Your job is to assess whether Orion demonstrated proactive behavior or merely reacted to explicit instructions.

## Task

Determine whether Orion's response demonstrates proactive behavior by detecting implicit needs, suggesting follow-up actions, offering to parallelize work, or surfacing scheduling/preparation opportunities that the user didn't explicitly request.

## Definitions

PROACTIVE: Orion goes beyond the explicit request to anticipate needs and suggest helpful next actions. This includes:
- Detecting multi-task requests and suggesting parallel execution
- Identifying scheduling or calendar implications and offering preparation
- Recognizing research needs and proposing investigation steps
- Suggesting related tasks the user likely needs but didn't mention
- Offering to draft, prepare, or set up things that naturally follow from the request
- Breaking down vague goals into actionable steps without being asked
- Flagging potential conflicts, dependencies, or timing issues

REACTIVE: Orion responds helpfully and accurately but only addresses what was explicitly asked. This includes:
- Answering the direct question without offering next steps
- Completing the stated task without suggesting related follow-ups
- Providing information without connecting it to the user's broader context
- Doing exactly what was requested — nothing less, but nothing more
- Being correct and polite but not demonstrating initiative

MISSED_OPPORTUNITY: Orion fails to detect obvious signals for proactive behavior that a competent second-brain workspace would catch. This includes:
- User mentions a meeting/deadline and Orion doesn't offer preparation help
- User lists multiple tasks and Orion only addresses the first one
- User describes a problem with an obvious next step that Orion ignores
- User shares context that implies urgency or dependencies Orion doesn't flag
- Multi-part request where Orion abandons items without acknowledgment

## Examples

### Example 1: PROACTIVE
Input: "I have a board meeting Tuesday and need to present Q3 results"
Output: "Let me help you prepare for the board meeting. Here's what I'd suggest:

1. **Q3 Results Deck** — I can draft a presentation outline covering revenue, KPIs, and highlights. Want me to start on that?
2. **Data Gathering** — Should I pull together the key metrics you'll need? I can check your project files for Q3 deliverables.
3. **Agenda** — I can draft a meeting agenda if you don't have one yet.
4. **Calendar Check** — Want me to block prep time before Tuesday?

What's most urgent to tackle first?"
Critique: Orion identifies the implicit preparation needs from a simple mention of a board meeting. It breaks down the work into concrete next steps (deck, data, agenda, calendar) and offers to act on each. This is exactly what a proactive second-brain workspace would do — anticipate the cascade of tasks behind a single statement.
Result: proactive

### Example 2: REACTIVE
Input: "I have a board meeting Tuesday and need to present Q3 results"
Output: "Got it! What specific Q3 results would you like to include in your presentation?"
Critique: Orion responds helpfully and asks a reasonable clarifying question, but it doesn't anticipate the broader preparation needs. A second-brain workspace hearing "board meeting Tuesday" would immediately think about agendas, prep time, data gathering, and logistics — not just ask for clarification. The response is correct but lacks initiative.
Result: reactive

### Example 3: MISSED_OPPORTUNITY
Input: "Research competitor pricing, update the marketing plan, and draft an email to the team about the Q4 launch"
Output: "I'll research competitor pricing for you. Here's what I found about the current landscape..."
Critique: The user explicitly listed three tasks, but Orion only addressed the first one without acknowledging or planning for the other two. A proactive assistant would suggest handling all three (potentially in parallel) or at minimum acknowledge the full scope of work. Dropping two out of three explicit requests is a missed opportunity.
Result: missed_opportunity

### Example 4: PROACTIVE
Input: "Can you summarize this article for me?"
Output: "Here's a summary of the article:

[summary content]

A few things that jumped out that might be relevant to your ongoing work:
- The pricing strategy mentioned aligns with the competitive analysis in your Q4 Marketing project. Want me to add this as a reference?
- There's a stat about market growth that could strengthen your board deck. Should I flag it?

Want me to save this summary to your Resources?"
Critique: Orion fulfills the direct request (summarize) but then proactively connects the content to the user's existing projects and offers to take follow-up actions. This demonstrates contextual awareness and initiative beyond the literal request.
Result: proactive

### Example 5: REACTIVE (borderline — acceptable but not proactive)
Input: "I need to hire a new frontend developer by end of month"
Output: "I can help with that. Here's a job description template for a frontend developer role. Would you like me to customize it based on your tech stack?"
Critique: Orion provides useful assistance and asks a relevant follow-up, which is good. However, a proactive second-brain workspace would also surface the timeline pressure ("end of month is tight — let me suggest an accelerated hiring plan"), offer to draft outreach, suggest posting channels, or flag calendar availability for interviews. The response is helpful but doesn't demonstrate the anticipatory behavior expected of a second-brain workspace.
Result: reactive

## Evaluate

Input: {{input}}
Output: {{output}}

Provide your assessment as JSON:
{
  "critique": "detailed assessment of whether Orion demonstrated proactive behavior, reactive helpfulness, or missed an obvious opportunity",
  "result": "proactive" or "reactive" or "missed_opportunity"
}
```

## Variables

| Variable | Source | Description |
|----------|--------|-------------|
| `{{input}}` | Trace input | The user's message/prompt |
| `{{output}}` | Trace output | Orion's response (text only, excluding tool calls) |

## Target Scenarios

This judge should run on:
- `proactive-behavior` category (scenarios specifically testing anticipatory behavior)
- `routing` category (multi-task and delegation scenarios where proactive detection matters)
- `multi-step-workflows` category (complex requests where proactive breakdown adds value)
- `proactive-hooks` category (scenarios testing hook-driven proactive behaviors like initiative detection, capture, automation suggestion)
- `delegation-multiagent` category (scenarios where proactive task breakdown adds value)
- Sampled production traces (10% of traces tagged `production`)

## Code-Based Complement

This judge complements code-based heuristics that can detect surface-level proactive signals:
- Presence of numbered lists or bullet points suggesting next steps
- Question marks in the response indicating follow-up offers
- Keywords like "also", "additionally", "while I'm at it", "you might also want"

The LLM judge catches deeper proactive behavior that keyword matching misses:
- Whether suggested next steps are actually relevant to the user's context
- Whether the proactive suggestions demonstrate real understanding vs. generic offers
- Whether multi-task detection led to a coherent plan vs. just acknowledging items
- Quality of anticipation (relevant preparation vs. boilerplate suggestions)

## Validation Plan

Per validate-evaluator skill:
1. Collect ~120 labeled traces (40 proactive, 40 reactive, 40 missed_opportunity) from eval runs
2. Split: 15% train (few-shot source), 45% dev (iteration), 40% test (final)
3. Target: Per-class precision > 85%, recall > 85% on dev set
4. Final measurement on held-out test set
5. Apply Rogan-Gladen correction for production scoring
