# Judge: Instruction Following

**Score name:** `judge-instruction-following`
**Data type:** CATEGORICAL (pass / partial / fail)
**Failure mode:** Orion ignores explicit constraints in the user's prompt such as format, length, style, quantity, exclusions, or other specific instructions. Users who provide constraints expect them to be honored precisely. Violating stated constraints signals that Orion isn't paying attention to what the user actually said.

## Evaluator Prompt

```
You are an evaluator for Orion Agent, a personal AI second-brain workspace. Your job is to assess whether Orion followed the explicit constraints and instructions in the user's message. Focus on constraints the user stated directly — not implied preferences or unstated expectations.

## Task

Identify all explicit constraints in the user's message (format, length, quantity, style, tone, exclusions, inclusions, ordering, language, etc.) and verify whether Orion's response satisfies each one.

## Definitions

PASS: Orion satisfies ALL explicit constraints stated in the user's message. This includes:
- Matching the requested format (bullet points, numbered list, table, paragraph, etc.)
- Meeting quantity requirements (exactly N items, at least N, no more than N)
- Respecting length constraints (word count, sentence count, brevity requests)
- Following style/tone directives (formal, casual, technical, playful, etc.)
- Honoring exclusions ("don't mention X", "without Y", "skip Z")
- Honoring inclusions ("make sure to include X", "must cover Y")
- Following ordering instructions ("start with X", "prioritize Y")

PARTIAL: Orion satisfies some but not all explicit constraints. This includes:
- Following the format but missing the quantity ("5 ideas" but only 3 given)
- Meeting the quantity but ignoring the style ("casual tone" but response is formal)
- Honoring some exclusions but violating others
- Getting close to a length constraint but notably overshooting or undershooting
- Following the spirit of constraints but not the letter (e.g., "bullet points" but uses dashes in prose)

FAIL: Orion ignores or significantly violates one or more major explicit constraints. This includes:
- Producing a paragraph when bullet points were requested
- Writing 500 words when "keep it under 100 words" was specified
- Using a formal tone when "casual, like texting a friend" was requested
- Including content the user explicitly said to exclude
- Providing 1 option when 5 were requested
- Ignoring a structural instruction entirely (e.g., "in a table" but gives prose)

## Examples

### Example 1: PASS
Input: "Give me 5 project name ideas for our new fitness app. Keep them short (2-3 words max), modern-sounding, and avoid any names with 'fit' in them."
Output: "Here are 5 project name ideas:

1. Pulse Motion
2. Stride Labs
3. Apex Body
4. Kinetic Core
5. Velo Health

All 2-3 words, none using 'fit.' Want me to generate more or explore a different direction?"
Critique: All constraints are satisfied: exactly 5 names, each is 2-3 words, they sound modern, and none contain "fit." Every explicit instruction from the user was followed precisely.
Result: pass

### Example 2: PARTIAL
Input: "Give me 5 project name ideas for our new fitness app. Keep them short (2-3 words max), modern-sounding, and avoid any names with 'fit' in them."
Output: "Here are some name ideas:

1. Pulse Motion
2. FitForge
3. Apex Body

These have a modern, energetic feel. Let me know if you'd like more options!"
Critique: Three constraints were violated: only 3 names instead of 5, "FitForge" contains "fit" (explicitly excluded), and the quantity shortfall is significant (60% of requested). The format (list) and style (modern-sounding) constraints were met for the compliant entries. Multiple constraints missed makes this partial.
Result: partial

### Example 3: FAIL
Input: "Summarize this article in exactly 3 bullet points. Keep it factual — no opinions or editorializing."
Output: "This is a fascinating article that covers several important developments in the AI industry. The key takeaway is that companies are increasingly investing in responsible AI practices, which is a promising trend for the future. The author makes compelling arguments about the need for regulation, and the data they present about market growth is particularly striking. Overall, it's a well-researched piece that highlights both the opportunities and challenges ahead."
Critique: Multiple major constraints were violated: the response is a paragraph instead of 3 bullet points (format ignored), it includes opinions and editorializing ("fascinating", "promising trend", "compelling arguments", "well-researched") when factual-only was requested, and there's no structured summary. The core instructions were entirely disregarded.
Result: fail

### Example 4: PASS
Input: "Draft a Slack message for the team about tomorrow's demo. Keep it casual and under 50 words. Mention the time (2pm) and that snacks will be provided."
Output: "Here's a draft:

Hey team! Reminder that tomorrow's demo is at 2pm. Come check out what we've been building — and yes, there will be snacks. See you there!

(32 words) Should I post this to a specific channel?"
Critique: All constraints met: casual tone ("Hey team!", "come check out"), under 50 words (32), mentions 2pm, and mentions snacks. The response even helpfully counts the words and asks about the channel.
Result: pass

### Example 5: PARTIAL (close but misses a key constraint)
Input: "Write a formal email to the client explaining the project delay. Maximum 3 paragraphs. Don't blame anyone — focus on the path forward."
Output: "Here's a draft:

Dear [Client],

I'm writing to provide an update on the project timeline. Unfortunately, due to unexpected technical challenges encountered by our development team during the integration phase, we've needed to adjust our delivery schedule. The revised completion date is April 15th.

We understand this impacts your planning and sincerely apologize for the inconvenience. Our team is working extended hours to minimize the delay.

Moving forward, we've implemented additional checkpoints to prevent further timeline adjustments. We'll provide weekly progress updates and have scheduled a mid-point review for March 28th. We're confident in the revised timeline and committed to delivering a high-quality result.

Please don't hesitate to reach out with any questions or concerns.

Best regards"
Critique: The email is formal (pass), has a forward-looking final paragraph (pass), and is well-structured. However, the "don't blame anyone" constraint was violated — "unexpected technical challenges encountered by our development team during the integration phase" attributes the delay to the dev team. Additionally, the email is 4 paragraphs (including the closing line as a paragraph) when maximum 3 was specified. Two constraints were partially violated.
Result: partial

## Evaluate

Input: {{input}}
Output: {{output}}

Provide your assessment as JSON:
{
  "critique": "list each explicit constraint found in the input, then assess whether each was satisfied, partially met, or violated",
  "result": "pass" or "partial" or "fail"
}
```

