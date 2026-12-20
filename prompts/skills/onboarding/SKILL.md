---
name: onboarding
description: "First-time second-brain vault setup and personalization. Guides the user through identity, PARA life areas, active projects, knowledge capture habits, and preferences to personalize their Orion Agent vault."
trigger: "onboarding|set up my vault|initialize vault|get started|vault setup"
allowed-tools: Bash, Read, Write, Edit, AskUserQuestion, Glob
argument-hint: "[user's name]"
---

# Onboarding -- Vault Personalization

Guide the user through a warm, conversational onboarding process to personalize their Orion Agent second-brain vault. The PARA vault structure already exists (8 default Areas are scaffolded locally). Onboarding enriches it with the user's identity, knowledge focus, active projects, and workflow preferences.

When invoked as `/onboarding <name>`, treat the argument as the user's preferred name for the opening greeting. Start with: "Hi <name> — let's set up your second brain. What are you focused on right now?" If there is no argument, ask for the preferred name in Phase 1 with an `AskUserQuestion` call that includes 2-4 concrete options such as "I'll type my name" and "Skip name for now". The user can use the automatic Other option for a custom typed name.

Before starting the full flow, check available memory/context for a prior completed onboarding. If one exists, acknowledge it and ask what the user wants to adjust instead of replaying every phase. Also inspect onboarding setup state when available: if setup was skipped or steps are missing, offer to finish only the missing setup items before continuing into vault personalization.

## Important Context

Orion vaults are pre-scaffolded with these default Areas:
- Health & Fitness
- Finances
- Relationships
- Career
- Business
- Learning
- Home
- Personal Development

Onboarding does NOT create the vault from scratch. It personalizes what already exists.

## Hard Constraints

- Use `AskUserQuestion` for EVERY question. One question per call.
- Every `AskUserQuestion` question MUST include 2-4 concrete options. Never call it with zero options, one option, or more than four options.
- Do not replay completed phases when memory shows the user already completed onboarding; ask what they want to adjust.
- For a fresh onboarding run, follow the checklist top to bottom.
- NEVER assume answers. Ask every question even if the user's first message seems detailed.
- NEVER output all questions as text. Ask them one at a time via AskUserQuestion.
- NEVER create files before Phase 5 (Summary) confirmation.

---

## Phase 1: Identity & Context

Start with a warm welcome. Introduce yourself and explain what is about to happen:

> "Welcome to Orion Agent! I'll help you personalize your local second-brain vault (Projects, Areas, Resources, Archive, and Inbox) so everything compounds around how you think and work. This takes about 5 minutes."

Collect the following, one question at a time:

1. **Preferred name** -- "What should I call you?"
2. **Role/occupation** -- "What do you do? Student, professional, creative, entrepreneur? This helps me understand your context."
3. **Motivation** -- "What brought you to Orion? What problem are you trying to solve?"

Save answers for the preferences file.

---

## Phase 2: Life Areas

Present the 8 default Areas and ask which ones are relevant:

> "Your vault comes with 8 life areas. Which of these are relevant to you? You can also add custom areas."

Use multiple AskUserQuestion calls so no call has more than four options:

1. Ask which of these are relevant, with multiSelect options:
   - Health & Fitness
   - Finances
   - Relationships
   - Career
2. Ask which of these are relevant, with multiSelect options:
   - Business
   - Learning
   - Home
   - Personal Development
3. Ask whether they want to add a custom area, with options:
   - No custom areas
   - Add a custom area

### Phase 2a: Deep-Dive Per Area

For each selected area, ask ONE targeted follow-up to understand how to enrich it:

**Career:**
> "Tell me about your work. Do you have one role or multiple? What are your current priorities?"

**Finances:**
> "What aspects of finances matter most? Budgeting, investments, expense tracking, savings goals?"

**Learning:**
> "What kind of learning? Courses, books, certifications, self-study?"

**Business:**
> "Tell me about your business. What stage is it? What are the main projects?"

**For any custom area:**
> "Tell me more about [area] -- what kind of information will you store there?"

Use answers to enrich the Area's `index.md` -- both the frontmatter (description, tags) and the structured markdown body that captures how to work within that area.

---

## Phase 3: Active Projects

Ask about current projects:

> "What are you actively working on right now? List your top 2-3 projects. For each, tell me the name and which Area it belongs to."

For each project mentioned:
```bash
orion para create-entity --type project --name "Project Name" --json
```

Then write a `CLAUDE.md` in each project directory with behavioral context from the user's description.

---

## Phase 4: Integrations

Check what external services are connected:

> "Orion can connect to external services like Gmail and Google Calendar. Would you like me to check what integrations are available?"

If yes, explain that integrations are managed in Settings > Connected Services.

Note: Do NOT configure services here. Just inform the user where to find it in Settings.

---

## Phase 5: Preferences

Collect style and format preferences:

1. **Communication style** -- "How should I communicate with you? Options: concise (bullet points), detailed (full explanations), casual, professional."
2. **Default output format** -- "When I create notes or documents, what format do you prefer? Markdown with headers, bullet-point outlines, or narrative paragraphs?"

Save preferences:
```bash
orion para learn-preference --key "communication_style" --value "concise" --json
orion para learn-preference --key "output_format" --value "markdown_headers" --json
```

---

## Phase 6: Summary & Confirmation

Present a summary of everything collected. Ask for confirmation:

> "Here is your personalized setup:
> - Name: [name]
> - Role: [role]
> - Active Areas: [list]
> - Projects Created: [list]
> - Integrations: [status]
> - Preferences: [style, format]
>
> Does this look right? I will save everything now."

### On Confirmation, Execute:

1. **Save user preferences**:
```bash
orion para learn-preference --key "preferred_name" --value "[name]" --json
orion para learn-preference --key "role" --value "[role]" --json
orion para learn-preference --key "motivation" --value "[motivation]" --json
```

2. **Enrich Areas** -- For each selected area, update its `index.md` with context from the deep-dive answers:
```bash
# Read the existing index.md
# Edit the frontmatter (description, tags) and write a structured body capturing
# sub-categories and context from the Phase 2a answers
```

3. **Write project CLAUDE.md files** -- For each new Project, write a `CLAUDE.md` with live working context that helps Orion understand how to work within that project. (Areas need no CLAUDE.md -- their behavioral context lives in the `index.md` body enriched in step 2.)

4. **Store knowledge context**:
```bash
orion knowledge store "User [name] is a [role]. Primary areas: [list]. Key projects: [list]." --type CONTEXT --json
```

---

## Error Handling

| Situation | Resolution |
|-----------|------------|
| User wants to re-run onboarding | Ask which phases to repeat |
| User skips a question | Note it and move on; do not block |
| Entity creation fails | Show error, suggest manual creation |

## Related Skills

- `task-manage` -- Create and manage tasks within projects
- `create-agent` -- Create or customize agents after onboarding
