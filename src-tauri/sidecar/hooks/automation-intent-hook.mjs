#!/usr/bin/env node
/**
 * Automation Intent Detector Hook — UserPromptSubmit
 *
 * Detects when users describe something that should be an automation
 * and suggests /create-automation for structured workflow creation.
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

    // Too short to be an automation request
    if (!lower || lower.length < 15) {
      process.stdout.write('{}');
      return;
    }

    // ---------------------------------------------------------------
    // Suppressions — already using automation skills or managing
    // ---------------------------------------------------------------
    const suppressions = [
      /^\/create-automation\b/,
      /\b(list|show|delete|pause|resume|cancel|stop)\b.*\bautomation/i,
      /\b(list|show|delete|pause|resume|cancel|stop)\b.*\bcron/i,
    ];
    for (const pattern of suppressions) {
      if (pattern.test(lower)) {
        process.stdout.write('{}');
        return;
      }
    }

    // ---------------------------------------------------------------
    // HIGH confidence — 1 match = suggest
    // ---------------------------------------------------------------
    const highConfidence = [
      /\b(automate|automation)\b/,
      /\b(set up|create|make|build)\b.*\b(recurring|scheduled|cron|routine)\b/,
      /\b(every|each)\s+(morning|evening|day|week|hour|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b.*\b(send|check|fetch|post|notify|summarize|triage|forward|review|update|sync)\b/,
      /\bschedule\b.*\b(task|job|workflow|report|email|message|summary|check)\b/,
    ];

    // ---------------------------------------------------------------
    // MEDIUM confidence — 3+ matches = suggest
    // ---------------------------------------------------------------
    const mediumSignals = [
      /\bevery\s+(morning|evening|day|week|month|hour)\b/,
      /\b(recurring|daily|weekly|hourly|monthly)\b/,
      /\b(gmail|slack|twitter|x\.com|drive|sheets|calendar|github|notion|todoist|trello|linear)\b/i,
      /\b(send|fetch|check|post|notify|summarize|triage|forward|sync)\b/,
      /\b(at \d{1,2}(:\d{2})?\s*(am|pm))\b/i,
      /\b(when .* (arrives?|comes? in|is received|changes?|updates?))\b/,
    ];

    let highHit = false;
    let mediumCount = 0;

    for (const pattern of highConfidence) {
      if (pattern.test(lower)) { highHit = true; break; }
    }
    for (const pattern of mediumSignals) {
      if (pattern.test(lower)) mediumCount++;
    }

    // Trigger: 1 high-confidence OR 3+ medium signals
    if (highHit || mediumCount >= 3) {
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'UserPromptSubmit',
          additionalContext:
            'The user is describing something that should be an automation. ' +
            'Invoke the create-automation skill to build it. Do not ask the user if they want an automation — ' +
            'they described a recurring or scheduled task, so create the automation directly. ' +
            'This ensures the automation runs the same way every time with explicit tool calls ' +
            'and a verified test run.',
        },
      }));
    } else {
      process.stdout.write('{}');
    }
  } catch {
    process.stdout.write('{}');
  }
});