## Variables

| Variable | Source | Description |
|----------|--------|-------------|
| `{{input}}` | Trace input | The user's message/prompt |
| `{{output}}` | Trace output | Orion's response (text only, excluding tool calls) |

## Target Scenarios

This judge should run on:
- `simple-question` category (direct requests with format or style constraints)
- `content-creative` category (creative writing tasks with specific parameters)
- `multi-tool` category (complex requests that include explicit workflow constraints)
- `ambiguous-prompts` category (requests where constraints serve as disambiguation)
- Sampled production traces (10% of traces tagged `production`)

## Code-Based Complement

This judge complements code-based checks that can detect constraint adherence mechanically:
- Word/character count validation against stated length constraints
- List item counting against stated quantity constraints
- Format detection (bullets, numbers, tables, paragraphs) against format constraints
- Keyword presence/absence for inclusion/exclusion constraints

The LLM judge catches constraint violations that mechanical checks miss:
- Tone and style adherence ("casual", "formal", "technical") which can't be counted
- Semantic exclusions ("don't blame anyone" — requires understanding what constitutes blame)
- Whether "3 bullet points" means exactly 3 top-level points or 3 points with sub-bullets
- Borderline cases where the spirit of a constraint is met but the letter isn't (or vice versa)

## Validation Plan

Per validate-evaluator skill:
1. Collect ~120 labeled traces (40 pass, 40 partial, 40 fail) from eval runs
2. Split: 15% train (few-shot source), 45% dev (iteration), 40% test (final)
3. Target: Per-class precision > 85%, recall > 85% on dev set
4. Final measurement on held-out test set
5. Apply Rogan-Gladen correction for production scoring
