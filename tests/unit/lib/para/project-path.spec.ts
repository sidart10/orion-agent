/**
 * VAL-1A: getProjectDir back-compat convergence.
 *
 * `para_projects.path` is converging from the manifest FILE path
 * (legacy: `<dir>/_meta.yaml`) to the bundle DIRECTORY path (`<dir>`). The live
 * DB holds BOTH shapes during the transition, so `getProjectDir` is the single
 * convergence point: a dir-row, a legacy `_meta.yaml` file-row, and a future
 * `index.md` file-row must ALL resolve to the same bundle directory.
 */

import { describe, it, expect } from 'vitest'
import { getProjectDir, isAbsoluteProjectPath } from '@/lib/para/project-path'

describe('getProjectDir — dir/file back-compat', () => {
  const dir = '/Users/example/Orion/vaults/uid/Projects/my-slug'

  it('returns a directory path unchanged (dir-row, the convergence target)', () => {
    expect(getProjectDir(dir)).toBe(dir)
  })

  it('strips /_meta.yaml from a legacy file-row', () => {
    expect(getProjectDir(`${dir}/_meta.yaml`)).toBe(dir)
  })

  it('strips /index.md from a future file-row', () => {
    expect(getProjectDir(`${dir}/index.md`)).toBe(dir)
  })

  it('resolves dir-row and both file-row shapes to the SAME directory', () => {
    const fromDir = getProjectDir(dir)
    const fromMeta = getProjectDir(`${dir}/_meta.yaml`)
    const fromIndex = getProjectDir(`${dir}/index.md`)
    expect(fromDir).toBe(fromMeta)
    expect(fromMeta).toBe(fromIndex)
  })

  it('is idempotent — re-resolving a directory yields the same directory', () => {
    const once = getProjectDir(`${dir}/_meta.yaml`)
    const twice = getProjectDir(once)
    expect(twice).toBe(once)
    expect(twice).toBe(dir)
  })

  it('handles Windows backslash separators for both manifest names', () => {
    const winDir = 'C:\\Users\\sid\\Orion\\Projects\\my-slug'
    expect(getProjectDir(`${winDir}\\_meta.yaml`)).toBe(winDir)
    expect(getProjectDir(`${winDir}\\index.md`)).toBe(winDir)
    expect(getProjectDir(winDir)).toBe(winDir)
  })

  it('does NOT strip a non-manifest trailing segment (e.g. a folder literally named index)', () => {
    // Only the exact manifest filenames are stripped — a path ending in a
    // directory called "index" (no .md) is left intact.
    expect(getProjectDir(`${dir}/index`)).toBe(`${dir}/index`)
    expect(getProjectDir(`${dir}/notes.md`)).toBe(`${dir}/notes.md`)
  })

  it('works for legacy relative paths', () => {
    expect(getProjectDir('Orion/projects/website/_meta.yaml')).toBe('Orion/projects/website')
    expect(getProjectDir('Orion/projects/website')).toBe('Orion/projects/website')
  })

  it('isAbsoluteProjectPath still classifies vault-era vs legacy', () => {
    expect(isAbsoluteProjectPath(dir)).toBe(true)
    expect(isAbsoluteProjectPath('Orion/projects/website')).toBe(false)
  })
})
