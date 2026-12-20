#!/usr/bin/env node
/**
 * Initiative Intent Detector Hook — UserPromptSubmit
 *
 * Detects when users describe new projects or ongoing areas of responsibility,
 * and injects context so Orion delegates to the planner agent instead of
 * calling create_entity directly.
 *
 * Target latency: <10ms (regex only, no I/O)
 *
 * Input:  { hook_event_name, prompt, session_id }
 * Output: { hookSpecificOutput: { hookEventName, additionalContext } } | {}
 */

let input = '';
process.stdin.setEncoding('utf-8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  try {
    const data = JSON.parse(input);
    const message = (data.prompt || '');
    const lower = message.toLowerCase();

    // Too short to be a project/area description
    if (!lower || lower.length < 15) {
      process.stdout.write('{}');
      return;
    }

    // ---------------------------------------------------------------
    // Suppressions — already using relevant skills or in project mode
    // ---------------------------------------------------------------
    const suppressions = [
      /^\/plan\b/,
      /^\/create-/,
      /\borion para\b/,
    ];
    for (const pattern of suppressions) {
      if (pattern.test(lower)) {
        process.stdout.write('{}');
        return;
      }
    }

    // Suppress if already in a project session
    if (process.env.ORION_SESSION_TYPE === 'project') {
      process.stdout.write('{}');
      return;
    }

    // ---------------------------------------------------------------
    // Negative patterns — developer intent, not project creation
    // ---------------------------------------------------------------
    const negativePatterns = [
      /\b(file|branch|pipeline|build|dependencies|backup|directory|folder|PR|pull request)\b.{0,20}\b(project|product)\b/i,
    ];
    for (const pattern of negativePatterns) {
      if (pattern.test(message)) {
        process.stdout.write('{}');
        return;
      }
    }

    // ---------------------------------------------------------------
    // HIGH confidence — 1 match = trigger
    // ---------------------------------------------------------------
    const highConfidenceProject = [
      /\b(I'm starting|I want to launch|let me plan|create a project for|new initiative|help me plan|I'm planning)\b/i,
      /\b(set up|create|build)\b(\s+\S+){0,5}\s+\b(project|initiative|venture|startup|business|product)\b/i,
    ];

    // ---------------------------------------------------------------
    // MEDIUM confidence — 3+ matches = trigger
    // ---------------------------------------------------------------
    const mediumSignals = [
      /\b(deadline|milestone|deliverable|timeline|stakeholder|launch date|mvp|roadmap)\b/i,
      /\b(goal|objective|outcome|target|kpi)\b/i,
      /\b(phase|stage|sprint|iteration)\b/i,
      /\b(by (next|this) (week|month|quarter))\b/i,
      /\b(plan|build|create|launch|ship|deliver)\b/i,
    ];

    // ---------------------------------------------------------------
    // AREA detection — ongoing responsibilities
    // ---------------------------------------------------------------
    const areaPatterns = [
      /\b(I manage|ongoing responsibility|recurring|every week I|I'm always doing)\b/i,
    ];

    let projectHigh = false;
    let mediumCount = 0;
    let areaHit = false;

    for (const pattern of highConfidenceProject) {
      if (pattern.test(message)) { projectHigh = true; break; }
    }
    for (const pattern of mediumSignals) {
      if (pattern.test(message)) mediumCount++;
    }
    for (const pattern of areaPatterns) {
      if (pattern.test(message)) { areaHit = true; break; }
    }

    // Project intent: 1 high-confidence OR 3+ medium signals
    if (projectHigh || mediumCount >= 3) {
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'UserPromptSubmit',
          additionalContext:
            'The user is describing a new initiative or project. MANDATORY two-step flow: ' +
            '(1) Create the project entity yourself via Bash("orion para create-entity --type project ' +
            '--kind <kind> --name \'...\' --json"), where <kind> is one of: software, writing, business, ' +
            'learning, creative, event, research, general. Choose the kind that best fits the user\'s ' +
            'description — it controls the CLAUDE.md template and spec-generator options. ' +
            '(2) Then IMMEDIATELY delegate to the planner agent via Task tool — pass the project name, ' +
            'slug, goal, and any deadlines/context. The planner will populate milestones, tasks, notes.md, ' +
            'and enrich CLAUDE.md. Never stop after step 1 — an entity without milestones is an empty folder, ' +
            'not a project.',
        },
      }));
      return;
    }

    // Area intent
    if (areaHit) {
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'UserPromptSubmit',
          additionalContext:
            'The user is describing an ongoing area of responsibility. Create a PARA area via ' +
            'Bash("orion para create-entity --type area --name \'...\' --json") with appropriate ' +
            'default structure.',
        },
      }));
      return;
    }

    process.stdout.write('{}');
  } catch {
    process.stdout.write('{}');
  }
});
