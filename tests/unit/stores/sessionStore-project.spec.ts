/**
 * Tests for sessionStore.updateSessionProject action
 * Phase 6: Session Store Sync
 *
 * Verifies:
 * - Updates activeSession projectId and projectName
 * - Updates session type from adhoc to project when linked
 * - Preserves non-adhoc types (daily, project, inbox)
 * - Updates matching session in recentSessions
 * - Handles clearing projectId (unlinking)
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { useSessionStore } from '@/stores/sessionStore';

describe('sessionStore.updateSessionProject', () => {
  beforeEach(() => {
    // Reset store to known state
    useSessionStore.setState({
      activeSession: {
        id: 'session-1',
        conversationId: 'conv-1',
        displayName: 'Test Session',
        type: 'adhoc',
        lastActive: new Date().toISOString(),
        messageCount: 0,
        messages: [],
      },
      recentSessions: [
        {
          id: 'session-1',
          conversationId: 'conv-1',
          displayName: 'Test Session',
          type: 'adhoc',
          lastActive: new Date().toISOString(),
          messageCount: 0,
        },
        {
          id: 'session-2',
          conversationId: 'conv-2',
          displayName: 'Other Session',
          type: 'daily',
          lastActive: new Date().toISOString(),
          messageCount: 5,
        },
      ],
    });
  });

  it('updates activeSession projectId', () => {
    const { updateSessionProject } = useSessionStore.getState();
    updateSessionProject('conv-1', 'proj-123', 'My Project');

    const state = useSessionStore.getState();
    expect(state.activeSession?.projectId).toBe('proj-123');
    expect(state.activeSession?.projectName).toBe('My Project');
  });

  it('updates activeSession type from adhoc to project', () => {
    const { updateSessionProject } = useSessionStore.getState();
    updateSessionProject('conv-1', 'proj-123');

    const state = useSessionStore.getState();
    expect(state.activeSession?.type).toBe('project');
  });

  it('preserves non-adhoc types (daily)', () => {
    useSessionStore.setState({
      activeSession: {
        ...useSessionStore.getState().activeSession!,
        type: 'daily',
      },
    });

    const { updateSessionProject } = useSessionStore.getState();
    updateSessionProject('conv-1', 'proj-123');

    const state = useSessionStore.getState();
    expect(state.activeSession?.type).toBe('daily');
  });

  it('preserves non-adhoc types (inbox)', () => {
    useSessionStore.setState({
      activeSession: {
        ...useSessionStore.getState().activeSession!,
        type: 'inbox',
      },
    });

    const { updateSessionProject } = useSessionStore.getState();
    updateSessionProject('conv-1', 'proj-123');

    const state = useSessionStore.getState();
    expect(state.activeSession?.type).toBe('inbox');
  });

  it('preserves existing project type', () => {
    useSessionStore.setState({
      activeSession: {
        ...useSessionStore.getState().activeSession!,
        type: 'project',
        projectId: 'old-proj',
      },
    });

    const { updateSessionProject } = useSessionStore.getState();
    updateSessionProject('conv-1', 'proj-123', 'New Project');

    const state = useSessionStore.getState();
    expect(state.activeSession?.type).toBe('project');
    expect(state.activeSession?.projectId).toBe('proj-123');
    expect(state.activeSession?.projectName).toBe('New Project');
  });

  it('updates matching session in recentSessions', () => {
    const { updateSessionProject } = useSessionStore.getState();
    updateSessionProject('conv-1', 'proj-123', 'My Project');

    const state = useSessionStore.getState();
    expect(state.recentSessions[0].projectId).toBe('proj-123');
    expect(state.recentSessions[0].projectName).toBe('My Project');
    expect(state.recentSessions[0].type).toBe('project');
  });

  it('does not update non-matching sessions in recentSessions', () => {
    const { updateSessionProject } = useSessionStore.getState();
    updateSessionProject('conv-1', 'proj-123', 'My Project');

    const state = useSessionStore.getState();
    // Second session should be unchanged
    expect(state.recentSessions[1].projectId).toBeUndefined();
    expect(state.recentSessions[1].type).toBe('daily');
  });

  it('handles clearing projectId (unlinking)', () => {
    // First set a project
    useSessionStore.getState().updateSessionProject('conv-1', 'proj-123');
    // Then clear it
    useSessionStore.getState().updateSessionProject('conv-1', null);

    const state = useSessionStore.getState();
    expect(state.activeSession?.projectId).toBeUndefined();
    // Type should stay as 'project' (don't revert to adhoc)
    expect(state.activeSession?.type).toBe('project');
  });

  it('handles projectName being undefined', () => {
    const { updateSessionProject } = useSessionStore.getState();
    updateSessionProject('conv-1', 'proj-123');

    const state = useSessionStore.getState();
    expect(state.activeSession?.projectId).toBe('proj-123');
    expect(state.activeSession?.projectName).toBeUndefined();
  });

  it('does nothing when activeSession does not match conversationId', () => {
    const { updateSessionProject } = useSessionStore.getState();
    updateSessionProject('conv-nonexistent', 'proj-123', 'My Project');

    const state = useSessionStore.getState();
    // activeSession should be unchanged
    expect(state.activeSession?.projectId).toBeUndefined();
    expect(state.activeSession?.type).toBe('adhoc');
  });

  it('does nothing when activeSession is null', () => {
    useSessionStore.setState({ activeSession: null });

    const { updateSessionProject } = useSessionStore.getState();
    updateSessionProject('conv-1', 'proj-123', 'My Project');

    const state = useSessionStore.getState();
    expect(state.activeSession).toBeNull();
  });
});
