import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { IDatabase } from '@/db/types'

// Mock @tauri-apps/plugin-fs
vi.mock('@tauri-apps/plugin-fs', () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  exists: vi.fn().mockResolvedValue(false),
  writeTextFile: vi.fn().mockResolvedValue(undefined),
}))

// Mock path-service
vi.mock('@/lib/path-service', () => ({
  isPathServiceReady: vi.fn(() => true),
  getProjectsDir: vi.fn(() => '/Users/test/Orion/vaults/uid123/Projects'),
  getResourcesDir: vi.fn(() => '/Users/test/Orion/vaults/uid123/Resources'),
}))

// Mock logger
vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { mkdir, exists, writeTextFile } from '@tauri-apps/plugin-fs'
import { seedOnboardingProject } from '@/lib/para/onboarding'

const mockedMkdir = vi.mocked(mkdir)
const mockedExists = vi.mocked(exists)
const mockedWriteTextFile = vi.mocked(writeTextFile)

function createMockDb(): IDatabase & {
  _executed: Array<{ query: string; params?: unknown[] }>
  _selectResults: Map<string, unknown[]>
} {
  const executed: Array<{ query: string; params?: unknown[] }> = []
  const selectResults = new Map<string, unknown[]>()

  return {
    _executed: executed,
    _selectResults: selectResults,
    execute: vi.fn(async (query: string, params?: unknown[]) => {
      executed.push({ query, params })
    }),
    select: vi.fn(async (query: string, _params?: unknown[]) => {
      // Check for onboarding_project_seeded preference
      if (query.includes('onboarding_project_seeded')) {
        return selectResults.get('seeded') ?? []
      }
      // Check for content version preference
      if (query.includes('onboarding_task_content_version')) {
        return selectResults.get('content_version') ?? []
      }
      // Check for documentation content version preference
      if (query.includes('documentation_content_version')) {
        return selectResults.get('doc_content_version') ?? []
      }
      // Check for onboarding_tour preference
      if (query.includes('onboarding_tour')) {
        return selectResults.get('tour') ?? []
      }
      // Check for task reconciliation query
      if (query.includes('para_tasks') && query.includes('IN')) {
        return selectResults.get('tasks') ?? []
      }
      return []
    }) as IDatabase['select'],
  }
}

