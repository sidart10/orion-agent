import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '../../../..')

describe('HTML-only Canvas runtime', () => {
  it('does not ship json-render packages in either runtime', () => {
    const app = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
    }
    const sidecar = JSON.parse(
      readFileSync(resolve(root, 'src-tauri/sidecar/package.json'), 'utf8'),
    ) as { dependencies: Record<string, string> }

    expect(Object.keys(app.dependencies).filter((name) => name.startsWith('@json-render/'))).toEqual([])
    expect(Object.keys(sidecar.dependencies).filter((name) => name.startsWith('@json-render/'))).toEqual([])
  })

  it('does not generate or inject a widget component catalog', () => {
    const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>
    }
    const paraHook = readFileSync(
      resolve(root, 'src-tauri/sidecar/hooks/para-context-hook.mjs'),
      'utf8',
    )

    expect(pkg.scripts['generate:catalog']).toBeUndefined()
    expect(pkg.scripts.prebuild).not.toContain('generate:catalog')
    expect(paraHook).not.toContain("renderReminder('canvas-components'")
  })
})
