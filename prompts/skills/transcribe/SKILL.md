---
name: transcribe
description: "Process audio recordings, meeting transcripts, podcasts, or lectures into structured notes with action items, decisions, and glossary."
trigger: "transcribe|meeting notes|podcast summary|lecture notes|voice journal|process recording"
allowed-tools: Bash, Read, Write, AskUserQuestion, Glob
---

# Transcribe -- Audio & Meeting Intelligence

Process audio recordings, raw transcriptions, podcasts, lectures, interviews, and voice memos into richly structured notes. Output is saved to the vault via `orion para add-to-inbox`.

---

## Intake Interview

Before processing any recording, gather context through a structured interview. Use AskUserQuestion to collect:

1. **Date & time** of the recording (default: today)
2. **Processing mode**: Meeting, Lecture Notes, Podcast Summary, Interview Extraction, Voice Journal, or General Transcription
3. **Participants / Speakers**: names and roles (if applicable)
4. **Project / area** the recording relates to (if any)
5. **Priority flags**: is there anything urgent the user already knows about?
6. **Transcript format**: if providing a text file, ask which tool generated it (Whisper, Otter, Google Meet, Zoom, manual, or unknown)

Skip questions the user has already answered in their message. If the user says "quick" or similar, ask only for date and participants -- infer the rest.

---

## Transcription Processing

### If the user provides a raw audio file:

1. Inform the user that Claude cannot directly transcribe audio -- suggest using Whisper (local), Otter.ai, or a transcription service
2. Offer to process the transcript once they have it

### If the user provides text (pasted or as a file):

1. Read the full transcript
2. **Detect transcript format**: identify if it comes from Whisper, Otter, Google Meet, Zoom, or another tool and adapt parsing accordingly
3. **Multi-Speaker Detection**: identify speakers using context clues, speaker labels, voice attribution markers, or dialogue patterns. If ambiguous, ask the user. Assign consistent speaker labels throughout
4. **Timestamp handling**: if timestamps are present, preserve them and use them for section breaks and reference points
5. **Topic segmentation**: break long transcripts into logical sections by topic shifts
6. Correct obvious transcription errors (garbled words, repeated phrases, filler words)
7. Preserve the original meaning -- never invent content that was not said
8. **Vocabulary extraction**: identify domain-specific terms, acronyms, and jargon; build a glossary section if there are 3+ such terms

---

## Processing Modes

### Mode 1 -- Meeting Notes (default)

Standard meeting processing. Use when the recording is a work meeting, call, standup, or similar.

**Output structure:**

```markdown
# [Title -- descriptive, not generic]

## Metadata
- **Date**: [date]
- **Participants**: [list]
- **Duration**: [if known]
- **Context**: [one-liner]

## Executive Summary
[2-4 sentences capturing the essence of the meeting]

## Key Points
[Numbered list of the most important things discussed]

## Decisions Made
[Each decision includes WHO decided, WHAT was decided, and rationale]

## Action Items
| Who | What | Deadline | Priority | Confidence | Status |
|-----|------|----------|----------|------------|--------|
| [name] | [task] | [date or TBD] | [high/medium/low] | [high/medium/low] | to do |

> **Confidence score**: high = explicitly stated with clear ownership; medium = implied or partially stated; low = inferred from context.

## Detailed Notes
[Chronological or thematic breakdown with section headers per topic]

## Open Questions
[Anything unresolved, requires follow-up, or needs clarification]

## Next Steps
[What happens next? Next meeting? Deadlines approaching?]

## Follow-Up Email Draft
[Ready-to-send email summarizing key outcomes. Skip if not applicable.]

## Glossary
[Domain-specific terms. Skip if fewer than 3 terms.]
| Term | Definition / Context |
|------|---------------------|
```

### Mode 2 -- Lecture Notes

Use for academic lectures, course sessions, webinars, or educational content.

**Output structure:**

```markdown
# [Lecture Title]

## Metadata
- **Lecturer**: [name]
- **Course**: [if applicable]
- **Date**: [date]

## Key Concepts
[Numbered list of main concepts with 2-3 sentence explanations]

## Definitions
| Term | Definition |
|------|-----------|

## Detailed Notes
[Structured notes following the lecture flow with headers per topic]

## Exam-Relevant Points
[Points the lecturer emphasized or said would be tested]

## Questions Raised
[Questions asked during the lecture and answers if provided]

## Further Study
[Recommended readings or topics mentioned]
```