describe('seedOnboardingProject', () => {
  let db: ReturnType<typeof createMockDb>

  beforeEach(() => {
    vi.clearAllMocks()
    db = createMockDb()
    mockedExists.mockResolvedValue(false)
  })

  describe('first run (not seeded)', () => {
    beforeEach(() => {
      // No seeded flag, no existing tasks
      db._selectResults.set('seeded', [])
      db._selectResults.set('tasks', [])
    })

    it('creates project directory', async () => {
      await seedOnboardingProject(db)
      expect(mockedMkdir).toHaveBeenCalledWith(
        '/Users/test/Orion/vaults/uid123/Projects/getting-started',
        { recursive: true }
      )
    })

    it('writes _meta.yaml', async () => {
      await seedOnboardingProject(db)
      const yamlCalls = mockedWriteTextFile.mock.calls.filter((c) =>
        String(c[0]).includes('getting-started/_meta.yaml')
      )
      expect(yamlCalls).toHaveLength(1)
      const content = String(yamlCalls[0][1])
      expect(content).toContain('proj_getting_started')
      expect(content).toContain('Onboarding')
    })

    it('writes CLAUDE.md with behavioral instructions', async () => {
      await seedOnboardingProject(db)
      const claudeCalls = mockedWriteTextFile.mock.calls.filter((c) =>
        String(c[0]).includes('getting-started/CLAUDE.md')
      )
      expect(claudeCalls).toHaveLength(1)
      const content = String(claudeCalls[0][1])
      expect(content).toContain('Behavioral Instructions')
      expect(content).toContain('Task Overview')
      expect(content).toContain('Connect your accounts')
    })

    it('inserts 1 project row with all NOT NULL columns', async () => {
      await seedOnboardingProject(db)
      const projectInserts = db._executed.filter(
        (e) => e.query.includes('para_projects') && e.query.includes('INSERT')
      )
      expect(projectInserts).toHaveLength(1)
      const q = projectInserts[0].query
      expect(q).toContain('id')
      expect(q).toContain('name')
      expect(q).toContain('status')
      expect(q).toContain('priority')
      expect(q).toContain('path')
      expect(q).toContain('created_at')
      expect(q).toContain('updated_at')
    })

    it('inserts 9 task rows with all NOT NULL columns', async () => {
      await seedOnboardingProject(db)
      const taskInserts = db._executed.filter(
        (e) => e.query.includes('para_tasks') && e.query.includes('INSERT')
      )
      // 9 v2 tasks + reconciliation runs but finds all 9 already present
      expect(taskInserts.length).toBeGreaterThanOrEqual(9)

      // Verify first task has all required columns
      const firstTaskQ = taskInserts[0].query
      expect(firstTaskQ).toContain('source_path')
      expect(firstTaskQ).toContain('is_archived')
      expect(firstTaskQ).toContain('created_at')
      expect(firstTaskQ).toContain('updated_at')
    })

    it('explicitly passes 0 for is_archived', async () => {
      await seedOnboardingProject(db)
      const taskInserts = db._executed.filter(
        (e) => e.query.includes('para_tasks') && e.query.includes('INSERT')
      )
      // The SQL should contain literal 0 for is_archived
      expect(taskInserts[0].query).toContain('0')
    })

    it('sets seeded flag in user_preferences', async () => {
      await seedOnboardingProject(db)
      const flagInserts = db._executed.filter(
        (e) => e.query.includes('onboarding_project_seeded')
      )
      expect(flagInserts).toHaveLength(1)
      expect(flagInserts[0].query).toContain("'true'")
    })

    it('uses stable task IDs (task_onboard_v3_01 through _09)', async () => {
      await seedOnboardingProject(db)
      const taskInserts = db._executed.filter(
        (e) => e.query.includes('para_tasks') && e.query.includes('INSERT')
      )
      const allParams = taskInserts.flatMap((e) => e.params ?? [])
      for (let i = 1; i <= 9; i++) {
        const id = `task_onboard_v3_0${i}`
        expect(allParams).toContain(id)
      }
    })
  })

  describe('idempotent (already seeded)', () => {
    beforeEach(() => {
      db._selectResults.set('seeded', [{ value: 'true' }])
      // All v3 tasks exist
      db._selectResults.set('tasks', [
        { id: 'task_onboard_v3_01' },
        { id: 'task_onboard_v3_02' },
        { id: 'task_onboard_v3_03' },
        { id: 'task_onboard_v3_04' },
        { id: 'task_onboard_v3_05' },
        { id: 'task_onboard_v3_06' },
        { id: 'task_onboard_v3_07' },
        { id: 'task_onboard_v3_08' },
        { id: 'task_onboard_v3_09' },
      ])
    })

    it('skips filesystem creation', async () => {
      await seedOnboardingProject(db)
      expect(mockedMkdir).not.toHaveBeenCalled()
      expect(mockedWriteTextFile).not.toHaveBeenCalled()
    })

    it('skips project and task inserts but runs content version bump', async () => {
      // Set content version to current so the bump is skipped
      db._selectResults.set('content_version', [{ value: '4' }])
      db._selectResults.set('doc_content_version', [{ value: '3' }])
      await seedOnboardingProject(db)
      const inserts = db._executed.filter((e) => e.query.includes('INSERT'))
      // Should have zero task/project inserts when content version is current
      expect(inserts).toHaveLength(0)
    })
  })

  describe('reconciliation', () => {
    beforeEach(() => {
      // Already seeded but 3 tasks missing (6 of 9 present)
      db._selectResults.set('seeded', [{ value: 'true' }])
      db._selectResults.set('tasks', [
        { id: 'task_onboard_v3_01' },
        { id: 'task_onboard_v3_02' },
        { id: 'task_onboard_v3_04' },
        { id: 'task_onboard_v3_05' },
        { id: 'task_onboard_v3_07' },
        { id: 'task_onboard_v3_08' },
      ])
    })

    it('re-creates only missing tasks', async () => {
      await seedOnboardingProject(db)
      const taskInserts = db._executed.filter(
        (e) => e.query.includes('para_tasks') && e.query.includes('INSERT')
      )
      expect(taskInserts).toHaveLength(3)

      const insertedIds = taskInserts.map((e) => e.params?.[0])
      expect(insertedIds).toContain('task_onboard_v3_03')
      expect(insertedIds).toContain('task_onboard_v3_06')
      expect(insertedIds).toContain('task_onboard_v3_09')
    })

    it('does not touch existing tasks', async () => {
      await seedOnboardingProject(db)
      const insertedIds = db._executed
        .filter((e) => e.query.includes('para_tasks') && e.query.includes('INSERT'))
        .map((e) => e.params?.[0])

      expect(insertedIds).not.toContain('task_onboard_v3_01')
      expect(insertedIds).not.toContain('task_onboard_v3_02')
      expect(insertedIds).not.toContain('task_onboard_v3_04')
      expect(insertedIds).not.toContain('task_onboard_v3_05')
      expect(insertedIds).not.toContain('task_onboard_v3_07')
      expect(insertedIds).not.toContain('task_onboard_v3_08')
    })
  })

  describe('filesystem error handling', () => {
    beforeEach(() => {
      db._selectResults.set('seeded', [])
      db._selectResults.set('tasks', [])
    })

    it('continues with DB inserts even if mkdir fails', async () => {
      mockedMkdir.mockRejectedValueOnce(new Error('Permission denied'))
      await seedOnboardingProject(db)

      // Should still have DB inserts
      const projectInserts = db._executed.filter(
        (e) => e.query.includes('para_projects')
      )
      expect(projectInserts.length).toBeGreaterThan(0)
    })

    it('skips mkdir and _meta.yaml if directory already exists', async () => {
      mockedExists.mockResolvedValue(true)
      await seedOnboardingProject(db)
      expect(mockedMkdir).not.toHaveBeenCalled()
      // _meta.yaml is skipped because exists() returns true for metaPath
      const yamlCalls = mockedWriteTextFile.mock.calls.filter((c) =>
        String(c[0]).includes('_meta.yaml')
      )
      expect(yamlCalls).toHaveLength(0)
      // CLAUDE.md is always overwritten to keep task guide in sync
      const claudeCalls = mockedWriteTextFile.mock.calls.filter((c) =>
        String(c[0]).includes('getting-started/CLAUDE.md')
      )
      expect(claudeCalls).toHaveLength(1)
    })
  })

  // ── v1.5 Task Enrichment Tests ──────────────────────────────────────

  describe('task enrichment: assignee field', () => {
    beforeEach(() => {
      db._selectResults.set('seeded', [])
      db._selectResults.set('tasks', [])
    })

    it('includes assignee column in Step 4 INSERT statement', async () => {
      await seedOnboardingProject(db)
      const taskInserts = db._executed.filter(
        (e) => e.query.includes('para_tasks') && e.query.includes('INSERT')
      )
      expect(taskInserts.length).toBeGreaterThanOrEqual(9)
      // Every task INSERT must include assignee column
      expect(taskInserts[0].query).toContain('assignee')
    })

    it('passes assignee value in parameters for each task', async () => {
      await seedOnboardingProject(db)
      const taskInserts = db._executed.filter(
        (e) => e.query.includes('para_tasks') && e.query.includes('INSERT')
      )
      // First task (Connect your accounts) should have assignee = 'user'
      const firstParams = taskInserts[0].params as unknown[]
      expect(firstParams).toContain('user')

      // Third task (Generate an image) should have assignee = 'orion'
      const thirdParams = taskInserts[2].params as unknown[]
      expect(thirdParams).toContain('orion')
    })

    it('reconciliation INSERT also includes assignee column', async () => {
      // Already seeded, but task 3 is missing
      db._selectResults.set('seeded', [{ value: 'true' }])
      db._selectResults.set('tasks', [
        { id: 'task_onboard_v3_01' },
        { id: 'task_onboard_v3_02' },
        { id: 'task_onboard_v3_04' },
        { id: 'task_onboard_v3_05' },
        { id: 'task_onboard_v3_06' },
        { id: 'task_onboard_v3_07' },
        { id: 'task_onboard_v3_08' },
        { id: 'task_onboard_v3_09' },
      ])
      await seedOnboardingProject(db)
      const reconInserts = db._executed.filter(
        (e) => e.query.includes('para_tasks') && e.query.includes('INSERT')
      )
      expect(reconInserts).toHaveLength(1)
      expect(reconInserts[0].query).toContain('assignee')
      // Task 3 assignee should be 'orion'
      expect(reconInserts[0].params).toContain('orion')
    })
  })

  describe('task enrichment: category tags', () => {
    beforeEach(() => {
      db._selectResults.set('seeded', [])
      db._selectResults.set('tasks', [])
    })

    it('prepends category tag to each task tags array', async () => {
      await seedOnboardingProject(db)
      const taskInserts = db._executed.filter(
        (e) => e.query.includes('para_tasks') && e.query.includes('INSERT')
      )
      // Task 1: category:setup
      const task1Tags = taskInserts[0].params?.[5] as string
      expect(JSON.parse(task1Tags)[0]).toBe('category:setup')

      // Task 2: category:productivity
      const task2Tags = taskInserts[1].params?.[5] as string
      expect(JSON.parse(task2Tags)[0]).toBe('category:productivity')

      // Task 3: category:creative
      const task3Tags = taskInserts[2].params?.[5] as string
      expect(JSON.parse(task3Tags)[0]).toBe('category:creative')

      // Task 8: category:automation
      const task8Tags = taskInserts[7].params?.[5] as string
      expect(JSON.parse(task8Tags)[0]).toBe('category:automation')

      // Task 9: category:setup
      const task9Tags = taskInserts[8].params?.[5] as string
      expect(JSON.parse(task9Tags)[0]).toBe('category:setup')
    })

    it('preserves existing tags after category prefix', async () => {
      await seedOnboardingProject(db)
      const taskInserts = db._executed.filter(
        (e) => e.query.includes('para_tasks') && e.query.includes('INSERT')
      )
      // Task 1 should still have onboarding and integrations tags
      const task1Tags = JSON.parse(taskInserts[0].params?.[5] as string) as string[]
      expect(task1Tags).toContain('onboarding')
      expect(task1Tags).toContain('integrations')
    })
  })

  describe('task enrichment: rich notes', () => {
    beforeEach(() => {
      db._selectResults.set('seeded', [])
      db._selectResults.set('tasks', [])
    })

    it('each task notes contains structured markdown sections', async () => {
      await seedOnboardingProject(db)
      const taskInserts = db._executed.filter(
        (e) => e.query.includes('para_tasks') && e.query.includes('INSERT')
      )
      // Check first task has structured markdown with 3 sections
      const notes1 = taskInserts[0].params?.[4] as string
      expect(notes1).toContain('## What this does')
      expect(notes1).toContain('## How to do it')
      expect(notes1).toContain('## Tips')
    })

    it('task notes are multi-line (not one-liner descriptions)', async () => {
      await seedOnboardingProject(db)
      const taskInserts = db._executed.filter(
        (e) => e.query.includes('para_tasks') && e.query.includes('INSERT')
      )
      // Every task notes should be substantially longer than the old one-liners
      for (let i = 0; i < 9; i++) {
        const notes = taskInserts[i].params?.[4] as string
        expect(notes.length).toBeGreaterThan(100)
        expect(notes.split('\n').length).toBeGreaterThan(5)
      }
    })
  })

  describe('task enrichment: title tweaks', () => {
    beforeEach(() => {
      db._selectResults.set('seeded', [])
      db._selectResults.set('tasks', [])
    })

    it('task 2 title is "Create your first project"', async () => {
      await seedOnboardingProject(db)
      const taskInserts = db._executed.filter(
        (e) => e.query.includes('para_tasks') && e.query.includes('INSERT')
      )
      // Task 2 (index 1) title is at params[1]
      expect(taskInserts[1].params?.[1]).toBe('Create your first project')
    })

    it('task 9 title is "Use AI CLI tools"', async () => {
      await seedOnboardingProject(db)
      const taskInserts = db._executed.filter(
        (e) => e.query.includes('para_tasks') && e.query.includes('INSERT')
      )
      // Task 9 (index 8) title is at params[1]
      expect(taskInserts[8].params?.[1]).toBe('Use AI CLI tools')
    })
  })

  describe('task enrichment: CLAUDE.md content', () => {
    beforeEach(() => {
      db._selectResults.set('seeded', [])
      db._selectResults.set('tasks', [])
    })

    it('CLAUDE.md contains task overview table with assignee and category', async () => {
      await seedOnboardingProject(db)
      const claudeCalls = mockedWriteTextFile.mock.calls.filter((c) =>
        String(c[0]).includes('getting-started/CLAUDE.md')
      )
      const content = String(claudeCalls[0][1])
      expect(content).toContain('Task Overview')
      expect(content).toContain('Assignee')
      expect(content).toContain('Category')
    })

    it('CLAUDE.md contains dependency notes', async () => {
      await seedOnboardingProject(db)
      const claudeCalls = mockedWriteTextFile.mock.calls.filter((c) =>
        String(c[0]).includes('getting-started/CLAUDE.md')
      )
      const content = String(claudeCalls[0][1])
      expect(content).toContain('Dependencies')
      expect(content).toContain('Task 1')
    })

    it('CLAUDE.md contains behavioral instructions by assignee type', async () => {
      await seedOnboardingProject(db)
      const claudeCalls = mockedWriteTextFile.mock.calls.filter((c) =>
        String(c[0]).includes('getting-started/CLAUDE.md')
      )
      const content = String(claudeCalls[0][1])
      expect(content).toContain('assignee: orion')
      expect(content).toContain('assignee: user')
    })

    it('CLAUDE.md task titles match updated titles', async () => {
      await seedOnboardingProject(db)
      const claudeCalls = mockedWriteTextFile.mock.calls.filter((c) =>
        String(c[0]).includes('getting-started/CLAUDE.md')
      )
      const content = String(claudeCalls[0][1])
      expect(content).toContain('Create your first project')
      expect(content).toContain('Use AI CLI tools')
    })
  })

  describe('task enrichment: content version bump', () => {
    beforeEach(() => {
      // Already seeded, all v3 tasks present
      db._selectResults.set('seeded', [{ value: 'true' }])
      db._selectResults.set('tasks', [
        { id: 'task_onboard_v3_01' },
        { id: 'task_onboard_v3_02' },
        { id: 'task_onboard_v3_03' },
        { id: 'task_onboard_v3_04' },
        { id: 'task_onboard_v3_05' },
        { id: 'task_onboard_v3_06' },
        { id: 'task_onboard_v3_07' },
        { id: 'task_onboard_v3_08' },
        { id: 'task_onboard_v3_09' },
      ])
    })

    it('updates tasks when content version is outdated', async () => {
      // Version 1 stored (current code defines version 3)
      db._selectResults.set('content_version', [{ value: '1' }])
      await seedOnboardingProject(db)
      const updates = db._executed.filter(
        (e) => e.query.includes('UPDATE para_tasks') && e.query.includes('notes')
      )
      // Should update all 9 tasks
      expect(updates).toHaveLength(9)
    })

    it('updates tasks when no content version exists', async () => {
      // No version stored at all (existing user before enrichment)
      db._selectResults.set('content_version', [])
      await seedOnboardingProject(db)
      const updates = db._executed.filter(
        (e) => e.query.includes('UPDATE para_tasks') && e.query.includes('notes')
      )
      expect(updates).toHaveLength(9)
    })

    it('skips update when content version is current', async () => {
      // Version 4 stored (matches current)
      db._selectResults.set('content_version', [{ value: '4' }])
      await seedOnboardingProject(db)
      const updates = db._executed.filter(
        (e) => e.query.includes('UPDATE para_tasks') && e.query.includes('notes')
      )
      expect(updates).toHaveLength(0)
    })

    it('stores new content version after update', async () => {
      db._selectResults.set('content_version', [{ value: '1' }])
      await seedOnboardingProject(db)
      const versionInserts = db._executed.filter(
        (e) => e.query.includes('onboarding_task_content_version')
      )
      // One SELECT (in mock) + one INSERT OR REPLACE to update version
      const versionWrites = versionInserts.filter((e) => e.query.includes('INSERT'))
      expect(versionWrites).toHaveLength(1)
    })

    it('content version UPDATE only targets non-completed tasks', async () => {
      db._selectResults.set('content_version', [{ value: '1' }])
      await seedOnboardingProject(db)
      const updates = db._executed.filter(
        (e) => e.query.includes('UPDATE para_tasks') && e.query.includes('notes')
      )
      // Every UPDATE should include the canonical non-done guard
      for (const update of updates) {
        expect(update.query).toContain("status != 'done'")
      }
    })

    it('content version UPDATE includes assignee and tags', async () => {
      db._selectResults.set('content_version', [{ value: '1' }])
      await seedOnboardingProject(db)
      const updates = db._executed.filter(
        (e) => e.query.includes('UPDATE para_tasks') && e.query.includes('notes')
      )
      // Each UPDATE should set assignee and tags too
      for (const update of updates) {
        expect(update.query).toContain('assignee')
        expect(update.query).toContain('tags')
      }
    })
  })

  // ── Documentation Resource Seeding Tests ─────────────────────────────

  describe('documentation resource seeding', () => {
    beforeEach(() => {
      db._selectResults.set('seeded', [])
      db._selectResults.set('tasks', [])
    })

    it('creates how-to-use-orion directory on first run', async () => {
      await seedOnboardingProject(db)
      expect(mockedMkdir).toHaveBeenCalledWith(
        '/Users/test/Orion/vaults/uid123/Resources/how-to-use-orion',
        { recursive: true }
      )
    })

    it('writes _meta.yaml with correct id and name', async () => {
      await seedOnboardingProject(db)
      const metaCalls = mockedWriteTextFile.mock.calls.filter((c) =>
        String(c[0]).includes('how-to-use-orion/_meta.yaml')
      )
      expect(metaCalls).toHaveLength(1)
      const content = String(metaCalls[0][1])
      expect(content).toContain('resource_how_to_use_orion')
      expect(content).toContain('How to Use Orion')
    })

    it('writes CLAUDE.md with doc reference instructions', async () => {
      await seedOnboardingProject(db)
      const claudeCalls = mockedWriteTextFile.mock.calls.filter((c) =>
        String(c[0]).includes('how-to-use-orion/CLAUDE.md')
      )
      expect(claudeCalls).toHaveLength(1)
      const content = String(claudeCalls[0][1])
      expect(content).toContain('how do I')
      expect(content).toContain('reference the specific doc file')
    })

    it('writes all 10 documentation files with new filenames', async () => {
      await seedOnboardingProject(db)
      const docCalls = mockedWriteTextFile.mock.calls.filter((c) => {
        const path = String(c[0])
        return path.includes('how-to-use-orion/') &&
          !path.includes('_meta.yaml') &&
          !path.includes('CLAUDE.md')
      })
      expect(docCalls).toHaveLength(10)
      // Verify expected new filenames
      const filenames = docCalls.map((c) => String(c[0]).split('/').pop())
      expect(filenames).toContain('01-getting-started.md')
      expect(filenames).toContain('02-projects-and-tasks.md')
      expect(filenames).toContain('03-connected-services.md')
      expect(filenames).toContain('04-creative-generation.md')
      expect(filenames).toContain('05-workflows-and-commands.md')
      expect(filenames).toContain('06-cli-tools.md')
      expect(filenames).toContain('07-automations.md')
      expect(filenames).toContain('08-skills-and-agents.md')
      expect(filenames).toContain('09-memory-and-context.md')
      expect(filenames).toContain('10-gallery-settings-shortcuts.md')
    })

    it('doc content covers new topics (CLI tools, /auto, media providers)', async () => {
      await seedOnboardingProject(db)
      const docCalls = mockedWriteTextFile.mock.calls.filter((c) => {
        const path = String(c[0])
        return path.includes('how-to-use-orion/') &&
          !path.includes('_meta.yaml') &&
          !path.includes('CLAUDE.md')
      })
      const allContent = docCalls.map((c) => String(c[1])).join('\n')
      // CLI tools doc
      expect(allContent).toContain('Codex')
      expect(allContent).toContain('Gemini')
      expect(allContent).toContain('Qwen')
      // /auto workflow
      expect(allContent).toContain('/auto')
      expect(allContent).toContain('/coordinate')
      // Media providers
      expect(allContent).toContain('Veo')
      expect(allContent).toContain('Kling')
      expect(allContent).toContain('Flux Kontext')
      // Memory
      expect(allContent).toContain('Memory')
      expect(allContent).toContain('CLAUDE.md')
    })

    it('updates docs when version is outdated (TIGER-1 fix)', async () => {
      // Directory exists but version is outdated
      mockedExists.mockImplementation(async (p) =>
        String(p).includes('how-to-use-orion') ? true : false
      )
      db._selectResults.set('doc_content_version', [{ value: '1' }])
      await seedOnboardingProject(db)
      // Should still write doc files despite directory existing
      const docCalls = mockedWriteTextFile.mock.calls.filter((c) => {
        const path = String(c[0])
        return path.includes('how-to-use-orion/') &&
          !path.includes('_meta.yaml')
      })
      // CLAUDE.md + 10 doc files = 11
      expect(docCalls.length).toBeGreaterThanOrEqual(11)
    })

    it('skips docs when directory exists AND version is current', async () => {
      mockedExists.mockImplementation(async (p) =>
        String(p).includes('how-to-use-orion') ? true : false
      )
      db._selectResults.set('doc_content_version', [{ value: '3' }])
      await seedOnboardingProject(db)
      const docCalls = mockedWriteTextFile.mock.calls.filter((c) =>
        String(c[0]).includes('how-to-use-orion/')
      )
      expect(docCalls).toHaveLength(0)
    })

    it('does not write _meta.yaml when dir already exists (version bump)', async () => {
      mockedExists.mockImplementation(async (p) =>
        String(p).includes('how-to-use-orion') ? true : false
      )
      db._selectResults.set('doc_content_version', [{ value: '1' }])
      await seedOnboardingProject(db)
      const metaCalls = mockedWriteTextFile.mock.calls.filter((c) =>
        String(c[0]).includes('how-to-use-orion/_meta.yaml')
      )
      // _meta.yaml only written on first creation, not on version bump
      expect(metaCalls).toHaveLength(0)
    })

    it('stores documentation_content_version after writing', async () => {
      await seedOnboardingProject(db)
      const versionWrites = db._executed.filter(
        (e) => e.query.includes('documentation_content_version') && e.query.includes('INSERT')
      )
      expect(versionWrites).toHaveLength(1)
    })

    it('is non-fatal — seeded flag is still set if doc seed fails', async () => {
      // Make mkdir fail for the doc resource dir specifically
      mockedMkdir.mockImplementation(async (p) => {
        if (String(p).includes('how-to-use-orion')) {
          throw new Error('Permission denied')
        }
      })
      await seedOnboardingProject(db)
      // Seeded flag should still be written despite doc seed failure
      const flagInserts = db._executed.filter(
        (e) => e.query.includes('onboarding_project_seeded') && e.query.includes('INSERT')
      )
      expect(flagInserts).toHaveLength(1)
    })
  })
})
