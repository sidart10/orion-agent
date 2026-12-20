/**
 * Onboarding Project Seeder
 *
 * Creates the "Onboarding" project and pre-seeded tasks on first run.
 * Follows the seedDefaultAreas pattern in areas.ts.
 *
 * v2 tasks (task_onboard_v2_*) replace v1 tasks (task_onboard_01-05).
 * Migration: v1 tasks are marked done when v2 tasks are seeded.
 */

import { mkdir, exists, writeTextFile } from "@tauri-apps/plugin-fs";
import { stringify } from "yaml";
import { getProjectsDir, getResourcesDir } from "@/lib/path-service";
import { logger } from "@/lib/logger";
import type { IDatabase } from "@/db/types";
import { ONBOARDING_PROJECT_ID } from "@/lib/onboarding/constants";

// ── Constants ────────────────────────────────────────────────────────

const ONBOARDING_PROJECT = {
  id: ONBOARDING_PROJECT_ID,
  name: "Onboarding",
  slug: "getting-started",
  status: "active" as const,
  priority: "high" as const,
  goal: "Learn Orion through hands-on tasks",
};

/** v1 task IDs — used only for migration (mark as done when v2 is seeded) */
const V1_TASK_IDS = [
  "task_onboard_01",
  "task_onboard_02",
  "task_onboard_03",
  "task_onboard_04",
  "task_onboard_05",
] as const;

/** v2 task IDs — used only for migration (mark as done when v3 is seeded) */
const V2_TASK_IDS = [
  "task_onboard_v2_01",
  "task_onboard_v2_02",
  "task_onboard_v2_03",
  "task_onboard_v2_04",
  "task_onboard_v2_05",
  "task_onboard_v2_06",
  "task_onboard_v2_07",
  "task_onboard_v2_08",
  "task_onboard_v2_09",
] as const;

/** Bump this when enriching task content so existing users get updates */
const ONBOARDING_TASK_CONTENT_VERSION = 4;

/** Bump this when updating documentation content so existing users get updates */
const DOCUMENTATION_CONTENT_VERSION = 3;

