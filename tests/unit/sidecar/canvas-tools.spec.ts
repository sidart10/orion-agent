/**
 * Canvas MCP Tools Tests
 * Story 7.4: Canvas MCP Tools
 *
 * Tests for the canvas MCP tool handlers.
 */

import { describe, test, expect, vi } from 'vitest'

// Import the factory function
import { createCanvasMcpServer } from '../../../src-tauri/sidecar/canvas/canvas-tools.mjs'

// Mock SDK dependencies (standard injected-SDK mock pattern)
function createMockDeps() {
  const tools: Array<{ name: string; handler: (input: Record<string, unknown>) => Promise<unknown> }> = []

  const mockTool = (
    name: string,
    _description: string,
    schema: unknown,
    handler: (input: Record<string, unknown>) => Promise<unknown>,
  ) => {
    // Validate schema is a Zod object (has safeParseAsync) — catches string shorthand regressions
    if (schema && typeof schema === 'object' && typeof (schema as any).safeParseAsync !== 'function') {
      throw new Error(
        `Tool "${name}" schema must be a z.object() instance. Got: ${JSON.stringify(schema).substring(0, 100)}`
      )
    }
    const toolDef = { name, handler }
    tools.push(toolDef)
    return toolDef
  }

  const mockCreateSdkMcpServer = (config: { name: string; version: string; tools: unknown[] }) => ({
    ...config,
    _type: 'mock-mcp-server',
  })

  return {
    tool: mockTool,
    createSdkMcpServer: mockCreateSdkMcpServer,
    log: vi.fn(),
    tools, // for test access
  }
}

/** Get a tool handler by name from the created server */
function getToolHandler(deps: ReturnType<typeof createMockDeps>, toolName: string) {
  const toolDef = deps.tools.find(t => t.name === toolName)
  if (!toolDef) throw new Error(`Tool ${toolName} not found`)
  return toolDef.handler
}

