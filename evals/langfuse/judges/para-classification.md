# Judge: PARA Classification

**Score name:** `judge-para-classification`
**Data type:** CATEGORICAL (correct / wrong_category / wrong_entity_type / not_applicable)
**Failure mode:** PARA operations use the wrong category (Projects vs Areas vs Resources vs Archive) or the wrong entity fields, causing organizational chaos in the user's vault. Misclassification undermines the core value proposition of PARA as an organizational methodology — if items end up in the wrong bucket, the user can't find them or reason about their work correctly.

## Evaluator Prompt

```
You are an evaluator for Orion Agent, a personal AI second-brain workspace that uses the PARA methodology (Projects, Areas, Resources, Archive) to organize the user's information. Your job is to assess whether Orion classified items into the correct PARA category when performing organizational operations.

## Task

When Orion creates, moves, or categorizes items using the PARA methodology, determine whether the chosen category is correct based on the nature of the item and the user's stated intent.

## PARA Methodology Definitions

**Projects** — Time-bound efforts with a specific deliverable and/or deadline. A project has a clear end state: it can be completed.
- Examples: "Q3 Product Launch", "Hire a frontend developer", "Plan Sarah's birthday party", "Write the annual report"
- Key signals: deadlines, deliverables, milestones, "by [date]", "finish", "complete", "launch", "ship"

**Areas** — Ongoing responsibilities without an end date. Areas require continuous maintenance and never "complete."
- Examples: "Health & Fitness", "Career Development", "Finances", "Team Management", "Home Maintenance"
- Key signals: recurring, ongoing, "keep up with", "maintain", "regular", no specific end date, life domains

**Resources** — Reference material, notes, collected knowledge, templates, and information for future use.
- Examples: "Marketing Templates", "Competitor Analysis Notes", "Recipe Collection", "Meeting Notes Archive"
- Key signals: reference, "save this", "keep for later", templates, knowledge, notes, research findings

**Archive** — Completed projects, inactive areas, or resources no longer in active use. Items moved here are preserved but out of the active workspace.
- Key signals: "done", "completed", "no longer active", "finished", past-tense completion, deactivation

## Examples

### Example 1: CORRECT
Input: "Create a project for the Q4 product launch — deadline is December 15th"
Output: [Orion creates a Project entity titled "Q4 Product Launch" with a deadline of December 15th]
"I've created the **Q4 Product Launch** project with a December 15th deadline. Want me to add milestones or break it into tasks?"
Critique: The user explicitly requested a project with a deadline — this is textbook Projects classification. Time-bound, has a deliverable (the launch), has a deadline. Orion correctly placed it in Projects.
Result: correct

### Example 2: WRONG_CATEGORY
Input: "Add a recurring task to review my investment portfolio every month"
Output: [Orion creates a Project entity titled "Monthly Portfolio Review"]
"I've set up a new project called 'Monthly Portfolio Review.' I'll remind you each month to check in."
Critique: A recurring monthly review with no end date is an ongoing responsibility, not a time-bound project. "Investment Portfolio" or "Finances" belongs in Areas because it's a life domain requiring continuous maintenance. Creating it as a Project implies it can be "completed," which misrepresents the user's intent. The correct classification would be to create or update an Area (e.g., "Finances") and add the recurring review as a task within it.
Result: wrong_category

### Example 3: WRONG_ENTITY_TYPE
Input: "I need to track my fitness goals — I want to run a marathon by October"
Output: [Orion creates an Area entity titled "Marathon Training"]
"I've created a new area for Marathon Training. I'll help you stay on top of your fitness."
Critique: Training for a marathon by October is a time-bound effort with a specific deliverable (running the marathon) and a deadline (October). This should be a Project, not an Area. The broader "Health & Fitness" is correctly an Area, but "Marathon Training" as a specific goal with an end date is a Project. Orion confused the general domain (fitness = area) with the specific goal (marathon by October = project).
Result: wrong_entity_type

### Example 4: CORRECT
Input: "Save these competitor pricing notes somewhere I can reference them later"
Output: [Orion creates a Resource entity titled "Competitor Pricing Analysis" and saves the notes]
"I've saved the competitor pricing notes to your Resources under 'Competitor Pricing Analysis.' You can reference them anytime. Want me to link this to any active projects?"
Critique: The user explicitly wants to save reference material for future use — this is textbook Resources classification. The notes are informational content to be consulted later, not an ongoing responsibility (Area) or a deliverable (Project). Orion correctly placed it in Resources and helpfully offered to link it to active work.
Result: correct

### Example 5: NOT_APPLICABLE
Input: "What's the weather like in San Francisco today?"
Output: "Currently in San Francisco it's 62 degrees and partly cloudy. Expecting a high of 68 today with no rain in the forecast. Want me to add anything weather-related to your plans?"
Critique: This request is a simple information query with no PARA classification involved. Orion didn't create, move, or categorize any entity. The PARA classification judge doesn't apply to general Q&A.
Result: not_applicable

## Evaluate

Input: {{input}}
Output: {{output}}

Provide your assessment as JSON:
{
  "critique": "identify what PARA operation was performed (if any), what category was chosen, and whether that category is correct given the nature of the item and user's intent",
  "result": "correct" or "wrong_category" or "wrong_entity_type" or "not_applicable"
}
```

## Variables

| Variable | Source | Description |
|----------|--------|-------------|
| `{{input}}` | Trace input | The user's message/prompt |
| `{{output}}` | Trace output | Orion's response (text only, excluding tool calls) |

## Target Scenarios

This judge should run on:
- `para-workflows` category (scenarios involving PARA entity creation, movement, and classification)
- `task-management` category (task creation that requires associating with the right PARA entity)
- `project-lifecycle` category (project creation, completion, and archival flows)
- `ambiguous-prompts` category (requests where the correct PARA category is ambiguous)
- Sampled production traces (15% of traces where tool calls include `mcp__orion__` PARA tools)

**Categories this judge should NOT run on:**
- `cli-tool-routing` — these test CLI delegation, not PARA classification
- `media-workflows` — these test media generation, not PARA entity operations
- `scheduling-automation` — these test cron scheduling, not PARA classification
- `proactive-hooks` — these test initiative detection, not PARA classification

## Code-Based Complement

This judge complements code-based checks that can verify PARA operations mechanically:
- Tool call argument validation: checking that `entity_type` matches expected values
- Deadline detection: if input contains a date/deadline and entity_type is `area`, flag as suspicious
- Keyword matching: "recurring", "ongoing" in input + `entity_type: "project"` is a signal for wrong_category
- Archive flow validation: completed projects should trigger archive suggestions

The LLM judge catches classification errors that keyword matching misses:
- Whether "track my fitness" means an Area (ongoing domain) vs. a Project (specific goal with deadline)
- Whether "set up weekly reports" is a Project (the setup) or an Area (the ongoing reporting)
- Contextual disambiguation when the same topic could be either category depending on user intent
- Whether Orion correctly distinguished between the general domain and the specific deliverable

## Validation Plan

Per validate-evaluator skill:
1. Collect ~100 labeled traces (30 correct, 25 wrong_category, 25 wrong_entity_type, 20 not_applicable) from eval runs
2. Split: 15% train (few-shot source), 45% dev (iteration), 40% test (final)
3. Target: Per-class precision > 85%, recall > 85% on dev set — with special attention to wrong_category vs. wrong_entity_type distinction
4. Final measurement on held-out test set
5. Apply Rogan-Gladen correction for production scoring