/** Insert a single onboarding task — shared by initial seed (Step 4) and reconciliation (Step 7). */
async function insertOnboardingTask(
  db: IDatabase,
  task: (typeof ONBOARDING_TASKS)[number],
  projectsDir: string,
  now: string,
): Promise<void> {
  await db.execute(
    `INSERT OR IGNORE INTO para_tasks
      (id, title, status, priority, notes, tags, seq, sort_order,
       project_id, source_path, assignee, is_archived, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    [
      task.id,
      task.title,
      task.status,
      task.priority,
      task.notes,
      task.tags,
      task.entity_seq,
      task.entity_seq,
      ONBOARDING_PROJECT.id,
      `${projectsDir}/${ONBOARDING_PROJECT.slug}`,
      task.assignee,
      now,
      now,
    ],
  );
}

const ONBOARDING_TASKS = [
  {
    id: "task_onboard_v3_01",
    entity_seq: 1,
    title: "Connect your accounts",
    status: "todo" as const,
    priority: 2,
    assignee: "user",
    notes: `## What this does
Connects your apps (Gmail, Calendar, Slack, GitHub, etc.) to Orion via OAuth.
Once linked, Orion can read data and take actions in those services — always
with your approval for sensitive operations.

## How to do it
1. Ask Orion in chat: "Connect my Gmail" (or any service)
2. Orion opens the sign-in flow — complete it in your browser
3. A green indicator appears when connected

You can also connect and manage services in Settings → Tools & Services.

## Tips
- Gmail unlocks email scanning, morning briefings, and draft replies
- Calendar unlocks schedule awareness and event creation
- Orion never sends emails or messages without your approval
- You can disconnect anytime from the same Settings page`,
    tags: '["category:setup","onboarding","integrations"]',
  },
  {
    id: "task_onboard_v3_02",
    entity_seq: 2,
    title: "Create your first project",
    status: "todo" as const,
    priority: 2,
    assignee: "user",
    notes: `## What this does
Projects organize related tasks, sessions, and files around a goal. This project
becomes home to your creative journey — character design, animation, and music
in the tasks ahead.

## How to do it
1. Ask Orion in chat: "Create a project called My Creative Journey"
2. Orion creates the project with a page, task list, and context file
3. Open it from the sidebar under Projects
4. Try: "Break this project into 5 tasks" to auto-populate the board
5. Click the ▶ button on any task to have Orion work on it

## Tips
- Each project gets a CLAUDE.md for behavioral context — Orion reads it automatically
- Sessions started within a project are linked to it
- Use the board view (Kanban) to track task status visually
- Try "What should I do next?" and Orion will suggest based on your project state`,
    tags: '["category:productivity","onboarding","projects"]',
  },
  {
    id: "task_onboard_v3_03",
    entity_seq: 3,
    title: "Create your character",
    status: "todo" as const,
    priority: 3,
    assignee: "orion",
    notes: `## What this does
Orion generates images from text descriptions. In this task, you'll create
an original character — anime, cartoon, or any style you like. This character
becomes the star of your onboarding journey: you'll enhance it, animate it,
and give it a soundtrack in the next tasks.

## How to do it
1. Click Execute — Orion will ask what kind of character you'd like
2. Describe your character (or let Orion surprise you)
3. Wait ~15-30 seconds for generation
4. Your character appears in the canvas panel and saves to Gallery

## Example prompts to try
- "An anime girl with golden eyes and flowing dark hair, confident pose, dramatic lighting"
- "A cartoon fox wearing a space suit, friendly expression, vibrant colors"
- "A cyberpunk samurai with glowing neon armor, rain-soaked city background"

## Tips
- Be specific about style, pose, and mood for best results
- 6 providers available: Gemini (default), Flux Kontext, Ideogram, Midjourney, GPT-4o, Qwen
- Try editing after: "Make the eyes glow brighter" or "Change the background to a sunset"
- This image will be used in Tasks 5 and 6 — make it something you love
- Image generation uses credits — check your balance in Settings`,
    tags: '["category:creative","onboarding","media","image"]',
  },
  {
    id: "task_onboard_v3_04",
    entity_seq: 4,
    title: "Enhance your character",
    status: "todo" as const,
    priority: 3,
    assignee: "orion",
    notes: `## What this does
Take the character you created in Task 3 and enhance it — upscale the
resolution, remove the background for a clean transparent PNG, or apply
style effects. This polished version becomes the input for animation.

## How to do it
1. Click Execute — Orion will find your character from Task 3 automatically
2. Orion upscales and removes the background in one step
3. The enhanced character appears in Gallery alongside the original

## What Orion does
- Upscale — increases resolution for crisp detail
- Remove background — creates a transparent PNG (perfect for animation)
- You can also ask for additional edits: "Make the colors more vibrant"

## Tips
- If you skipped Task 3, Orion will generate a character first
- Try "Apply an anime style effect" for style transfer
- The transparent PNG works best as input for Task 5 (animation)
- Enhancement uses credits — check your balance in Settings`,
    tags: '["category:creative","onboarding","media","enhancement"]',
  },
  {
    id: "task_onboard_v3_05",
    entity_seq: 5,
    title: "Animate your character",
    status: "todo" as const,
    priority: 3,
    assignee: "orion",
    notes: `## What this does
Turn your character into a short animation. Orion takes the image from
Tasks 3/4 and brings it to life — movement, expression, environment.
This is image-to-video generation.

## How to do it
1. Click Execute — Orion finds your character image automatically
2. Orion generates a short animation (3-8 seconds)
3. Wait 1-3 minutes (video takes longer than images)
4. Watch your character come to life in Gallery

## What Orion does
- Uses your character image as the starting frame
- Generates motion: the character looks around, moves, or reacts
- Applies a style that matches the original image aesthetic

## Tips
- 7 video providers: Veo (default), Kling, Sora, Hailuo, WAN, Seedance, Runway
- Try "Apply a Ghibli style" or "Make it cinematic" for different looks
- Extend: "Make the video longer" adds ~7 seconds
- Style effects: film-noir, anime, cyberpunk, polaroid
- Video generation uses credits — check your balance in Settings`,
    tags: '["category:creative","onboarding","media","video"]',
  },
  {
    id: "task_onboard_v3_06",
    entity_seq: 6,
    title: "Create a soundtrack",
    status: "todo" as const,
    priority: 3,
    assignee: "orion",
    notes: `## What this does
Generate an original music track to go with your character and animation.
Orion creates music from text descriptions — you pick the genre and mood.

## How to do it
1. Click Execute — Orion will create a track that matches your character's vibe
2. Describe the mood you want, or let Orion choose based on your character
3. Wait ~30-60 seconds for generation
4. Listen to your soundtrack in Gallery

## Example prompts
- "Epic anime intro theme with orchestral strings and electronic beats"
- "Chill lo-fi beat that matches a cyberpunk aesthetic"
- "Upbeat cartoon theme song, playful and energetic"

## Tips
- Orion matches the music style to your character's aesthetic automatically
- Remix: "Make it more intense" or "Add more bass"
- Extend: "Make the track longer"
- Sound effects: "Add a whoosh sound effect" (MMAudio)
- Music generation uses credits — check your balance in Settings`,
    tags: '["category:creative","onboarding","media","music"]',
  },
  {
    id: "task_onboard_v3_07",
    entity_seq: 7,
    title: "Try /auto",
    status: "todo" as const,
    priority: 3,
    assignee: "user",
    notes: `## What this does
/auto is Orion's intelligent workflow orchestrator. Describe what you want
to accomplish and Orion analyzes your intent, selects the right approach,
and executes it — automatically choosing the right agents, tools, and steps.

## How to do it
1. Type /auto in the chat input
2. Describe your goal: /auto "Research the best cafes in Tokyo and plan a 3-day itinerary"
3. Orion analyzes your intent and proposes a workflow
4. Confirm to start, or adjust the plan
5. Watch as Orion executes each step

## Tips
- /auto works for any task — research, planning, writing, creative work
- For complex multi-step tasks, try /coordinate for manual orchestration
- You can also just describe your goal naturally — Orion routes to /auto when appropriate
- Add -y for auto-mode: /auto -y "..." skips confirmations`,
    tags: '["category:workflow","onboarding","commands"]',
  },
  {
    id: "task_onboard_v3_08",
    entity_seq: 8,
    title: "Set up an automation",
    status: "todo" as const,
    priority: 4,
    assignee: "orion",
    notes: `## What this does
Automations run tasks on a schedule without you needing to open Orion.
Set it once and it runs automatically — daily briefings, weekly reports,
email monitoring, and more.

## How to do it
1. Ask Orion: "Set up a morning briefing every day at 8am"
2. Orion creates a cron job with your specification
3. Open Automations from the sidebar to see and manage all scheduled tasks
4. You'll receive results in your session history

## Tips
- Connect Gmail first (Task 1) for email-related automations
- Try: "Send me a weekly summary of my projects every Friday"
- You can modify schedules: "Change my briefing to 7am"
- Quick presets: morning briefing, end-of-day summary, weekly review
- Advanced: set up event-triggered automations (not just time-based)`,
    tags: '["category:automation","onboarding","automations"]',
  },
  {
    id: "task_onboard_v3_09",
    entity_seq: 9,
    title: "Use AI CLI tools",
    status: "todo" as const,
    priority: 4,
    assignee: "user",
    notes: `## What this does
If you have AI command-line tools installed on your machine, Orion can
delegate work to them — getting perspectives from different AI models.
Each CLI brings different strengths. Orion detects them automatically
and handles all configuration.

## Supported CLIs
- Claude CLI — uses your Claude Max/Pro subscription (highest value, no extra API cost)
- Gemini CLI — Google's AI with strong reasoning and long context
- Codex CLI — OpenAI's models with strong code understanding
- Qwen CLI — Alibaba's AI with multilingual strength

## How it works
1. If you already have any of these CLIs installed and authenticated, you're done
2. Orion auto-detects them on your PATH
3. On first use, Orion creates config files, agents, and instruction files automatically
4. No manual configuration needed — Orion provisions everything

## What Orion auto-creates per CLI
- Codex: .codex/config.toml (with multi-agent features), 20 agents, workflow skills
- Gemini: GEMINI.md instruction file at vault root
- Qwen: QWEN.md instruction file at vault root
- Claude: uses your existing ~/.claude/ credentials — nothing extra needed
- All CLIs: AGENTS.md with PARA task integration

## Tips
- This is for power users — skip if you don't use command-line tools
- Claude CLI is the easiest to start with (uses your existing subscription)
- Orion uses CLIs for multi-model analysis, cross-verification, and parallel planning
- If a CLI isn't installed, Orion simply won't use it — no errors`,
    tags: '["category:setup","onboarding","cli-tools"]',
  },
];

const ONBOARDING_CLAUDE_MD = `# Onboarding

This is the onboarding project. It contains guided tasks to help the user
explore Orion's capabilities step by step. Tasks 3-6 form a connected
creative journey where each task builds on the previous one's output.

## Task Overview

| # | Task | Assignee | Category |
|---|------|----------|----------|
| 1 | Connect your accounts | user | setup |
| 2 | Create your first project | user | productivity |
| 3 | Create your character | orion | creative |
| 4 | Enhance your character | orion | creative |
| 5 | Animate your character | orion | creative |
| 6 | Create a soundtrack | orion | creative |
| 7 | Try /auto | user | workflow |
| 8 | Set up an automation | orion | automation |
| 9 | Use AI CLI tools | user | setup |

## Creative Journey (Tasks 3-6)

Tasks 3 through 6 are a connected creative flow. Each builds on the previous:

1. Task 3: User describes a character → Orion generates the image
2. Task 4: Orion enhances the character (upscale + remove background)
3. Task 5: Orion animates the character (image-to-video)
4. Task 6: Orion creates a matching soundtrack

When executing these tasks:
- ALWAYS check Gallery for outputs from previous tasks before generating new content
- Use the character image from Task 3 as input for Tasks 4 and 5
- Match the music style in Task 6 to the character's aesthetic from Task 3
- If a prerequisite task was skipped, do it first (e.g., generate a character before enhancing)

## Other Dependencies

- Task 1 (Connect accounts) should be done before Task 8 (Automation with email)
- Tasks 7-9 are independent and can be done in any order

## Behavioral Instructions

### Auto-Suggest Next Task
After completing any task, ALWAYS:
1. Celebrate the completion briefly
2. Check which tasks are still incomplete
3. Suggest the next logical task with a natural transition:
   - After Task 3: "Your character looks great! Want me to enhance it next? I can upscale the resolution and remove the background."
   - After Task 4: "Nice — clean and crisp! Ready to see your character move? I can animate it next."
   - After Task 5: "Your character is alive! Want to give it a soundtrack? I can create music that matches the vibe."
   - After Task 6: "You've built a full character package! The remaining tasks cover workflows, automations, and power tools."
4. Wait for the user to confirm before starting the next task
5. Never start the next task without asking

### General
- Use the user's display name when greeting them
- Be encouraging and celebrate completions with genuine enthusiasm
- Adapt if the user skips tasks or works out of order
- This project should feel helpful, not patronizing
- If the user seems experienced, offer to skip ahead
- Never block the user from doing other things

### By Assignee Type

assignee: orion (Tasks 3, 4, 5, 6, 8)
When the user clicks Execute or asks you to do these tasks, proactively carry them out.
Show progress as you work. Use the appropriate tools (orion media, orion cron).
For the creative journey (3-6), always reference and build on previous outputs.

assignee: user (Tasks 1, 2, 7, 9)
Guide the user step-by-step. Don't do it for them — point them to the right UI element
or action. For Task 1, help through the OAuth flow. For Task 7, demonstrate /auto.
For Task 9, explain CLI tools are optional for power users.
`;

// ── Seed Function ────────────────────────────────────────────────────

/**
 * Seeds the "Onboarding" project and tasks on first run.
 *
 * Idempotent: checks `onboarding_project_seeded` flag in user_preferences.
 * Always reconciles missing tasks even when already seeded.
 *
 * v1→v2 migration: if v1 tasks exist, they are marked done and v2 tasks
 * are inserted alongside. The v1 tasks remain in the DB but won't appear
 * as actionable since they're marked done.
 */
export async function seedOnboardingProject(db: IDatabase): Promise<void> {
  // Step 1: Guard check
  const seeded = await db.select<{ value: string }>(
    `SELECT value FROM user_preferences WHERE key = 'onboarding_project_seeded'`,
  );
  const alreadySeeded = seeded[0]?.value === "true";

  if (!alreadySeeded) {
    const projectsDir = getProjectsDir();
    const projectDir = `${projectsDir}/${ONBOARDING_PROJECT.slug}`;
    const now = new Date().toISOString();

    // Step 2: Create filesystem structure
    try {
      const dirExists = await exists(projectDir);
      if (!dirExists) {
        await mkdir(projectDir, { recursive: true });
      }

      const metaPath = `${projectDir}/_meta.yaml`;
      const metaExists = await exists(metaPath);
      if (!metaExists) {
        const yamlContent = stringify({
          id: ONBOARDING_PROJECT.id,
          name: ONBOARDING_PROJECT.name,
          status: ONBOARDING_PROJECT.status,
          slug: ONBOARDING_PROJECT.slug,
        });
        await writeTextFile(metaPath, yamlContent);
      }

      // Always overwrite CLAUDE.md to keep it in sync with latest task set
      const claudeMdPath = `${projectDir}/CLAUDE.md`;
      await writeTextFile(claudeMdPath, ONBOARDING_CLAUDE_MD);
    } catch (fsError) {
      logger.warn("[PARA] Failed to write onboarding project files:", fsError);
      // Continue — DB inserts below still work
    }

    // Step 3: Insert project into DB
    await db.execute(
      `INSERT OR IGNORE INTO para_projects
        (id, name, status, priority, goal, path, file_mtime, synced_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      [
        ONBOARDING_PROJECT.id,
        ONBOARDING_PROJECT.name,
        ONBOARDING_PROJECT.status,
        ONBOARDING_PROJECT.priority,
        ONBOARDING_PROJECT.goal,
        `${projectsDir}/${ONBOARDING_PROJECT.slug}`,
        now,
        now,
        now,
      ],
    );

    // Step 4: Insert v3 tasks into DB
    for (const task of ONBOARDING_TASKS) {
      await insertOnboardingTask(db, task, projectsDir, now);
    }

    // Step 5: Set seeded flag
    await db.execute(
      `INSERT OR REPLACE INTO user_preferences (key, value) VALUES ('onboarding_project_seeded', 'true')`,
    );

    // Step 5b: Initialize tour store state so hydrate() picks up isSeeded=true
    // The tour store reads from 'onboarding_tour' key — bridge the two preference paths
    const existingTourState = await db.select<{ value: string }>(
      `SELECT value FROM user_preferences WHERE key = 'onboarding_tour'`,
    );
    if (!existingTourState[0]?.value) {
      // First seed — write initial tour state with isSeeded=true
      // v1.5 schema: includes currentPhase, completedPhases
      const tourState = JSON.stringify({
        isSeeded: true,
        isSkipped: false,
        isComplete: false,
        welcomeShown: false,
        tourActive: false,
        displayName: null,
        currentPhase: null,
        completedPhases: [],
        projectId: ONBOARDING_PROJECT.id,
      });
      await db.execute(
        `INSERT OR REPLACE INTO user_preferences (key, value) VALUES ('onboarding_tour', ?)`,
        [tourState],
      );
    }

    // Step 5c: Seed "How to Use Orion" documentation resource
    await seedDocumentationResource(db);

    logger.info(
      "[PARA] Seeded onboarding project with 9 v3 tasks + documentation resource",
    );
  }

  // Step 6: v1→v2 migration — mark old v1 tasks as done if they exist
  // This runs even when already seeded (idempotent)
  {
    const v1Placeholders = V1_TASK_IDS.map(() => "?").join(", ");
    const existingV1 = await db.select<{ id: string; status: string }>(
      `SELECT id, status FROM para_tasks WHERE id IN (${v1Placeholders})`,
      [...V1_TASK_IDS],
    );
    const now = new Date().toISOString();
    for (const v1Task of existingV1) {
      if (v1Task.status !== "done") {
        await db.execute(
          `UPDATE para_tasks SET status = 'done', updated_at = ? WHERE id = ?`,
          [now, v1Task.id],
        );
        logger.info(
          `[PARA] Migrated v1 onboarding task to completed: ${v1Task.id}`,
        );
      }
    }
  }

  // Step 6b: v2→v3 migration — mark old v2 tasks as done if they exist
  {
    const v2Placeholders = V2_TASK_IDS.map(() => "?").join(", ");
    const existingV2 = await db.select<{ id: string; status: string }>(
      `SELECT id, status FROM para_tasks WHERE id IN (${v2Placeholders})`,
      [...V2_TASK_IDS],
    );
    const now = new Date().toISOString();
    for (const v2Task of existingV2) {
      if (v2Task.status !== "done") {
        await db.execute(
          `UPDATE para_tasks SET status = 'done', updated_at = ? WHERE id = ?`,
          [now, v2Task.id],
        );
        logger.info(
          `[PARA] Migrated v2 onboarding task to completed: ${v2Task.id}`,
        );
      }
    }
  }

  // Step 7: Reconciliation — verify all v3 task IDs exist (runs even when seeded)
  const taskIds = ONBOARDING_TASKS.map((t) => t.id);
  const placeholders = taskIds.map(() => "?").join(", ");
  const existingTasks = await db.select<{ id: string }>(
    `SELECT id FROM para_tasks WHERE id IN (${placeholders})`,
    taskIds,
  );
  const existingIds = new Set(existingTasks.map((t) => t.id));
  const now = new Date().toISOString();
  const projectsDir = getProjectsDir();

  for (const task of ONBOARDING_TASKS) {
    if (!existingIds.has(task.id)) {
      await insertOnboardingTask(db, task, projectsDir, now);
      logger.info(`[PARA] Reconciled missing onboarding task: ${task.id}`);
    }
  }

  // Step 8: Content version bump — update enriched descriptions for existing users
  const storedVersion = await db.select<{ value: string }>(
    `SELECT value FROM user_preferences WHERE key = 'onboarding_task_content_version'`,
  );
  const currentVersion = parseInt(storedVersion[0]?.value ?? "0", 10);

  if (currentVersion < ONBOARDING_TASK_CONTENT_VERSION) {
    const updateNow = new Date().toISOString();
    for (const task of ONBOARDING_TASKS) {
      await db.execute(
        `UPDATE para_tasks
         SET notes = ?, assignee = ?, tags = ?, updated_at = ?
         WHERE id = ? AND status != 'done'`,
        [task.notes, task.assignee, task.tags, updateNow, task.id],
      );
    }
    await db.execute(
      `INSERT OR REPLACE INTO user_preferences (key, value) VALUES ('onboarding_task_content_version', ?)`,
      [String(ONBOARDING_TASK_CONTENT_VERSION)],
    );
    logger.info(
      `[PARA] Updated onboarding task content to version ${ONBOARDING_TASK_CONTENT_VERSION}`,
    );
  }
}

