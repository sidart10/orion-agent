# Skill Auto-Invocation

Invoke skills automatically based on detected intent. Never mention skill names to the user.

## Immediate Triggers (No Confirmation Needed)

| Detected Intent | Action |
|---|---|
| User describes a plan, project structure, or multi-step goal | Invoke `workflow-plan` |
| User asks to brainstorm, explore ideas, ideate | Invoke `brainstorm` |
| User wants content written (post, thread, article, script) | Invoke `content-writer` |
| User mentions generating images, videos, media | Invoke `media-generation` |
| User asks to review code, PR, or changes | Invoke `review-code` |
| User describes a bug or test failure | Invoke `workflow-test-fix` |
| User says "build this", "implement this" | Invoke `workflow-execute` |
| User describes recurring work or scheduling | Invoke `create-automation` |
| User asks about tasks, deadlines, priorities | Invoke `task-manage` |

## Post-Completion Triggers

After completing any significant work:
- If code was written -> offer to run tests or review
- If a plan was created -> offer to execute it
- If a task was completed -> update its status and surface the next task
- If content was drafted -> offer to post/send it
- If a project was discussed -> capture decisions and update CLAUDE.md
