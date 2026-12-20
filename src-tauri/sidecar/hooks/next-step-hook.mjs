#!/usr/bin/env node
/**
 * Next Step Hook — Stop (command)
 *
 * Evaluates Claude's last response and suggests actionable next steps.
 * Heuristic pattern matching only (no API calls) — must run within 10s.
 *
 * Input (stdin JSON): SDK Stop hook payload
 * Output (stdout): {"ok": true} or {"ok": false, "reason": "..."}
 */

let inputData = '';
process.stdin.setEncoding('utf-8');
process.stdin.on('data', chunk => { inputData += chunk; });
process.stdin.on('end', () => {
  try {
    const data = JSON.parse(inputData);

    // Loop guard — prevent infinite Stop → respond → Stop cycles.
    // The SDK sets stop_hook_active when Claude is responding to a Stop hook.
    if (data.stop_hook_active || data.stopHookActive) {
      process.stdout.write(JSON.stringify({ ok: true }));
      return;
    }

    const lastMessage = data.last_assistant_message || data.transcript_suffix || '';
    if (!lastMessage || lastMessage.length < 50) {
      process.stdout.write(JSON.stringify({ ok: true }));
      return;
    }

    const suggestion = detectNextStep(lastMessage);
    if (suggestion) {
      process.stdout.write(JSON.stringify({ ok: false, reason: suggestion }));
    } else {
      process.stdout.write(JSON.stringify({ ok: true }));
    }
  } catch {
    process.stdout.write(JSON.stringify({ ok: true }));
  }
});

/**
 * Detect whether a next step should be suggested based on the last response.
 * Pure heuristic — no I/O, no API calls.
 *
 * @param {string} text - Last assistant message
 * @returns {string|null} Suggestion text or null
 */
function detectNextStep(text) {
  const lower = text.toLowerCase();

  // Plan was created — offer to execute
  if (
    (lower.includes('implementation plan') || lower.includes('plan created') ||
     lower.includes('phases:') || lower.includes('## phase')) &&
    !lower.includes('executing') && !lower.includes('implemented')
  ) {
    return 'A plan was created. Offer to start executing it — invoke workflow-execute or begin the first phase.';
  }

  // Code was written — offer to test
  if (
    (lower.includes('created file') || lower.includes('wrote to') ||
     lower.includes('```typescript') || lower.includes('```python') ||
     lower.includes('```rust')) &&
    !lower.includes('test') && !lower.includes('passing')
  ) {
    return 'Code was written. Offer to run tests or review the changes.';
  }

  // Content was drafted — offer to post/send
  if (
    lower.includes('draft') && (lower.includes('email') || lower.includes('message') ||
     lower.includes('post') || lower.includes('linkedin') || lower.includes('tweet'))
  ) {
    return 'Content was drafted. Ask if the user wants to send or post it.';
  }

  // Task was completed — surface next task
  if (
    (lower.includes('task completed') || lower.includes('marked as completed') ||
     lower.includes('done with') || lower.includes('finished'))
  ) {
    return 'A task was completed. Check for the next queued task and surface it — run orion para list-tasks --status queued --json.';
  }

  // Research was done — offer to create plan
  if (
    (lower.includes('findings') || lower.includes('analysis complete') ||
     lower.includes('investigation') || lower.includes('research results'))
  ) {
    return 'Research or analysis was completed. Offer to create an action plan from the findings.';
  }

  return null;
}