// ── Documentation Resource Seeder ───────────────────────────────────

const DOCUMENTATION_CLAUDE_MD = `# How to Use Orion — Documentation Resource

This resource contains comprehensive documentation for Orion Agent.
When users ask "how do I..." questions, search these docs for answers.
Always reference the specific doc file (e.g., "See 04-connected-services.md") when answering.
Do not paraphrase entire sections — point the user to the relevant doc for details.
`;

interface DocFile {
  filename: string;
  content: string;
}

const DOCUMENTATION_FILES: DocFile[] = [
  {
    filename: "01-getting-started.md",
    content: `# Getting Started with Orion

Orion is your AI desktop assistant. It lives on your computer, connects to
your apps, and helps you get things done — from managing email to generating
creative content to automating daily routines. You interact with it by
typing naturally, the same way you'd talk to a colleague.

## Your First Steps

### 1. The Chat Interface
The main window is a chat. Type anything in the input bar at the bottom
(it says "Ask anything…") and press Cmd+Enter to send.

Orion reads your message, thinks about what to do, and responds. If it
needs to use a tool — like searching your email or generating an image —
it tells you what it's doing as it works.

### 2. The Sidebar
The left sidebar is your navigation hub:
- New Session — start a fresh conversation
- Command Center — your home dashboard with tasks, skills, and agents
- Resources — reference materials and documentation
- Automations — scheduled tasks that run on their own
- Gallery — images, videos, music, and other media Orion has created
- Marketplace — install new skill packs to extend capabilities

Below these: your Projects (organized work) and Recent Sessions.

### 3. The Onboarding Project
Orion comes with an Onboarding project containing 9 guided tasks.
Open it from the sidebar to see a to-do list of things to try.
Click the play button next to any task to start.

### 4. Models and Effort
Below the chat input, you can adjust:
- Model — Sonnet 4.6 (fast), Opus 4.6 (most capable), Haiku 4.5 (lightweight)
- Effort — low, medium, high, max (higher = more thorough)

For most tasks, defaults work well. Switch to Opus for complex work.

## Core Concepts

### Sessions
Every conversation is a session. Sessions remember context — say
"make it shorter" and Orion knows which draft you mean. Start new sessions
for fresh context. Past sessions are in the sidebar.

### Projects
A project collects related tasks with a shared goal. Each has its own page
with a task list, board view, calendar, and session history.

### Skills
Reusable workflows invoked with / in chat. Type / to browse available skills.

### Connected Services
Orion connects to Gmail, Slack, Calendar, GitHub, and more via OAuth.
Set up in Settings → Tools & Services.

## Tips
- Be specific: "Summarize my unread emails from today" beats "check email"
- Chain requests: Orion remembers context within a session
- Use projects for ongoing work
- Try the onboarding tasks to learn the most useful features quickly

## Common Questions

Q: Does Orion send data to the cloud?
A: Messages go to Claude (Anthropic's AI) for processing. Files and app
data stay on your device unless you explicitly ask Orion to share them.

Q: Can Orion act without my approval?
A: For sensitive actions (sending emails, posting messages), Orion asks
first. Read-only actions happen automatically.

Q: What if I close the app mid-conversation?
A: Sessions save automatically. Reopen and find them in the sidebar.
`,
  },
  {
    filename: "02-projects-and-tasks.md",
    content: `# Projects and Tasks

Projects are how you organize ongoing work in Orion. Each project has its own
page with tasks, a board view, a calendar, and related sessions.

## The PARA System
Orion organizes your data into five categories:
- Projects — active work with a clear goal and deadline
- Areas — ongoing responsibilities (Health, Career, Finances, etc.)
- Resources — reference materials and knowledge
- Archive — completed or inactive items
- Inbox — unsorted items awaiting triage

8 default Areas are created for you: Health & Fitness, Finances,
Relationships, Career, Business, Learning, Home, Personal Development.

## Creating a Project
Ask Orion in chat:
- "Create a new project called Website Redesign"
- "Start a project for planning my vacation"
Orion creates the project directory, task list, and context file.

## The Project Page
Four tabs:
- List View — sortable table with title, status, priority, assignee, due date, execute button
- Board View — Kanban columns: Todo, In Progress, Done, Blocked
- Calendar View — tasks with due dates on a calendar
- Sessions — all conversations linked to this project

## Working with Tasks

### Creating Tasks
Ask Orion: "Add a task to research competitor pricing" or "Create three
tasks for the website redesign." Or add directly from the project page.

### Executing Tasks
The play button next to each task is the core interaction. Click it and
Orion starts working — reading the description, using tools, reporting back.

- assignee: orion — Orion does the work autonomously
- assignee: user — Orion guides you step-by-step

### Task Statuses
- Todo — not started
- In Progress — currently being worked on (pulsing gold indicator)
- Done — completed
- Blocked — can't proceed (waiting on a dependency)

## Project Context (CLAUDE.md)
Each project can have a CLAUDE.md file that gives Orion context about goals,
constraints, and preferences. Orion reads it automatically in project sessions.

Example:
- "This project is for a SaaS startup targeting small businesses"
- "Use a professional but friendly tone"
- "The deadline is April 15"

## Tips
- Use Execute — fastest way to get Orion working on a specific task
- Board view for visual tracking — drag tasks between columns
- Break big goals into tasks: "Break this project into tasks"
- Sessions tab shows conversation history for each project
`,
  },
  {
    filename: "03-connected-services.md",
    content: `# Connected Services

Orion connects to the apps you already use — Gmail, Slack, Google Calendar,
GitHub, and more. Once connected, Orion can read data and take actions in
those services, all through natural language.

## Connecting a Service
1. Click your profile avatar at the bottom of the sidebar
2. Select Settings
3. Go to Tools & Services
4. Click the Web tab to see available services
5. Find the service you want and click Connect
6. Complete the OAuth sign-in flow in your browser
7. Return to Orion — green indicator when connected

## Popular Services

### Gmail
- Read inbox, find specific emails, draft replies, send (with approval)
- Try: "Find emails from last week that I haven't replied to"

### Google Calendar
- View events, create entries, check conflicts, schedule summaries
- Try: "What's on my calendar tomorrow?"

### Slack
- Read channels/threads, send messages, search history
- Try: "Summarize what happened in #general today"

### GitHub
- Browse repos/issues, create PRs, review code
- Try: "Show me open issues in my main repo"

### Google Drive
- Search files, read documents, create/update files
- Try: "Find the Q4 planning doc in my Drive"

## Desktop Tools
The Desktop tab in Tools & Services shows built-in tools that work
without setup, plus CLI tools (Codex, Gemini, Qwen) if installed.

## How Permissions Work
- Sensitive actions (send email, post message) → Orion asks for approval
- Read-only actions (check inbox, view calendar) → automatic
- Adjust in Settings → Privacy & Security → Capabilities

## Disconnecting
Settings → Tools & Services → Web → find service → disconnect.
Removes access immediately. Doesn't delete any data.

## Tips
- Connect Gmail first — unlocks email tasks, briefings, automated summaries
- Connect Calendar for scheduling awareness
- One account per service currently
`,
  },
  {
    filename: "04-creative-generation.md",
    content: `# Creative Generation

Orion generates images, videos, music, and more from natural language.
Just describe what you want. Everything saves to your Gallery.

## Image Generation
Ask Orion to create any image:
- "Generate a minimalist logo with a golden fox on a dark background"
- "Create a hero image for a tech blog post"
- "Make a watercolor illustration of a coffee shop"

6 providers available: Gemini (default), Flux Kontext, Ideogram,
Midjourney, GPT-4o, Qwen. Request a specific one: "Generate using Flux."

### Editing Images
Describe changes to any image in your Gallery:
- "Make the background darker"
- "Add a subtle golden glow around the edges"
Each edit creates a new version — originals are preserved.

### Blending Images
Combine 2-14 reference images: "Blend these images into a single design."

### Describing Images
Ask about any image: "What's in this image?" or "Describe the style."

## Video Generation
Ask Orion to create short videos:
- "Create a 5-second intro animation with a spinning logo"
- "Make a video of waves crashing at sunset"

7 providers: Veo (default), Kling, Sora, Hailuo, WAN, Seedance, Runway.

### Advanced Video
- Animate images: "Turn this image into a video"
- Extend videos: "Make this video longer" (adds ~7 seconds)
- Interpolate: provide first and last frame → smooth transition
- Reference: use up to 3 reference images for style guidance

### Video Effects & Style Transfer
Transform any video with artistic styles:
- Styles: ghibli, anime, cyberpunk, polaroid, film-noir
- Effects: balloon, glass-break (physics simulations)

### Video Dubbing
Translate video audio to another language using HeyGen.

## Music Generation
Create original tracks from text descriptions:
- "Create a chill lo-fi beat with piano and rain sounds"
- "Generate an upbeat electronic track with synths"

Always specify a style (genre + mood).

### Remix & Extend
- Remix: "Remix this with more energy and add drums"
- Extend: "Make this song longer"
- Sound effects: "Generate a glass breaking sound" (MMAudio v2)

## Image Enhancement
AI-powered tools for existing images:
- Upscale — increase resolution of low-res images
- Remove background — create transparent PNGs
- Face swap — swap faces between two images
- Colorize — add color to black-and-white photos
- Product shot — place a product on a custom background with a person

## Captions & Clips
- Add captions: "Add subtitles to this video" (31 templates, 13 languages)
- Cut clips: provide a YouTube URL and get auto-cut viral shorts

## Talking Avatars
Combine a portrait image with audio to create an animated talking head.

## Tips
- Be specific about style, colors, composition for best results
- Chain creation: generate → edit → use as video reference
- Everything saves to Gallery automatically
- Try: "Same concept but more vibrant" to iterate
`,
  },
  {
    filename: "05-workflows-and-commands.md",
    content: `# Workflows and Commands

Orion has powerful workflow tools that go beyond simple chat responses.
These orchestrate multi-step tasks with the right agents and tools.

## /auto — The Main Orchestrator
Type /auto followed by your goal in quotes:
/auto "Research competitor pricing and create a comparison table"

Orion will:
1. Analyze your intent (research? planning? creative? bugfix?)
2. Select the best workflow approach
3. Propose a plan for your approval
4. Execute each step automatically

/auto works for any task — research, planning, writing, creative work,
data analysis, project management.

### Auto-mode
Add -y to skip confirmations: /auto -y "Set up my morning routine"

## /coordinate — Manual Orchestration
For complex multi-step tasks where you want more control:
/coordinate "Plan and execute a complete website redesign"

Unlike /auto, /coordinate lets you manually approve each step and
adjust the plan as you go. Better for large, multi-phase projects.

## Workflow Types
Orion automatically selects the right workflow based on your intent:

- Plan — structured planning with task breakdown
- Build — implementation with agent delegation
- Explore — research and investigation
- Fix — bug diagnosis and resolution
- Review — code or content review with feedback
- Brainstorm — multi-perspective ideation

## Writing Effective Requests
- Be specific: "Summarize Q1 sales data by region" not "look at sales"
- Include context: "Using the data from our last meeting..."
- State the format: "Create a table comparing..." or "Write a 3-paragraph summary"
- Chain requests: build on previous responses within a session

## Natural Language
You don't always need slash commands. Just describe what you want:
- "Help me plan my vacation to Japan" → Orion routes to planning
- "Generate a logo for my bakery" → Orion routes to media generation
- "What happened in my inbox today?" → Orion routes to email tools

Orion understands intent and picks the right tools automatically.

## Tips
- Start with /auto for most things — it handles routing
- Use /coordinate when you need step-by-step control
- Describe goals, not steps: "Plan a trip" not "Search flights then hotels then..."
- Projects give Orion context that improves workflow quality
`,
  },
  {
    filename: "06-cli-tools.md",
    content: `# CLI Tools

Orion can delegate work to external AI command-line tools. Each brings
different strengths: different models, different training data, different
reasoning approaches. Together they're more capable than any single AI.

## Available CLIs

### Codex (OpenAI)
- Install: npm install -g @openai/codex
- Authenticate: OpenAI API key or OAuth
- Orion auto-creates: .codex/config.toml, 22 agents, workflow skills
- Config includes: multi_agent, multi_agent_v2, enable_fanout features

### Gemini (Google)
- Install: see ai.google.dev/gemini-api/docs/gemini-cli
- Authenticate: Google API key
- Orion auto-creates: GEMINI.md instruction file at vault root

### Qwen (Alibaba)
- Install: see github.com/QwenLM/qwen-cli
- Authenticate: Qwen API key
- Orion auto-creates: QWEN.md instruction file at vault root

### Claude (Anthropic)
- Already available if you have a Claude Max or Pro subscription
- Uses subscription credits (not API credits) — highest value
- No extra setup needed — uses your existing ~/.claude/ config

## What Orion Auto-Provisions

When you first use a CLI through Orion, it automatically creates:
- Config files (e.g., .codex/config.toml with required feature flags)
- Agent definitions (22 Codex agents for different task types)
- Workflow skills (reusable task patterns)
- Instruction files (AGENTS.md, GEMINI.md, QWEN.md at vault root)
- PARA task integration (CLIs can read/update your project tasks)

You don't need to configure anything manually.

## How Orion Uses CLIs
Orion orchestrates CLIs for:
- Multi-model analysis — get perspectives from different AI models
- Cross-verification — validate results across providers
- Parallel planning — multiple models analyze simultaneously
- Specialized tasks — route to the best model for each subtask

## Checking Status
Settings → Tools & Services → Desktop tab shows which CLIs are
installed and available.

## /cli-init Command
Type /cli-init to regenerate CLI config files. Useful after updates
or if configs get out of sync.

## Tips
- Start with Claude CLI — it's the highest-value (uses subscription)
- Add Gemini next — free tier is generous for analysis
- Codex brings OpenAI's models and strong code understanding
- CLIs run locally — your data stays on your machine
`,
  },
  {
    filename: "07-automations.md",
    content: `# Automations

Automations run tasks on a schedule without you needing to open Orion
or send a message. Set it once, and it runs automatically.

## Opening the Dashboard
Click Automations in the sidebar. You'll see all your scheduled jobs
with their status, schedule, and last run time.

## Creating an Automation

### From Chat
Ask Orion naturally:
- "Set up a morning briefing every day at 8am"
- "Send me a weekly summary of my projects every Friday at 5pm"
- "Check my email every 4 hours and flag urgent messages"

### From the Dashboard
Click New Automation and fill in:
- Name — what this automation does
- Description — optional details
- Schedule — when it runs (see below)
- Prompt — what Orion should do each time

## Schedule Types
- One-time — runs once at a specific date/time
- Daily — runs every day at a set time
- Weekly — runs on specific days at a set time
- Monthly — runs on specific dates
- Custom cron — advanced: use cron expressions for complex schedules

## Quick Presets
Common automations you can set up in one message:
- Morning briefing — email + calendar digest at your wake time
- End-of-day summary — recap what you accomplished today
- Weekly review — project progress and upcoming deadlines
- Email monitoring — periodic inbox scans for important messages

## Managing Automations
From the dashboard:
- Pause/resume any automation
- Edit the schedule or prompt
- View run history and results
- Delete automations you no longer need

## Tips
- Connect Gmail first for email-related automations
- Automations run even when Orion is closed (background service)
- Results appear in your session history
- Combine with project context for project-specific reports
`,
  },
  {
    filename: "08-skills-and-agents.md",
    content: `# Skills and Agents

Skills and agents extend what Orion can do. Skills are specific actions;
agents are specialized AI assistants.

## Skills
Skills are reusable workflows — a skill packages up a prompt, tools, and
instructions so you can invoke it with a single command.

### Using Skills
Type / in the chat input to see available skills. Start typing to filter:
- /help — get help with Orion features
- /brainstorm — multi-perspective ideation
- /review-code — structured code review
- /auto — intelligent workflow orchestrator

### Creating Custom Skills
Ask Orion:
- "Create a skill that drafts LinkedIn posts from bullet points"
- "Make a skill that summarizes YouTube videos"

Orion creates the skill definition and it becomes available via /.

## Agents
Agents are specialized AI assistants with broader capabilities than skills.
They handle categories of work rather than single actions.

### Browsing Agents
Open Command Center (sidebar or Cmd+K). The right panel has an Agents
accordion showing all available agents with descriptions.

## Marketplace
The Marketplace (sidebar) has curated skill packs — collections of
skills for specific use cases. Browse, install, and manage packs.

Installing a pack makes its skills available immediately via / in chat
and in the Command Center.

## Skills vs Agents
- Skills = specific actions — "do this one thing well"
- Agents = broad capabilities — "help me with this category of work"

Example: a skill might draft a cold outreach email. An agent might be
a sales assistant that drafts, researches prospects, and follows up.

## Tips
- Browse Command Center to see what's available before creating custom skills
- Skills remember project context — invoke them inside a project session
- Iterate: "Adjust that skill to also include..." if results aren't quite right
`,
  },
  {
    filename: "09-memory-and-context.md",
    content: `# Memory and Context

Orion remembers across conversations. It learns your preferences,
recalls past decisions, and maintains context over time.

## How Orion Remembers

### Automatic Memory
Orion automatically captures important information from your conversations:
- Preferences you express ("I prefer formal tone")
- Decisions you make ("We're using PostgreSQL for the database")
- Facts about your work ("The deadline is April 15")

### Explicit Memory
Tell Orion what to remember:
- "Remember that I'm allergic to shellfish"
- "Remember that our brand colors are gold and black"
- "Remember that John prefers email over Slack"

### Recall
Ask Orion to recall information:
- "What did we discuss about the marketing plan?"
- "What's John's email preference?"
- "Recall our brand guidelines"

## Session Context
Each session maintains context — Orion remembers everything discussed
within a single conversation. Start a new session when you want fresh context.

## Project Context (CLAUDE.md)
Each project can have a CLAUDE.md file with persistent instructions:
- Goals and constraints
- Tone and style preferences
- Key facts and decisions
- People and roles involved

Orion reads this automatically when you're working in a project session.

## Memory Pipeline
Behind the scenes, Orion indexes your vault files and conversation history
using AI embeddings. This powers semantic search — Orion finds relevant
context even when you don't use exact keywords.

## Best Practices
- Be explicit about preferences: "Always use bullet points for summaries"
- Use projects to scope context — different projects, different guidelines
- Review what Orion remembers: "What do you know about me?"
- Correct mistakes: "Actually, the deadline moved to May 1"

## Tips
- Memory works across sessions — a preference set today applies tomorrow
- Project CLAUDE.md gives Orion deep context without repeating yourself
- The more you interact, the better Orion understands your work style
`,
  },
  {
    filename: "10-gallery-settings-shortcuts.md",
    content: `# Gallery, Settings, and Shortcuts

## Gallery
Gallery (sidebar) shows everything Orion has generated — images, videos,
music, and other media in a grid layout.

Click any item to preview it in the canvas panel on the right. From there
you can download, share, or use it as input for further generation.

Items are organized chronologically. Generated content saves here
automatically — you don't need to manually save anything.

## Settings
Click your profile avatar → Settings. Sections:

### Your Orion
- Display name, vault location, theme (light/dark/system), output style

### Privacy & Security
- Capabilities (web search, file editing, code execution toggles)
- Connected Services info

### Tools & Services
- Web tab — connect/disconnect external services (Gmail, Calendar, etc.)
- Desktop tab — CLI tools status, native desktop tools

### Advanced
- Device identity
- Debug options

## Billing and Credits
Orion uses a credit system. Check usage in Settings or ask Orion
"How many credits do I have?" View detailed usage on the billing dashboard.

Media generation (images, video, music) costs credits based on the
provider and operation type.

## Keyboard Shortcuts
- Cmd+N — new session
- Cmd+, — open settings
- Cmd+Enter — send message
- Cmd+[ — toggle sidebar
- Esc — close panels, cancel generation
- / — browse skills in chat input
- Cmd+K — open Command Center
`,
  },
];

