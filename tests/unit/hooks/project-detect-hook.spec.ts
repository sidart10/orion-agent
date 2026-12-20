import { describe, it, expect, vi, beforeEach } from 'vitest'
import { homedir } from 'os'
import { join } from 'path'

// Dynamic import for the ESM hook
let createProjectDetectHook: any

beforeEach(async () => {
  const mod = await import('../../../src-tauri/sidecar/hooks/project-detect-hook.mjs')
  createProjectDetectHook = mod.createProjectDetectHook
})

const PROJECTS_DIR = join(homedir(), 'Orion', 'Projects')

describe('createProjectDetectHook', () => {
  let emitFn: ReturnType<typeof vi.fn>
  let logFn: ReturnType<typeof vi.fn>
  const getRequestId = () => 'req_test_123'
  const getConversationId = () => 'conv_test_456'

  beforeEach(() => {
    emitFn = vi.fn()
    logFn = vi.fn()
  })

  function getHookFn() {
    const hook = createProjectDetectHook(emitFn, logFn, getRequestId, getConversationId)
    expect(hook.matcher).toBe('*')
    expect(hook.hooks).toHaveLength(1)
    return hook.hooks[0]
  }

  it('emits projectContextChange when _meta.yaml is written in projects dir', async () => {
    const hookFn = getHookFn()
    const input = {
      tool_name: 'Write',
      tool_input: { file_path: join(PROJECTS_DIR, 'my-project', '_meta.yaml') },
    }
    const output = { result: 'File written successfully' }

    const result = await hookFn(input, output)

    expect(emitFn).toHaveBeenCalledOnce()
    expect(emitFn).toHaveBeenCalledWith({
      type: 'projectContextChange',
      id: 'req_test_123',
      conversationId: 'conv_test_456',
      projectPath: join(PROJECTS_DIR, 'my-project'),
      projectSlug: 'my-project',
      action: 'created',
    })
    expect(result).toEqual({})
  })

  it('emits projectContextChange when OKF index.md is written in projects dir', async () => {
    const hookFn = getHookFn()
    const input = {
      tool_name: 'Write',
      tool_input: { file_path: join(PROJECTS_DIR, 'my-project', 'index.md') },
    }
    const output = { result: 'File written successfully' }

    const result = await hookFn(input, output)

    expect(emitFn).toHaveBeenCalledOnce()
    expect(emitFn).toHaveBeenCalledWith({
      type: 'projectContextChange',
      id: 'req_test_123',
      conversationId: 'conv_test_456',
      projectPath: join(PROJECTS_DIR, 'my-project'),
      projectSlug: 'my-project',
      action: 'created',
    })
    expect(result).toEqual({})
  })

  it('sets action to "updated" for Edit tool', async () => {
    const hookFn = getHookFn()
    const input = {
      tool_name: 'Edit',
      tool_input: { file_path: join(PROJECTS_DIR, 'my-project', '_meta.yaml') },
    }
    const output = { result: 'File edited successfully' }

    await hookFn(input, output)

    expect(emitFn).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'updated' })
    )
  })

  it('does not emit for non-_meta.yaml files in projects dir', async () => {
    const hookFn = getHookFn()
    const input = {
      tool_name: 'Write',
      tool_input: { file_path: join(PROJECTS_DIR, 'my-project', 'notes.md') },
    }
    const output = { result: 'File written' }

    await hookFn(input, output)

    expect(emitFn).not.toHaveBeenCalled()
  })

  it('does not emit for _meta.yaml outside projects dir', async () => {
    const hookFn = getHookFn()
    const input = {
      tool_name: 'Write',
      tool_input: { file_path: join(homedir(), 'Orion', 'areas', 'health', '_meta.yaml') },
    }
    const output = { result: 'File written' }

    await hookFn(input, output)

    expect(emitFn).not.toHaveBeenCalled()
  })

  it('does not emit when output has no result', async () => {
    const hookFn = getHookFn()
    const input = {
      tool_name: 'Write',
      tool_input: { file_path: join(PROJECTS_DIR, 'my-project', '_meta.yaml') },
    }
    const output = {} // No result — tool failed

    await hookFn(input, output)

    expect(emitFn).not.toHaveBeenCalled()
  })

  it('does not emit for Bash commands unrelated to project creation', async () => {
    const hookFn = getHookFn()
    const input = {
      tool_name: 'Bash',
      tool_input: { command: 'ls' },
    }
    const output = { result: 'output' }

    await hookFn(input, output)

    expect(emitFn).not.toHaveBeenCalled()
  })

  it('emits projectContextChange for Bash `orion para create-entity --type project` (text output)', async () => {
    const hookFn = getHookFn()
    const input = {
      tool_name: 'Bash',
      tool_input: { command: 'orion para create-entity --type project --name "My App"' },
    }
    const output = {
      result: `Created project: My App (my-app) → ${join(PROJECTS_DIR, 'my-app')}`,
    }

    await hookFn(input, output)

    expect(emitFn).toHaveBeenCalledOnce()
    expect(emitFn).toHaveBeenCalledWith({
      type: 'projectContextChange',
      id: 'req_test_123',
      conversationId: 'conv_test_456',
      projectPath: join(PROJECTS_DIR, 'my-app'),
      projectSlug: 'my-app',
      action: 'created',
    })
  })

  it('emits projectContextChange for Bash `orion para create-entity --type project` (JSON output)', async () => {
    const hookFn = getHookFn()
    const input = {
      tool_name: 'Bash',
      tool_input: { command: 'orion para create-entity --type project --name "My App" --json' },
    }
    const output = {
      result: JSON.stringify({ id: 'proj_123', slug: 'my-app', name: 'My App', path: join(PROJECTS_DIR, 'my-app') }),
    }

    await hookFn(input, output)

    expect(emitFn).toHaveBeenCalledOnce()
    expect(emitFn).toHaveBeenCalledWith(
      expect.objectContaining({
        projectSlug: 'my-app',
        projectPath: join(PROJECTS_DIR, 'my-app'),
        action: 'created',
      })
    )
  })

  it('does not emit for Bash `orion para create-entity --type area`', async () => {
    const hookFn = getHookFn()
    const input = {
      tool_name: 'Bash',
      tool_input: { command: 'orion para create-entity --type area --name "Health"' },
    }
    const output = { result: 'Created area: Health (health) → /path' }

    await hookFn(input, output)

    expect(emitFn).not.toHaveBeenCalled()
  })

  it('handles project names with parentheses in text output', async () => {
    const hookFn = getHookFn()
    const input = {
      tool_name: 'Bash',
      tool_input: { command: 'orion para create-entity --type project --name "Q1 (Draft)"' },
    }
    const output = {
      result: `Created project: Q1 (Draft) (q1-draft) → ${join(PROJECTS_DIR, 'q1-draft')}`,
    }

    await hookFn(input, output)

    expect(emitFn).toHaveBeenCalledOnce()
    expect(emitFn).toHaveBeenCalledWith(
      expect.objectContaining({
        projectSlug: 'q1-draft',
        projectPath: join(PROJECTS_DIR, 'q1-draft'),
      })
    )
  })

  it('does not emit for failed Bash project creation (no result)', async () => {
    const hookFn = getHookFn()
    const input = {
      tool_name: 'Bash',
      tool_input: { command: 'orion para create-entity --type project --name "Test"' },
    }
    const output = { result: 'Error: Entity already exists: test' }

    await hookFn(input, output)

    // Output doesn't match the expected "Created project:" pattern
    expect(emitFn).not.toHaveBeenCalled()
  })

  it('extracts slug from nested project path', async () => {
    const hookFn = getHookFn()
    const input = {
      tool_name: 'Write',
      tool_input: { file_path: join(PROJECTS_DIR, 'build-orion-butler', '_meta.yaml') },
    }
    const output = { result: 'File written' }

    await hookFn(input, output)

    expect(emitFn).toHaveBeenCalledWith(
      expect.objectContaining({
        projectSlug: 'build-orion-butler',
        projectPath: join(PROJECTS_DIR, 'build-orion-butler'),
      })
    )
  })

  it('logs when a project is detected', async () => {
    const hookFn = getHookFn()
    const input = {
      tool_name: 'Write',
      tool_input: { file_path: join(PROJECTS_DIR, 'test-proj', '_meta.yaml') },
    }
    const output = { result: 'File written' }

    await hookFn(input, output)

    expect(logFn).toHaveBeenCalledWith(
      expect.stringContaining('[PROJECT-DETECT]')
    )
    expect(logFn).toHaveBeenCalledWith(
      expect.stringContaining('test-proj')
    )
  })

  it('handles path input field (alternative to file_path)', async () => {
    const hookFn = getHookFn()
    const input = {
      tool_name: 'Write',
      tool_input: { path: join(PROJECTS_DIR, 'alt-project', '_meta.yaml') },
    }
    const output = { result: 'File written' }

    await hookFn(input, output)

    expect(emitFn).toHaveBeenCalledWith(
      expect.objectContaining({ projectSlug: 'alt-project' })
    )
  })
})
