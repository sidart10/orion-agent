import { describe, expect, test, vi } from 'vitest'
import { createCanvasMcpServer } from '../../../../src-tauri/sidecar/canvas/canvas-tools.mjs'

function createMockDeps() {
  const tools: Array<{
    name: string
    description: string
    schema: { safeParse: (input: unknown) => { success: boolean } }
    handler: (input: Record<string, unknown>) => Promise<unknown>
  }> = []

  const mockTool = (
    name: string,
    description: string,
    schema: { safeParse: (input: unknown) => { success: boolean } },
    handler: (input: Record<string, unknown>) => Promise<unknown>,
  ) => {
    const toolDef = { name, description, schema, handler }
    tools.push(toolDef)
    return toolDef
  }

  return {
    tool: mockTool,
    createSdkMcpServer: (config: { name: string; version: string; tools: unknown[] }) => config,
    log: vi.fn(),
    tools,
  }
}

function getCanvasTool(deps: ReturnType<typeof createMockDeps>) {
  const canvasTool = deps.tools.find((tool) => tool.name === 'canvas')
  if (!canvasTool) throw new Error('canvas tool not found')
  return canvasTool
}

describe('HTML-only canvas tool contract', () => {
  test('exposes HTML and file actions without a widget-spec lane', () => {
    const deps = createMockDeps()
    createCanvasMcpServer(deps)
    const canvas = getCanvasTool(deps)

    expect(canvas.description).toContain('HTML')
    expect(canvas.description).not.toContain('render_widget')
    expect(canvas.description).not.toContain('WidgetSpec')
    expect(canvas.schema.safeParse({ action: 'html', html: '<main>Hello</main>' }).success).toBe(true)
    expect(canvas.schema.safeParse({ action: 'render_widget', spec: {} }).success).toBe(false)
  })

  test('dispatches an HTML artifact', async () => {
    const deps = createMockDeps()
    createCanvasMcpServer(deps)
    const result = await getCanvasTool(deps).handler({
      action: 'html',
      html: '<main>Hello</main>',
      title: 'Greeting',
    }) as { success?: boolean; action?: string; dispatched?: boolean }

    expect(result).toMatchObject({
      success: true,
      action: 'html_artifact',
      dispatched: true,
    })
  })

  test('rejects an empty HTML artifact', async () => {
    const deps = createMockDeps()
    createCanvasMcpServer(deps)
    const result = await getCanvasTool(deps).handler({ action: 'html' }) as {
      isError?: boolean
      content?: Array<{ text: string }>
    }

    expect(result.isError).toBe(true)
    expect(result.content?.[0]?.text).toContain('requires "html"')
  })
})