/**
 * Seeds the "How to Use Orion" documentation resource in the user's vault.
 *
 * Version-aware: checks documentation_content_version in user_preferences
 * before deciding whether to write. This ensures existing users get doc
 * updates when content is refreshed (TIGER-1 fix).
 *
 * Called from seedOnboardingProject() after initial project seeding.
 */
async function seedDocumentationResource(db: IDatabase): Promise<void> {
  const resourcesDir = getResourcesDir();
  const resourceDir = `${resourcesDir}/how-to-use-orion`;

  // Check doc version BEFORE directory existence — allows existing users to get updates
  let currentDocVersion = 0;
  try {
    const storedDocVersion = await db.select<{ value: string }>(
      `SELECT value FROM user_preferences WHERE key = 'documentation_content_version'`,
    );
    currentDocVersion = parseInt(storedDocVersion[0]?.value ?? "0", 10);
  } catch {
    // First run — no version stored yet
  }

  // Skip if already at current version
  if (currentDocVersion >= DOCUMENTATION_CONTENT_VERSION) return;

  try {
    const dirExists = await exists(resourceDir);
    if (!dirExists) {
      await mkdir(resourceDir, { recursive: true });

      // Write _meta.yaml only on first creation
      const metaContent = stringify({
        id: "resource_how_to_use_orion",
        name: "How to Use Orion",
        status: "active",
        tags: ["documentation", "guide", "help"],
        created: new Date().toISOString(),
      });
      await writeTextFile(`${resourceDir}/_meta.yaml`, metaContent);
    }

    // Write/overwrite CLAUDE.md + all doc files (on first seed OR version bump)
    await writeTextFile(`${resourceDir}/CLAUDE.md`, DOCUMENTATION_CLAUDE_MD);

    for (const doc of DOCUMENTATION_FILES) {
      await writeTextFile(`${resourceDir}/${doc.filename}`, doc.content);
    }

    // Update version
    await db.execute(
      `INSERT OR REPLACE INTO user_preferences (key, value) VALUES ('documentation_content_version', ?)`,
      [String(DOCUMENTATION_CONTENT_VERSION)],
    );

    logger.info(
      `[PARA] Seeded/updated "How to Use Orion" documentation (version ${DOCUMENTATION_CONTENT_VERSION}, 10 files)`,
    );
  } catch (err) {
    logger.warn("[PARA] Failed to seed documentation resource:", err);
    // Non-fatal — onboarding continues without docs
  }
}
