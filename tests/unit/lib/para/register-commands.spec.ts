/**
 * Unit tests for Skill Command Registration
 * Originally PARA-only (Epic B1), now registers ALL user-facing skills.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  registerSkillCommands,
  getSkillCommandNames,
} from '@/lib/para/register-commands';

// Mock tauri invoke
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

// Mock slash-commands IPC — purgeStaleCommands() dynamically imports this
vi.mock('@/lib/ipc/slash-commands', () => ({
  getEnabledCommands: vi.fn().mockResolvedValue([]),
  deleteCommand: vi.fn().mockResolvedValue(undefined),
}));

import { invoke } from '@tauri-apps/api/core';

describe('register-commands', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  describe('registerSkillCommands', () => {
    it('should call upsert_commands with all current user-invocable skill commands', async () => {
      vi.mocked(invoke).mockResolvedValue(undefined);

      await registerSkillCommands();
      const expectedNames = getSkillCommandNames();

      expect(invoke).toHaveBeenCalledWith('upsert_commands', {
        commands: expect.arrayContaining(
          expectedNames.map((name) =>
            expect.objectContaining({ name, source: 'skill' })
          )
        ),
      });

      const call = vi.mocked(invoke).mock.calls[0];
      const commands = (call[1] as any).commands;
      expect(commands).toHaveLength(expectedNames.length);
    });

    it('should set source as skill for all commands', async () => {
      vi.mocked(invoke).mockResolvedValue(undefined);

      await registerSkillCommands();

      const call = vi.mocked(invoke).mock.calls[0];
      const commands = (call[1] as any).commands;

      for (const cmd of commands) {
        expect(cmd.source).toBe('skill');
      }
    });

    it('should preserve each skill registry category', async () => {
      vi.mocked(invoke).mockResolvedValue(undefined);

      await registerSkillCommands();

      const call = vi.mocked(invoke).mock.calls[0];
      const commands = (call[1] as any).commands;
      expect(commands.find((command: any) => command.name === '/orion-help')).toEqual(
        expect.objectContaining({ category: 'info' })
      );
      expect(commands.find((command: any) => command.name === '/create-resource')).toEqual(
        expect.objectContaining({ category: 'workflow' })
      );
    });

    it('should include descriptions for all commands', async () => {
      vi.mocked(invoke).mockResolvedValue(undefined);

      await registerSkillCommands();

      const call = vi.mocked(invoke).mock.calls[0];
      const commands = (call[1] as any).commands;

      for (const cmd of commands) {
        expect(cmd.description).toBeDefined();
        expect(cmd.description.length).toBeGreaterThan(10);
      }
    });

    it('should include priorities for ordering', async () => {
      vi.mocked(invoke).mockResolvedValue(undefined);

      await registerSkillCommands();

      const call = vi.mocked(invoke).mock.calls[0];
      const commands = (call[1] as any).commands;

      // All commands should have numeric priorities
      for (const cmd of commands) {
        expect(typeof cmd.priority).toBe('number');
      }
    });

    it('should not throw on registration failure', async () => {
      vi.mocked(invoke).mockRejectedValue(new Error('Database error'));

      await expect(registerSkillCommands()).resolves.not.toThrow();

      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining('[Skills]'),
        expect.any(Error)
      );
    });

    it('should log success on registration', async () => {
      vi.mocked(invoke).mockResolvedValue(undefined);

      await registerSkillCommands();

      expect(console.log).toHaveBeenCalledWith(
        expect.stringContaining('[Skills]'),
        expect.stringContaining('/create-resource')
      );
    });

    it('should include key workflow skills', () => {
      const names = getSkillCommandNames();
      expect(names).toContain('/create-resource');
      expect(names).toContain('/inbox-triage');
      expect(names).toContain('/task-manage');
      expect(names).toContain('/orion-help');
      expect(names).toContain('/create-agent');
    });

    it('should NOT include removed or non-user-invocable skills', () => {
      const names = getSkillCommandNames();
      // Removed skills
      expect(names).not.toContain('/recall');
      expect(names).not.toContain('/remember');
      expect(names).not.toContain('/continuity');
      expect(names).not.toContain('/handoff');
      expect(names).not.toContain('/resume');
      expect(names).not.toContain('/capture');
      expect(names).not.toContain('/search');
      expect(names).not.toContain('/triage');
      expect(names).not.toContain('/review');
      // Non-user-invocable (userInvocable: false)
      expect(names).not.toContain('/capture-protocol');
      expect(names).not.toContain('/triage-protocol');
      expect(names).not.toContain('/search-protocol');
    });
  });

  describe('getSkillCommandNames', () => {
    it('should return current user-invocable skill command names', () => {
      const names = getSkillCommandNames();
      expect(names.length).toBeGreaterThan(20);
      // Spot-check key names
      expect(names).toContain('/create-resource');
      expect(names).toContain('/orion-help');
      expect(names).toContain('/task-manage');
      expect(names).toContain('/inbox-triage');
    });
  });
});
