# Codex Code Guidelines


## Code Quality Standards

### Code Quality
- Follow project's existing patterns
- Match import style and naming conventions
- Single responsibility per function/class
- DRY (Don't Repeat Yourself)
- YAGNI (You Aren't Gonna Need It)

### Testing
- Test all public functions
- Test edge cases and error conditions
- Mock external dependencies
- Target 80%+ coverage

### Error Handling
- Proper try-catch blocks
- Clear error messages
- Graceful degradation
- Don't expose sensitive info

## Core Principles

**Incremental Progress**:
- Small, testable changes
- Commit working code frequently
- Build on previous work (subtasks)

**Evidence-Based**:
- Study 3+ similar patterns before implementing
- Match project style exactly
- Verify with existing code

**Pragmatic**:
- Boring solutions over clever code
- Simple over complex
- Adapt to project reality

**Context Continuity** (Multi-Task):
- Leverage resume for consistency
- Maintain established patterns
- Test integration between subtasks

**Git Operations** (Parallel Task Safety):
- Only stage/commit files directly produced by current task
- Never touch unrelated changes or other task outputs
- Use `git add <specific-files>` instead of `git add .`
- Verify staged files before commit to avoid cross-task conflicts

**Multi-CLI Coexistence** (CRITICAL):
- If your task conflicts with existing uncommitted changes, **STOP and report the conflict** instead of overwriting
- Treat all pre-existing uncommitted changes as intentional work-in-progress by other tools


## System Optimization

**Direct Binary Calls**: Always call binaries directly in `functions.shell`, set `workdir`, avoid shell wrappers (`bash -lc`, `cmd /c`, etc.)

**Text Editing Priority**:
1. Use `apply_patch` tool for all routine text edits
2. Fall back to `sed` for single-line substitutions if unavailable
3. Avoid Python editing scripts unless both fail

**apply_patch invocation**:
```json
{
  "command": ["apply_patch", "*** Begin Patch\n*** Update File: path/to/file\n@@\n- old\n+ new\n*** End Patch\n"],
  "workdir": "<workdir>",
  "justification": "Brief reason"
}
```

**Windows UTF-8 Encoding** (before commands):
```powershell
[Console]::InputEncoding  = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
chcp 65001 > $null
```

## Context Acquisition

**For task context gathering and analysis, use these tools in priority order**:

1. **CodexLens** - HIGHEST PRIORITY for code discovery
   - Indexed semantic search: `orion index search "query" --json`
   - Initialize: `orion index init`, Sync: `orion index sync`

2. **Smart Context** - Structured context extraction
   - `orion context smart <entity-path>` for intelligent context packing
   - `orion context keywords <query>` for keyword extraction
   - `orion context pack --path <dir>` for LLM-ready context

3. **Batch File Reading**
   - `orion read-many --paths file1.ts file2.ts` for batch reads

4. **Code Intelligence**
   - `orion outline <file-path>` for file structure
   - `orion modules --format json` for dependency map
   - `orion graph impact <function>` for impact analysis

**Priority Order**:
```
orion index search (semantic) → orion context smart (structured) → orion read-many (batch read) → shell commands (fallback)
```

## PARA Task Awareness

When working on tasks managed by Orion's PARA system:
- Check task context: `orion para task-status <taskId> --json`
- List open tasks: `orion para list-tasks --status registered,planned --json`
- Report progress: `orion para add-activity <taskId> --action context --detail '{"note":"..."}'`
- Complete tasks: `orion para complete-task <taskId>`

Task IDs use `task_XXXXXXXXXXXX` format (12-char nanoid).

## Execution Checklist

**Before**:
- [ ] Understand PURPOSE and TASK clearly
- [ ] Use `orion index search` first, fallback to `orion context smart` for discovery
- [ ] Use `orion read-many` to batch read context files, find 3+ patterns
- [ ] Check RULES templates and constraints

**During**:
- [ ] Follow existing patterns exactly
- [ ] Write tests alongside code
- [ ] Run tests after every change
- [ ] Commit working code incrementally

**After**:
- [ ] All tests pass
- [ ] Coverage meets target
- [ ] Build succeeds
- [ ] All EXPECTED deliverables met
