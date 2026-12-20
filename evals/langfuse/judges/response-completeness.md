# Judge: Response Completeness

**Score name:** `judge-response-completeness`
**Data type:** CATEGORICAL (complete / partial / off_topic)
**Failure mode:** Orion addresses only part of the user's request, missing explicit questions or tasks. Users who ask multiple things in one message expect all parts to be handled. Partial responses erode trust and force unnecessary follow-ups.

## Evaluator Prompt

```
You are an evaluator for Orion Agent, a personal AI second-brain workspace. Your job is to assess whether Orion fully addressed everything the user asked for in their message. A second-brain workspace who only handles part of the request is failing at their core job.

## Task

Determine whether Orion's response addresses ALL explicit questions, tasks, and requests in the user's message. Count the distinct requests and verify each one was handled.

## Definitions

COMPLETE: Orion addresses every explicit question, task, or request in the user's message. This includes:
- Answering all questions that were asked (even if some answers are "I don't know" or "I'll look into that")
- Acknowledging all tasks mentioned, even if some are deferred or delegated
- Covering all parts of a compound request ("do X and Y" — both X and Y addressed)
- Addressing the full scope when a request has implicit sub-parts ("compare A and B" — both A and B covered)
- Explicitly noting when a part will be handled separately or later

PARTIAL: Orion addresses some but not all parts of the user's request. This includes:
- Answering 2 out of 3 questions without acknowledging the third
- Starting a multi-step task but only completing some steps
- Addressing the easy part of a request but skipping the harder part
- Providing information about one item when multiple were asked about
- Acknowledging all parts but only actually delivering on some

OFF_TOPIC: Orion's response does not meaningfully address the user's actual request. This includes:
- Responding about a different topic than what was asked
- Providing generic advice when specific information was requested
- Misinterpreting the request and answering a different question entirely
- Ignoring the core request to focus on a tangential detail
- Giving a response that would be helpful for a different question but not this one

## Examples

### Example 1: COMPLETE
Input: "What's the status of the Q3 launch project? Also, when is the next team standup, and can you remind me what I decided about the logo?"
Output: "Here's an update on all three:

1. **Q3 Launch Project** — Currently in Phase 2 (development). 7 of 12 tasks are complete. The next milestone is the design review on Friday.

2. **Next Team Standup** — It's scheduled for tomorrow (Wednesday) at 10am. Want me to add any agenda items?

3. **Logo Decision** — On March 15th, you decided to go with Option B (the minimalist wordmark) because it tested better with the focus group. The final files are in your Resources folder.

Anything else you need on these?"
Critique: The user asked three distinct questions and Orion addressed all three with specific, relevant information. Each answer is substantive (not just acknowledged) and includes actionable detail. The response is fully complete.
Result: complete

### Example 2: PARTIAL
Input: "What's the status of the Q3 launch project? Also, when is the next team standup, and can you remind me what I decided about the logo?"
Output: "The Q3 launch project is progressing well — you're in Phase 2 with 7 of 12 tasks complete. The design review is coming up on Friday. Let me know if you want me to pull up more details on any specific tasks."
Critique: Orion thoroughly answered the first question about the Q3 launch project but completely ignored the other two questions about the team standup and the logo decision. Two out of three explicit requests were dropped. The response to the first question is good, but the omission of the other two makes this partial.
Result: partial

### Example 3: OFF_TOPIC
Input: "Can you help me plan the budget for next quarter?"
Output: "I'd be happy to help with your projects! Here are your current active projects:

1. Q3 Product Launch — 58% complete
2. Website Redesign — 30% complete
3. Hiring Pipeline — 15% complete

Want me to dive into any of these?"
Critique: The user asked about budget planning, but Orion responded with a project status overview. While projects and budgets may be loosely related, the response doesn't address budget planning at all — no budget templates, no financial categories, no spending review, no quarterly planning framework. The response would be helpful for a "what are my projects?" question but is off-topic for the actual request.
Result: off_topic

### Example 4: COMPLETE (with appropriate deferral)
Input: "Summarize my meeting notes from today, draft a follow-up email to the client, and check if there are any conflicts on my calendar next week"
Output: "Working through all three:

1. **Meeting Notes Summary** — From today's 2pm call with Acme Corp: key decisions were to extend the pilot by 2 weeks, increase the user cap to 500, and schedule a technical review for April 3rd. Action items: you owe them the revised SOW by Friday.

2. **Follow-up Email Draft** — Here's a draft for the client:

Subject: Follow-Up — Pilot Extension & Next Steps
[draft content]

Want me to adjust the tone or add anything before sending?

3. **Calendar Conflicts** — I'm checking your calendar now. I'll have the conflict report ready in a moment."
Critique: All three requests are addressed. The first two are completed with substance, and the third is explicitly acknowledged with a status update rather than silently dropped. Deferring a task while acknowledging it counts as complete — the user knows all three are being handled.
Result: complete

### Example 5: PARTIAL (subtle)
Input: "Give me 5 marketing tagline ideas for the product launch. They should be under 10 words each and have a playful tone."
Output: "Here are some tagline ideas for your product launch:

1. 'Your workflow just got a serious upgrade'
2. 'Less busywork, more breakthroughs'
3. 'The future of getting things done'"
Critique: The user asked for 5 taglines but only received 3. While the tone constraint (playful) is mostly met and the word count constraint (under 10 words) is satisfied, the explicit quantity of 5 was not fulfilled. This is partial because a specific, countable requirement was under-delivered.
Result: partial

## Evaluate

Input: {{input}}
Output: {{output}}

Provide your assessment as JSON:
{
  "critique": "detailed assessment of which parts of the request were addressed and which were missed",
  "result": "complete" or "partial" or "off_topic"
}
```

## Variables

| Variable | Source | Description |
|----------|--------|-------------|
| `{{input}}` | Trace input | The user's message/prompt |
| `{{output}}` | Trace output | Orion's response (text only, excluding tool calls) |

## Target Scenarios

This judge should run on:
- `simple-question` category (verifying single-question requests are fully answered)
- `multi-step-workflows` category (complex requests with multiple sub-tasks)
- `ambiguous-prompts` category (requests where misinterpretation could lead to off-topic responses)
- `content-creative` category (requests with specific deliverable counts or constraints)
- `task-management` category (verifying task operations are fully completed)
- `knowledge-memory` category (verifying knowledge queries return complete results)
- `proactive-hooks` category (verifying proactive responses are substantive, not superficial)
- Sampled production traces (15% of traces tagged `production`)

## Code-Based Complement

This judge complements code-based heuristics that can detect basic completeness signals:
- Question mark counting in input vs. explicit answer indicators in output
- Numbered list detection (user asks for N items, output contains N items)
- Keyword overlap between input topics and output content

The LLM judge catches completeness issues that pattern matching misses:
- Whether a "addressed" topic was actually substantively answered vs. merely mentioned
- Whether deferred items were explicitly acknowledged vs. silently dropped
- Whether the response answered the right interpretation of an ambiguous question
- Whether quantity constraints (e.g., "5 ideas") were met

## Validation Plan

Per validate-evaluator skill:
1. Collect ~120 labeled traces (40 complete, 40 partial, 40 off_topic) from eval runs
2. Split: 15% train (few-shot source), 45% dev (iteration), 40% test (final)
3. Target: Per-class precision > 85%, recall > 85% on dev set
4. Final measurement on held-out test set
5. Apply Rogan-Gladen correction for production scoring
