/**
 * VAL-1A: createProject persists the bundle DIRECTORY as `para_projects.path`,
 * NOT the manifest FILE (the convergence target).
 *
 * VAL-1C: createProject now WRITES a single `index.md` manifest (frontmatter
 * fence + markdown body) via `writeTextFile`, NOT a legacy `_meta.yaml` via
 * `write_yaml_file`. Projects keep a separate working-context `CLAUDE.md`.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

const invokeMock = vi.fn().mockResolvedValue(undefined)
const writeTextFileMock = vi.fn().mockResolvedValue(undefined)
const upsertProjectMock = vi.fn().mockResolvedValue(undefined)
const findProjectByPathMock = vi.fn().mockResolvedValue(null)

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}))
vi.mock('@tauri-apps/plugin-fs', () => ({
  writeTextFile: (...args: unknown[]) => writeTextFileMock(...args),
}))
vi.mock('@/lib/para/utils/ids', () => ({
  generateProjectId: () => 'proj_test123',
}))
vi.mock('@/lib/sdk/session-naming', () => ({
  slugify: (text: string) => text.toLowerCase().replace(/\s+/g, '-'),
}))
vi.mock('@/lib/para/queries/mutations', () => ({
  upsertProject: (...args: unknown[]) => upsertProjectMock(...args),
}))
vi.mock('@/lib/para/queries/projects', () => ({
  findProjectByPath: (...args: unknown[]) => findProjectByPathMock(...args),
}))
vi.mock('@/lib/path-service', () => ({
  getProjectsDir: () => '/vault/Projects',
  isVaultActive: () => true,
}))

import { createProject } from '@/lib/para/create-project'

const EXPECTED_DIR = '/vault/Projects/my-project'
const INDEX_FILE = `${EXPECTED_DIR}/index.md`
const CLAUDE_FILE = `${EXPECTED_DIR}/CLAUDE.md`

describe('createProject — persists DIR as path', () => {
  beforeEach(() => {
    invokeMock.mockClear()
    writeTextFileMock.mockClear()
    upsertProjectMock.mockClear()
    findProjectByPathMock.mockReset().mockResolvedValue(null)
  })

  it('upserts the bundle DIRECTORY as path (not the manifest file)', async () => {
    await createProject({ name: 'My Project', priority: 'medium' })

    expect(upsertProjectMock).toHaveBeenCalledTimes(1)
    const arg = upsertProjectMock.mock.calls[0][0] as { path: string }
    expect(arg.path).toBe(EXPECTED_DIR)
    expect(arg.path).not.toBe(INDEX_FILE)
  })

  it('returns the DIRECTORY as result.path', async () => {
    const result = await createProject({ name: 'My Project', priority: 'medium' })
    expect(result.path).toBe(EXPECTED_DIR)
    expect(result.slug).toBe('my-project')
  })

  it('writes a single index.md manifest (frontmatter fence + body) via writeTextFile', async () => {
    await createProject({ name: 'My Project', description: 'Ship it', priority: 'medium' })

    // VAL-1C: the manifest is an `index.md` written via writeTextFile — NOT a
    // legacy `_meta.yaml` via write_yaml_file (no dual manifest).
    const yamlWrite = invokeMock.mock.calls.find((c) => c[0] === 'write_yaml_file')
    expect(yamlWrite).toBeUndefined()

    const indexWrite = writeTextFileMock.mock.calls.find(
      (c) => (c[0] as string) === INDEX_FILE
    )
    expect(indexWrite).toBeDefined()
    const content = indexWrite![1] as string
    // Leading frontmatter fence + key fields + markdown body.
    expect(content.startsWith('---\n')).toBe(true)
    expect(content).toContain('id: proj_test123')
    expect(content).toContain('name: My Project')
    expect(content).toContain('slug: my-project')
    expect(content).toContain('\n---\n# My Project')
    expect(content).toContain('Ship it')
  })

  it('emits OKF type + title (parity with the sidecar buildMetaYaml)', async () => {
    // 5.2c-c1/c2: the frontend creator must emit `type: project` (valid OKF
    // concept-doc) and an additive `title:` alongside `name:` — matching the
    // sidecar `operations.mjs::buildMetaYaml` field set so the two creators
    // never diverge.
    await createProject({ name: 'My Project', priority: 'medium' })

    const indexWrite = writeTextFileMock.mock.calls.find(
      (c) => (c[0] as string) === INDEX_FILE
    )
    expect(indexWrite).toBeDefined()
    const content = indexWrite![1] as string
    expect(content).toContain('type: project')
    // `title` is ADDITIVE — `name` is still present (readers + DB use `name`).
    expect(content).toContain('title: My Project')
    expect(content).toContain('name: My Project')
  })

  it('still writes a separate CLAUDE.md scaffold for the project', async () => {
    await createProject({ name: 'My Project', priority: 'medium' })

    const claudeWrite = writeTextFileMock.mock.calls.find(
      (c) => (c[0] as string) === CLAUDE_FILE
    )
    expect(claudeWrite).toBeDefined()
  })

  it('checks for duplicate slug against the DIRECTORY path', async () => {
    await createProject({ name: 'My Project', priority: 'medium' })
    expect(findProjectByPathMock).toHaveBeenCalledWith(EXPECTED_DIR)
  })
})
