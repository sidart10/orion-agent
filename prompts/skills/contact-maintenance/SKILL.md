---
name: contact-maintenance
description: "Keep a person's contact card up to date. Use whenever a conversation surfaces NEW information about someone you already know — a new email/phone/title/company, they changed roles, a relationship detail — and that should be saved to their card. Triggers on 'update X's contact', 'remember that X is now...', 'X's new email is...', 'X moved to...', 'add this to X's card'. Finds the existing card, proposes a merge, and on your OK updates it — never silently rewrites a card."
trigger: "update contact|update X's contact|remember that .* (email|phone|number|title|role|company|works)|new email is|moved to|add this to .* card|enrich contact|merge contact"
allowed-tools: [AskUserQuestion, Bash, Read, Glob, Grep]
version: "1.0.0"
commandName: contact-maintenance
argument-hint: "[person name] [new info]"
user-invocable: true
---

# Contact Maintenance

Contacts get *created* the first time Orion meets a person; this skill is the
**maintain loop** — when you later learn something new about a known person, it
finds their existing card, proposes a **merge**, and on the user's OK updates it.
Two Orion primitives back it:

- `orion para list-contacts --json` — enumerate existing cards (for dedup).
- `orion para capture-contact --name "<name>" --details '{...}'` — upsert: it
  **merges** the given fields into the existing card (keyed by the person's name),
  preserving everything already there.

This is *maintenance*, not capture — never duplicate a person and never overwrite
a card without the user accepting the change (AI-WITH-YOU; editing someone's record
is meaning-changing).

## Execution flow

### Step 1 — Identify the person + the new info

From the conversation, pin down **who** (a name / handle / email) and **what's
new** (the specific field(s): email, phone, title, company, relationship, a note).
If the person is ambiguous, ask (AskUserQuestion).

### Step 2 — Find the existing card (dedup)

List existing contacts and match the person:

```bash
orion para list-contacts --json
```

Match on **name**, then fall back to **email / handle**. Names are fuzzy — "Sarah"
in chat may be the card "Sarah Chen". You MUST resolve to the card's **canonical
name**, because `capture-contact` keys the card by that name; using a different
name would create a *new* card instead of updating the right one.

- **Exactly one match** → that's the card to update; use its canonical name.
- **Multiple plausible matches** → ask the user which person (AskUserQuestion).
- **No match** → this isn't maintenance, it's a new contact. Offer to create one
  (a plain `capture-contact` create) or hand off — don't guess.

### Step 3 — Propose the merge, then update on confirm (AI-WITH-YOU)

Show the user the existing card and exactly **what would change** — the new/updated
fields beside the current values (a diff, not a rewrite). Let them confirm or
adjust. One primary action: **Update**. Never apply the change silently.

### Step 4 — Update via capture-contact (on confirm)

Pass ONLY the new/changed fields — `capture-contact` merges them into the existing
card (it preserves fields you don't mention):

```bash
orion para capture-contact --name "<canonical existing name>" --details '{"email":"<new>","title":"<new>"}' --json
```

The result's `action` will be `updated` (not `created`). If you instead see
`created`, you used the wrong name and made a duplicate — tell the user and fix it.

### Step 5 — Confirm

Report what changed on the card (the merged fields), the card's path, and **where
the new info came from** (provenance — e.g. "from today's conversation"). Don't
claim more than was added.

## Core rules

1. **Dedup before update.** Always `list-contacts` and resolve to the existing
   card's canonical name first — match by name, then email/handle. Never create a
   second card for a person you already have.
2. **Propose, the user accepts (AI-WITH-YOU).** Show the merge as a diff and get an
   explicit OK. Never silently mutate or overwrite a contact card.
3. **Merge, don't replace.** Pass only the new/changed fields; `capture-contact`
   preserves the rest. Confirm `action: updated`.
4. **No match → it's a new contact**, not a silent maintenance write — offer to
   create or hand off.
5. **Provenance.** Say where the new info came from when you report the update.
6. **Bare tool names; via the `orion para` CLI in Bash** (`list-contacts`,
   `capture-contact`). Never the `mcp__orion__`-prefixed form. Bare names work
   across Pi providers.

## Error handling

| Error | Action |
| --- | --- |
| Ambiguous / multiple matching people | Ask the user which person (AskUserQuestion) |
| No matching card | Offer to create a new contact instead of updating |
| `action: created` came back | You used a non-canonical name → a duplicate was made; tell the user and re-run with the right name |
| `orion para` errors (no vault) | Tell the user to sign in first |