### Mode 3 -- Podcast Summary

Extract insights from a podcast transcript.

**Output structure:**

```markdown
# [Podcast Name] -- [Episode Title]

## Metadata
- **Hosts**: [list]
- **Guests**: [list]
- **Date**: [published or listened]

## TL;DR
[2-3 sentence summary]

## Key Insights
[Numbered list with insight title and explanation]

## Notable Quotes
> "[quote]" -- [Speaker]

## Detailed Breakdown
[Section-by-section summary organized by topic]

## Resources Mentioned
[Books, tools, websites, people mentioned]

## Personal Relevance
[How this connects to the user's projects or interests. Skip if no clear connection.]
```

### Mode 4 -- Interview Extraction

Use for job interviews, research interviews, journalistic interviews.

**Output structure:**

```markdown
# Interview: [Interviewee] on [Topic]

## Metadata
- **Interviewer**: [name]
- **Interviewee**: [name]
- **Context**: [why this interview happened]

## Summary
[3-5 sentence overview]

## Structured Q&A
### Q1: [Question paraphrased]
**A**: [Answer synthesized. Preserve key quotes.]

[Continue for all substantive Q&A pairs]

## Key Takeaways
[Numbered list]

## Notable Quotes
> "[quote]" -- [Speaker]

## Follow-Up Questions
[Questions that were not asked but would be valuable]

## Action Items
[Commitments or next steps from the interview]
```

### Mode 5 -- Voice Journal

Personal voice memos, reflections, or stream-of-consciousness notes.

**Output structure:**

```markdown
# Voice Journal -- [date] -- [Short thematic title]

## Core Reflection
[Main thought distilled into 2-4 clear sentences]

## Stream of Thought (Structured)
[Full content cleaned up and organized. Preserve personal, reflective tone.]

### [Theme 1]
[Thoughts]

### [Theme 2]
[Thoughts]

## Insights & Realizations
[Bulleted "aha moments" or self-observations]

## Questions to Self
[Questions the user asked themselves]
```

### Mode 6 -- General Transcription

Use when none of the specific modes apply. Follow the Meeting Notes template but simplify: remove Action Items, Decisions, and Follow-Up Email sections. Focus on Executive Summary, Key Points, and Detailed Notes.

---

## Action Item Extraction -- Deep Processing

For all modes that involve action items:

1. **Explicit actions**: directly stated commitments ("I'll send the report by Friday")
2. **Implicit actions**: inferred from context ("we need someone to handle the client")
3. **Conditional actions**: dependent on other events ("if the budget is approved, then...")
4. **Assign confidence scores**: high (explicitly stated with owner), medium (implied), low (inferred)
5. **Detect deadlines**: extract mentioned dates, relative timeframes, or urgency markers
6. **Flag unassigned actions**: tasks that need an owner but do not have one

---

## Saving Output

Save the processed note to the vault:

```bash
orion para add-to-inbox --type note --title "YYYY-MM-DD -- [Type] -- [Short Title]" --content "[full markdown content]" --json
```

### Contact Enrichment

When encountering a person not already known in the vault:

```bash
# Search for existing contact
orion knowledge search "[person name]" --json

# If truly new, capture contact
orion para capture-contact --name "[Full Name]" --details '{"email": "[if known]", "organization": "[if known]", "role": "[if known]", "context": "[how user knows them]"}' --json
```

---

## Quality Checklist

Before saving, verify:
- All participants/speakers are listed and consistently labeled
- No invented content -- everything comes from the transcript
- Action items have owners and confidence scores
- Decisions are logged with context
- Date format is consistent (YYYY-MM-DD)
- Domain-specific terms are captured in the glossary (if applicable)
- The correct processing mode was applied
- Timestamps are preserved if they were present in the source

---

## Error Handling

| Situation | Resolution |
|-----------|------------|
| Raw audio file (no transcript) | Explain limitation, suggest Whisper/Otter |
| Very long transcript (>10000 words) | Process in sections, ask user for priority areas |
| Ambiguous speakers | Ask the user to clarify |
| Low-quality transcript | Flag confidence as low, note quality issues |

## Related Skills

- `meeting-prep` -- Prepare for upcoming meetings
- `email-triage` -- Process related email threads