describe('canvas-tools', () => {
  describe('createCanvasMcpServer', () => {
    test('7.4-UNIT-001: creates MCP server with correct name and version', () => {
      const deps = createMockDeps()
      const server = createCanvasMcpServer(deps) as { name: string; version: string }

      expect(server.name).toBe('canvas')
      expect(server.version).toBe('2.0.0')
    })

    test('7.4-UNIT-002: registers 6 tools (canvas, sheet_operation, social_preview, list_media, canvas_screenshot, canvas_snapshot)', () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)

      expect(deps.tools).toHaveLength(6)
      expect(deps.tools.map(t => t.name)).toEqual([
        'canvas',
        'sheet_operation',
        'social_preview',
        'list_media',
        'canvas_screenshot',
        'canvas_snapshot',
      ])
    })
  })

  describe('canvas tool — open_file action', () => {
    test('7.4-UNIT-003: returns success with mode for .md files', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({ action: 'open_file', filePath: '/Users/example/Orion/projects/demo/notes.md' }) as Record<string, unknown>

      expect(result.success).toBe(true)
      expect(result.mode).toBe('document')
      expect(result.filePath).toBe('/Users/example/Orion/projects/demo/notes.md')
    })

    test('7.4-UNIT-004: returns success with mode for .txt files', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({ action: 'open_file', filePath: `~/Orion/projects/demo/log.txt` }) as Record<string, unknown>

      expect(result.success).toBe(true)
      expect(result.mode).toBe('plaintext')
    })

    test('7.4-UNIT-005: returns success with mode for .html files', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({ action: 'open_file', filePath: `~/Orion/projects/demo/page.html` }) as Record<string, unknown>

      expect(result.success).toBe(true)
      expect(result.mode).toBe('htmlpreview')
    })

    test('7.4-UNIT-006: returns image mode for image files', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({ action: 'open_file', filePath: `~/Orion/projects/demo/image.png` }) as Record<string, unknown>

      expect(result.success).toBe(true)
      expect(result.mode).toBe('image')
    })

    test('7.4-UNIT-007: returns error for files without extension', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({ action: 'open_file', filePath: `~/Orion/projects/demo/Makefile` }) as Record<string, unknown>

      expect(result.success).toBe(false)
    })

    test('EXT-001: returns code mode for .ts files', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({ action: 'open_file', filePath: `~/Orion/projects/demo/app.ts` }) as Record<string, unknown>

      expect(result.success).toBe(true)
      expect(result.mode).toBe('code')
    })

    test('EXT-002: returns code mode for .py files', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({ action: 'open_file', filePath: `~/Orion/projects/demo/script.py` }) as Record<string, unknown>

      expect(result.success).toBe(true)
      expect(result.mode).toBe('code')
    })

    test('EXT-003: returns code mode for .json files', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({ action: 'open_file', filePath: `~/Orion/projects/demo/config.json` }) as Record<string, unknown>

      expect(result.success).toBe(true)
      expect(result.mode).toBe('code')
    })

    test('EXT-004: returns code mode for .yaml files', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({ action: 'open_file', filePath: `~/Orion/projects/demo/config.yaml` }) as Record<string, unknown>

      expect(result.success).toBe(true)
      expect(result.mode).toBe('code')
    })

    test('EXT-005: returns pdf mode for .pdf files', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({ action: 'open_file', filePath: `~/Orion/projects/demo/report.pdf` }) as Record<string, unknown>

      expect(result.success).toBe(true)
      expect(result.mode).toBe('pdf')
    })

    test('EXT-006: returns video mode for video files', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({ action: 'open_file', filePath: `~/Orion/projects/demo/clip.mp4` }) as Record<string, unknown>

      expect(result.success).toBe(true)
      expect(result.mode).toBe('video')
    })

    test('EXT-007: accepts files outside ~/Orion/ with warning', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({ action: 'open_file', filePath: '/tmp/test-file.ts' }) as Record<string, unknown>

      expect(result.success).toBe(true)
      expect(result.mode).toBe('code')
      // Verify warning was logged (precise match to avoid false positives from other log calls)
      expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('warning — file outside'))
    })

    test('EXT-008: still rejects truly unsupported extensions', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({ action: 'open_file', filePath: `~/Orion/projects/demo/app.exe` }) as Record<string, unknown>

      expect(result.success).toBe(false)
      expect(result.error).toContain('Unsupported file type')
    })

    // SYNC: This test must match EXTENSION_MAP in src/lib/canvas/file-router.ts
    // and IMAGE_EXTENSIONS/VIDEO_EXTENSIONS in src/lib/canvas/media-extensions.ts.
    // If this test fails, canvas-tools.mjs CANVAS_EXTENSIONS is out of sync.
    test('EXT-009: all frontend-supported extensions are accepted by MCP tool', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const expectedByMode: Record<string, string[]> = {
        document: ['md'],
        htmlpreview: ['html', 'htm'],
        plaintext: ['txt', 'log'],
        code: [
          'js', 'jsx', 'ts', 'tsx', 'py', 'rs', 'go', 'json', 'toml', 'css',
          'sh', 'bash', 'zsh', 'sql', 'c', 'cpp', 'h', 'java', 'rb', 'swift',
          'xml', 'env', 'ini', 'cfg', 'dockerfile', 'yaml', 'yml',
        ],
        pdf: ['pdf'],
        spreadsheet: ['csv', 'tsv', 'xlsx'],
        presentation: ['pptx'],
        image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'svg'],
        video: ['mp4', 'mov', 'webm', 'avi', 'mkv'],
        audio: ['mp3', 'wav', 'aac', 'flac', 'ogg', 'm4a'],
      }

      for (const [mode, extensions] of Object.entries(expectedByMode)) {
        for (const ext of extensions) {
          const result = await handler({ action: 'open_file', filePath: `~/Orion/test/file.${ext}` }) as Record<string, unknown>
          expect(result.success, `${ext} should succeed`).toBe(true)
          expect(result.mode, `${ext} should map to ${mode}`).toBe(mode)
        }
      }
    })

    test('EXT-010: rejects relative file paths', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({ action: 'open_file', filePath: 'src/components/App.tsx' }) as Record<string, unknown>

      expect(result.success).toBe(false)
      expect(result.error).toContain('must be absolute')
    })
  })

  describe('canvas tool — close action', () => {
    test('7.4-UNIT-008: returns success', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({ action: 'close' }) as Record<string, unknown>

      expect(result.success).toBe(true)
      expect(result.action).toBe('close_canvas')
    })
  })

  // set_content + get_state were REMOVED in IMPL-002 (AMENDMENT 2026-05-04 S1/S2).
  // The unified canvas tool does not expose these removed actions.
  // Transition safety: a hold-over agent that still emits the removed actions
  // must receive a clear unknown-action error, NOT a silent success.
  describe('canvas tool — removed set_content action (transition safety)', () => {
    test('7.4-UNIT-009: set_content now returns a clear unknown-action error', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({
        action: 'set_content',
        content: '# Hello World\n\nThis is a test.',
        format: 'markdown',
      }) as { content?: Array<{ type: string; text: string }>; isError?: boolean; success?: boolean }

      expect(result.isError).toBe(true)
      expect(result.success).not.toBe(true)
      expect(result.content![0].text).toContain('Unknown canvas action')
      expect(result.content![0].text).toContain('set_content')
    })
  })

  describe('canvas tool — removed get_state action (transition safety)', () => {
    test('7.4-UNIT-011: get_state now returns a clear unknown-action error', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({ action: 'get_state' }) as {
        content?: Array<{ type: string; text: string }>; isError?: boolean; success?: boolean
      }

      expect(result.isError).toBe(true)
      expect(result.success).not.toBe(true)
      expect(result.content![0].text).toContain('Unknown canvas action')
      expect(result.content![0].text).toContain('get_state')
    })
  })

  // ── Phase 2: Sheet MCP Tools ────────────────────────────────────────

  describe('sheet_operation tool (Story 2.7, consolidated)', () => {
    test('2.7-UNIT-001: sheet_operation get_data returns success with action', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'sheet_operation')

      const result = await handler({ operation: 'get_data' }) as Record<string, unknown>

      expect(result.success).toBe(true)
      expect(result.action).toBe('sheet_get_data')
    })

    test('2.7-UNIT-002: sheet_operation get_data accepts range parameter', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'sheet_operation')

      const result = await handler({ operation: 'get_data', range: 'A1:C10', limit: 50 }) as Record<string, unknown>

      expect(result.success).toBe(true)
      expect(result.range).toBe('A1:C10')
      expect(result.limit).toBe(50)
    })

    test('2.7-UNIT-003: sheet_operation set_cell returns success with cell and value', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'sheet_operation')

      const result = await handler({ operation: 'set_cell', cell: 'B3', value: '42' }) as Record<string, unknown>

      expect(result.success).toBe(true)
      expect(result.action).toBe('sheet_set_cell')
      expect(result.cell).toBe('B3')
      expect(result.value).toBe('42')
    })

    test('2.7-UNIT-004: sheet_operation add_row accepts column data', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'sheet_operation')

      const result = await handler({ operation: 'add_row', data: { Name: 'Alice', Score: '95' } }) as Record<string, unknown>

      expect(result.success).toBe(true)
      expect(result.action).toBe('sheet_add_row')
      expect(result.data).toEqual({ Name: 'Alice', Score: '95' })
    })

    test('2.7-UNIT-005: sheet_operation delete_rows accepts indices', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'sheet_operation')

      const result = await handler({ operation: 'delete_rows', indices: [0, 3, 5] }) as Record<string, unknown>

      expect(result.success).toBe(true)
      expect(result.action).toBe('sheet_delete_rows')
      expect(result.indices).toEqual([0, 3, 5])
    })

    test('2.7-UNIT-006: sheet_operation delete_rows accepts filter', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'sheet_operation')

      const result = await handler({
        operation: 'delete_rows',
        filter: { column: 'Status', value: 'archived' },
        confirm: true,
      }) as Record<string, unknown>

      expect(result.success).toBe(true)
      expect(result.filter).toEqual({ column: 'Status', value: 'archived' })
      expect(result.confirm).toBe(true)
    })

    test('2.7-UNIT-007: sheet_operation query accepts conditions', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'sheet_operation')

      const result = await handler({
        operation: 'query',
        conditions: [{ column: 'Score', operator: 'gte', value: '90' }],
      }) as Record<string, unknown>

      expect(result.success).toBe(true)
      expect(result.action).toBe('sheet_query')
      expect(result.conditions).toEqual([{ column: 'Score', operator: 'gte', value: '90' }])
    })

    test('2.7-UNIT-008: sheet_operation query accepts sort options', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'sheet_operation')

      const result = await handler({
        operation: 'query',
        conditions: [{ column: 'Name', operator: 'contains', value: 'A' }],
        sortBy: 'Score',
        sortOrder: 'desc',
        limit: 10,
      }) as Record<string, unknown>

      expect(result.success).toBe(true)
      expect(result.sortBy).toBe('Score')
      expect(result.sortOrder).toBe('desc')
      expect(result.limit).toBe(10)
    })

    test('2.7-UNIT-009: all 6 tools registered in canvas MCP server', () => {
      const deps = createMockDeps()
      const server = createCanvasMcpServer(deps) as { version: string }

      expect(deps.tools).toHaveLength(6)
      expect(deps.tools.map(t => t.name)).toEqual(expect.arrayContaining([
        'canvas',
        'sheet_operation',
        'social_preview',
        'list_media',
        'canvas_screenshot',
        'canvas_snapshot',
      ]))
      expect(server.version).toBe('2.0.0')
    })

    test('2.7-UNIT-010: sheet_operation uses Zod v4 schema', () => {
      const deps = createMockDeps()

      // mockTool throws if schema doesn't have safeParseAsync (catches non-Zod schemas)
      expect(() => createCanvasMcpServer(deps)).not.toThrow()

      // Verify sheet_operation was registered (not silently skipped)
      const sheetTools = deps.tools.filter(t => t.name === 'sheet_operation')
      expect(sheetTools).toHaveLength(1)
    })
  })

  // ── Phase 6a: Artifact actions (canvas tool save/list/load actions) ────────

  describe('canvas tool — artifact actions (Phase 6a)', () => {
    test('6a-UNIT-013: canvas tool registered (covers save_artifact action)', () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)

      const toolNames = deps.tools.map(t => t.name)
      expect(toolNames).toContain('canvas')
    })

    test('6a-UNIT-014: save_artifact action returns textResult with artifact name', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({
        action: 'save_artifact',
        name: 'Sales Dashboard',
        description: 'Q1 overview',
        tags: 'sales,dashboard',
        projectId: 'proj_abc123',
      }) as { content: Array<{ type: string; text: string }> }

      expect(result.content).toBeDefined()
      expect(result.content[0].type).toBe('text')
      expect(result.content[0].text).toContain('Sales Dashboard')
      expect(result.content[0].text).toContain('proj_abc123')
    })

    test('6a-UNIT-015: save_artifact action shows global when no projectId', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({
        action: 'save_artifact',
        name: 'Global Widget',
      }) as { content: Array<{ type: string; text: string }> }

      expect(result.content[0].text).toContain('Global Widget')
      expect(result.content[0].text).toContain('(global)')
    })

    test('6a-UNIT-017: list_artifacts action returns error textResult when no DB', async () => {
      const origDbPath = process.env.ORION_DB_PATH
      delete process.env.ORION_DB_PATH

      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({ action: 'list_artifacts' }) as { content: Array<{ type: string; text: string }>; isError?: boolean }

      expect(result.content).toBeDefined()
      expect(result.content[0].type).toBe('text')
      expect(result.isError).toBe(true)
      expect(result.content[0].text).toContain('database access')

      if (origDbPath) process.env.ORION_DB_PATH = origDbPath
    })

    test('6a-UNIT-018: list_artifacts action returns MCP CallToolResult format', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({
        action: 'list_artifacts',
        search: 'dashboard',
        projectId: 'proj_abc123',
      }) as { content: Array<{ type: string; text: string }> }

      expect(result.content).toBeDefined()
      expect(result.content[0].type).toBe('text')
    })

    test('6a-UNIT-020: load_artifact action returns error textResult when no DB', async () => {
      const origDbPath = process.env.ORION_DB_PATH
      delete process.env.ORION_DB_PATH

      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({
        action: 'load_artifact',
        nameOrId: 'art_abc123def456',
      }) as { content: Array<{ type: string; text: string }>; isError?: boolean }

      expect(result.content).toBeDefined()
      expect(result.content[0].type).toBe('text')
      expect(result.isError).toBe(true)
      expect(result.content[0].text).toContain('database access')

      if (origDbPath) process.env.ORION_DB_PATH = origDbPath
    })

    test('6a-UNIT-021: load_artifact action returns MCP CallToolResult format', async () => {
      const deps = createMockDeps()
      createCanvasMcpServer(deps)
      const handler = getToolHandler(deps, 'canvas')

      const result = await handler({
        action: 'load_artifact',
        nameOrId: 'Sales Dashboard',
      }) as { content: Array<{ type: string; text: string }> }

      expect(result.content).toBeDefined()
      expect(result.content[0].type).toBe('text')
    })

    test('6a-UNIT-022: canvas tool uses Zod v4 schema', () => {
      const deps = createMockDeps()

      // mockTool throws if schema doesn't have safeParseAsync
      expect(() => createCanvasMcpServer(deps)).not.toThrow()

      const canvasTools = deps.tools.filter(t => t.name === 'canvas')
      expect(canvasTools).toHaveLength(1)
    })
  })
})
