/**
 * Slash Commands Schema Tests
 *
 * TDD Test Plan Reference: Slash Command Registry Plan - Database Schema
 *
 * These tests verify:
 * - Schema exports correct types
 * - Column definitions match expected types
 * - Enum constraints are correct for source and category
 *
 * RED Phase TDD: These tests will FAIL until implementation exists.
 *
 * Epic A5.7: Slash Command Registry
 */

import { describe, it, expect } from 'vitest'
// These imports WILL FAIL - the module doesn't exist yet
import {
  slashCommands,
  type SlashCommand,
  type NewSlashCommand,
  type CommandSource,
  type CommandCategory,
} from '@/db/schema/slashCommands'

// =============================================================================
// Table Definition Tests
// =============================================================================

describe('slashCommands schema', () => {
  describe('table definition', () => {
    it('exports table with correct name', () => {
      // Drizzle stores table name in a Symbol
      const tableName = (slashCommands as any)[Symbol.for('drizzle:Name')]
      expect(tableName).toBe('slash_commands')
    })

    it('has id column', () => {
      const columns = Object.keys(slashCommands)
      expect(columns).toContain('id')
    })

    it('has name column', () => {
      const columns = Object.keys(slashCommands)
      expect(columns).toContain('name')
    })

    it('has description column', () => {
      const columns = Object.keys(slashCommands)
      expect(columns).toContain('description')
    })

    it('has source column', () => {
      const columns = Object.keys(slashCommands)
      expect(columns).toContain('source')
    })

    it('has category column', () => {
      const columns = Object.keys(slashCommands)
      expect(columns).toContain('category')
    })

    it('has priority column', () => {
      const columns = Object.keys(slashCommands)
      expect(columns).toContain('priority')
    })

    it('has isEnabled column', () => {
      const columns = Object.keys(slashCommands)
      expect(columns).toContain('isEnabled')
    })

    it('has skillPath column', () => {
      const columns = Object.keys(slashCommands)
      expect(columns).toContain('skillPath')
    })

    it('has createdAt column', () => {
      const columns = Object.keys(slashCommands)
      expect(columns).toContain('createdAt')
    })

    it('has updatedAt column', () => {
      const columns = Object.keys(slashCommands)
      expect(columns).toContain('updatedAt')
    })

    it('has exactly 10 columns', () => {
      // id, name, description, source, category, priority, isEnabled, skillPath, createdAt, updatedAt
      const columns = Object.keys(slashCommands).filter(
        (key) => !key.startsWith('_') && typeof key === 'string'
      )
      expect(columns.length).toBe(10)
    })
  })

  // =============================================================================
  // Type Inference Tests
  // =============================================================================

  describe('type inference', () => {
    it('SlashCommand has correct shape for select query', () => {
      // Type-level test - if this compiles, types are correct
      // This tests the $inferSelect type
      const command: SlashCommand = {
        id: 1,
        name: '/clear',
        description: 'Clear conversation history',
        source: 'builtin',
        category: 'conversation',
        priority: 10,
        isEnabled: true,
        skillPath: null,
        createdAt: '2026-02-03T10:00:00Z',
        updatedAt: '2026-02-03T10:00:00Z',
      }

      expect(command.id).toBe(1)
      expect(command.name).toBe('/clear')
      expect(command.source).toBe('builtin')
      expect(command.category).toBe('conversation')
      expect(command.isEnabled).toBe(true)
    })

    it('SlashCommand requires all fields', () => {
      // All fields should be present in a SlashCommand (select result)
      const command: SlashCommand = {
        id: 42,
        name: '/test',
        description: 'Test command',
        source: 'sdk',
        category: 'testing',
        priority: 100,
        isEnabled: true,
        skillPath: null,
        createdAt: '2026-02-03T10:00:00Z',
        updatedAt: '2026-02-03T10:00:00Z',
      }

      // Verify all required fields are present
      expect(command.id).toBeDefined()
      expect(command.name).toBeDefined()
      expect(command.description).toBeDefined()
      expect(command.source).toBeDefined()
      expect(command.category).toBeDefined()
      expect(command.priority).toBeDefined()
      expect(command.isEnabled).toBeDefined()
      expect(command.skillPath).toBeDefined()
      expect(command.createdAt).toBeDefined()
      expect(command.updatedAt).toBeDefined()
    })

    it('NewSlashCommand allows omitting auto-generated id', () => {
      // Type-level test - if this compiles, types are correct
      // This tests the $inferInsert type
      const newCommand: NewSlashCommand = {
        name: '/newcmd',
        source: 'custom',
      }

      expect(newCommand.name).toBe('/newcmd')
      expect(newCommand.id).toBeUndefined() // Auto-generated
    })

    it('NewSlashCommand allows omitting description', () => {
      const newCommand: NewSlashCommand = {
        name: '/test',
        source: 'sdk',
      }

      expect(newCommand.description).toBeUndefined()
    })

    it('NewSlashCommand allows omitting category (has default)', () => {
      const newCommand: NewSlashCommand = {
        name: '/test',
        source: 'sdk',
      }

      expect(newCommand.category).toBeUndefined() // Defaults to 'custom' in DB
    })

    it('NewSlashCommand allows omitting priority (has default)', () => {
      const newCommand: NewSlashCommand = {
        name: '/test',
        source: 'sdk',
      }

      expect(newCommand.priority).toBeUndefined() // Defaults to 100 in DB
    })

    it('NewSlashCommand allows omitting isEnabled (has default)', () => {
      const newCommand: NewSlashCommand = {
        name: '/test',
        source: 'sdk',
      }

      expect(newCommand.isEnabled).toBeUndefined() // Defaults to true in DB
    })

    it('NewSlashCommand allows omitting skillPath', () => {
      const newCommand: NewSlashCommand = {
        name: '/test',
        source: 'sdk',
      }

      expect(newCommand.skillPath).toBeUndefined()
    })

    it('NewSlashCommand allows omitting timestamps (have defaults)', () => {
      const newCommand: NewSlashCommand = {
        name: '/test',
        source: 'sdk',
      }

      expect(newCommand.createdAt).toBeUndefined() // Defaults to datetime('now')
      expect(newCommand.updatedAt).toBeUndefined() // Defaults to datetime('now')
    })

    it('NewSlashCommand requires name', () => {
      // This is a type-level assertion
      // Name is required - the following should compile
      const newCommand: NewSlashCommand = {
        name: '/required-name',
        source: 'builtin',
      }

      expect(newCommand.name).toBe('/required-name')
    })

    it('NewSlashCommand requires source', () => {
      // This is a type-level assertion
      // Source is required - the following should compile
      const newCommand: NewSlashCommand = {
        name: '/test',
        source: 'builtin',
      }

      expect(newCommand.source).toBe('builtin')
    })
  })

  // =============================================================================
  // Enum Constraint Tests
  // =============================================================================

  describe('enum constraints', () => {
    describe('CommandSource type', () => {
      it('allows builtin', () => {
        const source: CommandSource = 'builtin'
        expect(source).toBe('builtin')
      })

      it('allows sdk', () => {
        const source: CommandSource = 'sdk'
        expect(source).toBe('sdk')
      })

      it('allows skill', () => {
        const source: CommandSource = 'skill'
        expect(source).toBe('skill')
      })

      it('allows custom', () => {
        const source: CommandSource = 'custom'
        expect(source).toBe('custom')
      })

      it('only allows 5 valid source values', () => {
        // This tests that only the expected values are valid
        const validSources: CommandSource[] = ['builtin', 'sdk', 'skill', 'custom', 'plugin']
        expect(validSources.length).toBe(5)

        // Type-level test - these should all compile
        validSources.forEach((source) => {
          const command: NewSlashCommand = {
            name: '/test',
            source: source,
          }
          expect(command.source).toBe(source)
        })
      })
    })

    describe('CommandCategory type', () => {
      it('allows conversation', () => {
        const category: CommandCategory = 'conversation'
        expect(category).toBe('conversation')
      })

      it('allows git', () => {
        const category: CommandCategory = 'git'
        expect(category).toBe('git')
      })

      it('allows testing', () => {
        const category: CommandCategory = 'testing'
        expect(category).toBe('testing')
      })

      it('allows navigation', () => {
        const category: CommandCategory = 'navigation'
        expect(category).toBe('navigation')
      })

      it('allows settings', () => {
        const category: CommandCategory = 'settings'
        expect(category).toBe('settings')
      })

      it('allows help', () => {
        const category: CommandCategory = 'help'
        expect(category).toBe('help')
      })

      it('allows custom', () => {
        const category: CommandCategory = 'custom'
        expect(category).toBe('custom')
      })

      it('only allows 7 valid category values', () => {
        // This tests that only the expected values are valid
        const validCategories: CommandCategory[] = [
          'conversation',
          'git',
          'testing',
          'navigation',
          'settings',
          'help',
          'custom',
        ]
        expect(validCategories.length).toBe(7)

        // Type-level test - these should all compile
        validCategories.forEach((category) => {
          const command: NewSlashCommand = {
            name: '/test',
            source: 'builtin',
            category: category,
          }
          expect(command.category).toBe(category)
        })
      })
    })
  })

  // =============================================================================
  // Full Command Shape Tests
  // =============================================================================

  describe('full command examples', () => {
    it('can represent a builtin conversation command', () => {
      const clearCommand: SlashCommand = {
        id: 1,
        name: '/clear',
        description: 'Clear conversation history',
        source: 'builtin',
        category: 'conversation',
        priority: 10,
        isEnabled: true,
        skillPath: null,
        createdAt: '2026-02-03T10:00:00Z',
        updatedAt: '2026-02-03T10:00:00Z',
      }

      expect(clearCommand.name).toBe('/clear')
      expect(clearCommand.source).toBe('builtin')
      expect(clearCommand.category).toBe('conversation')
      expect(clearCommand.skillPath).toBeNull()
    })

    it('can represent an SDK-discovered git command', () => {
      const commitCommand: SlashCommand = {
        id: 10,
        name: '/commit',
        description: 'Create a git commit',
        source: 'sdk',
        category: 'git',
        priority: 100,
        isEnabled: true,
        skillPath: null,
        createdAt: '2026-02-03T11:00:00Z',
        updatedAt: '2026-02-03T11:00:00Z',
      }

      expect(commitCommand.name).toBe('/commit')
      expect(commitCommand.source).toBe('sdk')
      expect(commitCommand.category).toBe('git')
    })

    it('can represent a skill command with path', () => {
      const skillCommand: SlashCommand = {
        id: 20,
        name: '/deploy',
        description: 'Deploy to production',
        source: 'skill',
        category: 'custom',
        priority: 200,
        isEnabled: true,
        skillPath: '~/.claude/commands/deploy.md',
        createdAt: '2026-02-03T12:00:00Z',
        updatedAt: '2026-02-03T12:00:00Z',
      }

      expect(skillCommand.name).toBe('/deploy')
      expect(skillCommand.source).toBe('skill')
      expect(skillCommand.skillPath).toBe('~/.claude/commands/deploy.md')
    })

    it('can represent a disabled custom command', () => {
      const disabledCommand: SlashCommand = {
        id: 30,
        name: '/deprecated',
        description: 'Old command (disabled)',
        source: 'custom',
        category: 'custom',
        priority: 999,
        isEnabled: false,
        skillPath: null,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-02-03T13:00:00Z',
      }

      expect(disabledCommand.isEnabled).toBe(false)
      expect(disabledCommand.source).toBe('custom')
    })
  })

  // =============================================================================
  // Insert Shape Tests
  // =============================================================================

  describe('insert shape examples', () => {
    it('minimal insert requires only name and source', () => {
      const minimal: NewSlashCommand = {
        name: '/minimal',
        source: 'sdk',
      }

      expect(minimal.name).toBe('/minimal')
      expect(minimal.source).toBe('sdk')
      // Everything else is optional or has defaults
    })

    it('full insert with all fields', () => {
      const full: NewSlashCommand = {
        name: '/full',
        description: 'A fully specified command',
        source: 'custom',
        category: 'testing',
        priority: 50,
        isEnabled: true,
        skillPath: '/path/to/skill.md',
        createdAt: '2026-02-03T10:00:00Z',
        updatedAt: '2026-02-03T10:00:00Z',
      }

      expect(full.name).toBe('/full')
      expect(full.description).toBe('A fully specified command')
      expect(full.source).toBe('custom')
      expect(full.category).toBe('testing')
      expect(full.priority).toBe(50)
      expect(full.isEnabled).toBe(true)
      expect(full.skillPath).toBe('/path/to/skill.md')
    })
  })
})
