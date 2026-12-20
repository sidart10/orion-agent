/**
 * ActivityStreamV3 Component Tests
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ActivityStreamV3 } from '@/components/chat/ActivityStreamV3';
import type { ActivityItem, ToolItem } from '@/components/chat/activity-types';
import { setFeatureFlag, resetFeatureFlags } from '@/lib/feature-flags';

// Mock IconifyIcon
vi.mock('@iconify/react', () => ({
  Icon: ({ icon, className }: { icon: string; className?: string }) => (
    <span data-testid="iconify-icon" data-icon={icon} className={className} />
  ),
}));

describe('ActivityStreamV3', () => {
  beforeEach(() => {
    resetFeatureFlags();
  });

  const createToolItem = (
    id: string,
    name: string,
    status: 'pending' | 'running' | 'complete' | 'error' = 'complete',
    overrides: Partial<ToolItem> = {},
  ): ActivityItem => ({
    id,
    type: 'tool',
    name,
    status,
    timestamp: Date.now(),
    ...overrides,
  });

  const createThinkingItem = (id: string, content: string, isStreaming = false): ActivityItem => ({
    id,
    type: 'thinking',
    content,
    isStreaming,
    timestamp: Date.now(),
  });

  const createSubagentItem = (
    id: string,
    agentType: string,
    status: 'running' | 'complete' = 'complete',
  ): ActivityItem => ({
    id,
    type: 'subagent',
    agentType,
    description: 'Testing',
    status,
    timestamp: Date.now(),
  });

  const createTextItem = (id: string, content: string, isPartial = false): ActivityItem => ({
    id,
    type: 'text',
    content,
    isPartial,
    timestamp: Date.now(),
  });

  describe('rendering', () => {
    it('renders with activity items', () => {
      const items = [createToolItem('1', 'Read')];
      render(<ActivityStreamV3 items={items} isStreaming={false} />);

      expect(screen.getByTestId('activity-stream-v3')).toBeInTheDocument();
    });

    it('returns null when items is empty', () => {
      const { container } = render(<ActivityStreamV3 items={[]} isStreaming={false} />);

      expect(container.firstChild).toBeNull();
    });

    it('does not render a leading status dot (removed for flush alignment)', () => {
      const items = [createToolItem('1', 'Read')];
      render(<ActivityStreamV3 items={items} isStreaming={false} />);

      expect(screen.queryByTestId('status-dot')).not.toBeInTheDocument();
    });
  });

  describe('summary collapse behavior', () => {
    it('renders a clickable activity summary wrapper', () => {
      const items = [createToolItem('1', 'Read')];
      render(<ActivityStreamV3 items={items} isStreaming={false} />);

      expect(screen.getByTestId('activity-summary')).toBeInTheDocument();
      expect(screen.getByTestId('tool-item-v3')).toBeInTheDocument();
    });

    it('can start collapsed for chat panel chains and expand on summary click', () => {
      const items = [
        createThinkingItem('think-1', 'The user is asking me to run two probes.'),
        createToolItem('write-1', 'Write'),
        createToolItem('bash-1', 'Bash'),
      ];
      render(<ActivityStreamV3 items={items} isStreaming={false} defaultCollapsed={true} />);

      expect(screen.getByTestId('activity-summary')).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByTestId('thinking-item-v3')).not.toBeInTheDocument();
      expect(screen.queryByTestId('tool-item-v3')).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId('activity-summary'));

      expect(screen.getByTestId('activity-summary')).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByTestId('thinking-item-v3')).toBeInTheDocument();
      expect(screen.getAllByTestId('tool-item-v3')).toHaveLength(2);
    });

    it('collapses screenshot-shaped thinking/tool floods behind one summary row', () => {
      const base = Date.now();
      const timedTool = (
        id: string,
        name: string,
        offset: number,
        duration: number,
        status: 'complete' | 'error' = 'complete',
      ) =>
        createToolItem(id, name, status, {
          startedAt: base + offset,
          completedAt: base + offset + duration,
          isError: status === 'error',
        });

      const items: ActivityItem[] = [
        createThinkingItem('think-1', '**Planning project details retrieval**'),
        timedTool('mcp-1', 'MCP', 0, 4),
        timedTool('mcp-2', 'MCP', 5, 4),
        timedTool('mcp-3', 'MCP', 10, 6),
        createThinkingItem('think-2', '**Running queries in parallel**'),
        timedTool('profile', 'mcp__orion__user_profile', 20, 15004),
        timedTool('para-1', 'mcp__orion__query_para', 30, 15009),
        timedTool('orion-search', 'mcp__orion__knowledge_search', 40, 15009),
        createThinkingItem('think-3', '**Retrying tool usage**'),
        timedTool('knowledge-search', 'knowledge_search', 50, 15005),
        timedTool('para-2', 'mcp__orion__query_para', 60, 15000),
        createThinkingItem('think-4', '**Troubleshooting server calls**'),
        timedTool('bash-1', 'bash', 70, 245, 'error'),
        createThinkingItem('think-5', '**Exploring CLI Options**'),
        timedTool('bash-2', 'bash', 80, 210, 'error'),
        timedTool('bash-3', 'bash', 90, 218, 'error'),
        createThinkingItem('think-6', '**Exploring memory options**'),
        timedTool('bash-4', 'bash', 100, 116),
        createThinkingItem('think-7', '**Considering task queries**'),
        timedTool('bash-5', 'bash', 110, 1263),
        timedTool('read-1', 'read', 120, 4),
        timedTool('read-2', 'read', 130, 4),
        timedTool('read-3', 'read', 140, 5),
        createThinkingItem('think-8', '**Sorting project entries**'),
      ];

      render(<ActivityStreamV3 items={items} isStreaming={false} defaultCollapsed={true} />);

      const summary = screen.getByTestId('activity-summary');
      expect(summary).toHaveAttribute('aria-expanded', 'false');
      expect(summary).toHaveTextContent(/Thought/);
      expect(summary).toHaveTextContent(/Orion/);
      expect(summary).toHaveTextContent(/command/);

      expect(screen.queryByTestId('thinking-item-v3')).not.toBeInTheDocument();
      expect(screen.queryByTestId('tool-item-v3')).not.toBeInTheDocument();
      expect(screen.queryByText('MCP')).not.toBeInTheDocument();

      fireEvent.click(summary);

      expect(summary).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getAllByTestId('thinking-item-v3').length).toBeGreaterThan(0);
      expect(screen.getAllByTestId('tool-item-v3')).toHaveLength(13);
      expect(screen.getAllByText('Query Para')).toHaveLength(2);
      expect(screen.getByText('User Profile')).toBeInTheDocument();
      expect(screen.getAllByText('bash')).toHaveLength(5);
      expect(screen.queryByText('MCP')).not.toBeInTheDocument();
    });

    it('keeps a parent summary when only hidden plumbing tools are present', () => {
      const items = [createToolItem('mcp-1', 'MCP'), createToolItem('mcp-2', 'MCP')];

      render(<ActivityStreamV3 items={items} isStreaming={false} defaultCollapsed={true} />);

      const summary = screen.getByTestId('activity-summary');
      expect(summary).toHaveTextContent('Activity');
      expect(summary).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByText('MCP')).not.toBeInTheDocument();

      fireEvent.click(summary);

      expect(summary).toHaveAttribute('aria-expanded', 'true');
      expect(screen.queryByTestId('tool-item-v3')).not.toBeInTheDocument();
    });

    it('counts duplicate tool lifecycle entries with the same toolId once in the summary', () => {
      const items = [
        createToolItem('orion-query-1', 'mcp__orion__query_para', 'running'),
        createToolItem('orion-query-1', 'mcp__orion__query_para', 'complete'),
      ];

      render(<ActivityStreamV3 items={items} isStreaming={false} defaultCollapsed={true} />);

      const summary = screen.getByTestId('activity-summary');
      expect(summary).toHaveTextContent('Used Orion');
      expect(summary).not.toHaveTextContent('Used Orion (2x)');
    });

    it('counts repeated visible Orion queries when they have distinct toolIds', () => {
      const items = [
        createToolItem('orion-query-1', 'mcp__orion__query_para'),
        createToolItem('orion-query-2', 'mcp__orion__query_para'),
        createToolItem('orion-search-1', 'mcp__orion__knowledge_search'),
      ];

      render(<ActivityStreamV3 items={items} isStreaming={false} defaultCollapsed={true} />);

      expect(screen.getByTestId('activity-summary')).toHaveTextContent('Used Orion (3x)');
    });

    it('groups Bash and search tools by visible tool count', () => {
      const items = [
        createToolItem('bash-1', 'Bash'),
        createToolItem('grep-1', 'Grep'),
        createToolItem('bash-2', 'Bash'),
        createToolItem('grep-2', 'Grep'),
      ];

      render(<ActivityStreamV3 items={items} isStreaming={false} defaultCollapsed={true} />);

      const summary = screen.getByTestId('activity-summary');
      expect(summary).toHaveTextContent('Ran 2 commands');
      expect(summary).toHaveTextContent('Searched 2 patterns');
    });

    it('excludes hidden plumbing and hook metadata from summary counters', () => {
      const items: ActivityItem[] = [
        createToolItem('read-1', 'Read'),
        {
          id: 'hook-1',
          type: 'hook',
          name: 'session-briefing-hook.mjs',
          hookEventType: 'UserPromptSubmit',
          success: true,
          timestamp: Date.now(),
        },
        createToolItem('mcp-hidden', 'MCP'),
        createToolItem('pi-retry', '__pi_retry__'),
        createToolItem('canvas-1', 'mcp__canvas__open_file'),
        createToolItem('subagent-child-1', 'Bash', 'complete', {
          parentSubagentId: 'subagent_task-1',
        }),
      ];

      render(<ActivityStreamV3 items={items} isStreaming={false} defaultCollapsed={true} />);

      const summary = screen.getByTestId('activity-summary');
      expect(summary).toHaveTextContent('Read 1 file');
      expect(summary).not.toHaveTextContent('MCP');
      expect(summary).not.toHaveTextContent('Canvas');
      expect(summary).not.toHaveTextContent('command');

      fireEvent.click(summary);

      expect(screen.getAllByTestId('tool-item-v3')).toHaveLength(1);
      expect(screen.getByTestId('hook-item-v3')).toBeInTheDocument();
      expect(screen.queryByText('MCP')).not.toBeInTheDocument();
    });
  });

  describe('tool items', () => {
    it('renders tool items', () => {
      const items = [createToolItem('1', 'Read')];
      render(<ActivityStreamV3 items={items} isStreaming={false} />);

      expect(screen.getByTestId('tool-item-v3')).toBeInTheDocument();
    });

    it('renders TodoWriteItem for todowrite tools', () => {
      const items: ActivityItem[] = [
        {
          id: '1',
          type: 'tool',
          name: 'TodoWrite',
          status: 'complete',
          args: '{"todos": [{"text": "item1"}, {"text": "item2"}]}',
          rawInput: { todos: [{ text: 'item1' }, { text: 'item2' }] },
          timestamp: Date.now(),
        },
      ];
      render(<ActivityStreamV3 items={items} isStreaming={false} />);

      expect(screen.getByTestId('todo-write-item')).toBeInTheDocument();
      expect(screen.getByText('- 2 items')).toBeInTheDocument();
    });
  });

  describe('thinking items', () => {
    it('renders thinking items', () => {
      const items = [createThinkingItem('1', 'Analyzing code...')];
      render(<ActivityStreamV3 items={items} isStreaming={false} />);

      // Updated to ThinkingItemV3 which uses thinking-item-v3 testId
      expect(screen.getByTestId('thinking-item-v3')).toBeInTheDocument();
    });
  });

  describe('subagent items', () => {
    it('renders subagent items', () => {
      const items = [createSubagentItem('1', 'scout')];
      render(<ActivityStreamV3 items={items} isStreaming={false} />);

      expect(screen.getByTestId('subagent-item-v3')).toBeInTheDocument();
    });

    it('shows token count when provided', () => {
      const items: ActivityItem[] = [
        {
          id: '1',
          type: 'subagent',
          agentType: 'scout',
          description: 'Exploring',
          status: 'complete',
          tokensUsed: 4500,
          timestamp: Date.now(),
        },
      ];
      render(<ActivityStreamV3 items={items} isStreaming={false} />);

      expect(screen.getByTestId('token-count')).toHaveTextContent('~4.5k');
    });

    it('hides the Pi spawn_subagent tool row when its subagent card exists', () => {
      // Pi emits BOTH a spawn_subagent toolStart and a subagentStart sharing the
      // same toolId. The card is the canonical render of the agent working; the
      // raw spawn_subagent tool row must be suppressed (parity with Claude Task).
      const items: ActivityItem[] = [
        createToolItem('disp-1', 'spawn_subagent', 'running'),
        createSubagentItem('subagent_disp-1', 'librarian', 'running'),
      ];
      render(<ActivityStreamV3 items={items} isStreaming={false} />);

      expect(screen.getByTestId('subagent-item-v3')).toBeInTheDocument();
      expect(screen.queryByTestId('tool-item-v3')).not.toBeInTheDocument();
    });

    it('hides the Claude Task tool row when its subagent card exists', () => {
      const items: ActivityItem[] = [
        createToolItem('disp-2', 'Task', 'running'),
        createSubagentItem('subagent_disp-2', 'scout', 'running'),
      ];
      render(<ActivityStreamV3 items={items} isStreaming={false} />);

      expect(screen.getByTestId('subagent-item-v3')).toBeInTheDocument();
      expect(screen.queryByTestId('tool-item-v3')).not.toBeInTheDocument();
    });

    it('still shows a spawn_subagent tool row when no subagent card exists yet', () => {
      // Safety: the guard only suppresses when the matching card is present.
      const items = [createToolItem('disp-3', 'spawn_subagent', 'running')];
      render(<ActivityStreamV3 items={items} isStreaming={false} />);

      expect(screen.getByTestId('tool-item-v3')).toBeInTheDocument();
    });
  });

  describe('hook items', () => {
    it('renders hook items', () => {
      const items: ActivityItem[] = [
        {
          id: '1',
          type: 'hook',
          name: 'memory-awareness.mjs',
          success: true,
          timestamp: Date.now(),
        },
      ];
      render(<ActivityStreamV3 items={items} isStreaming={false} />);

      expect(screen.getByTestId('hook-item-v3')).toBeInTheDocument();
    });
  });

  describe('permission items', () => {
    it('does not render permission when floating permissions enabled', () => {
      setFeatureFlag('ENABLE_FLOATING_PERMISSIONS', true);

      const items: ActivityItem[] = [
        {
          id: '1',
          type: 'permission',
          requestId: 'req1',
          toolName: 'Bash',
          input: { command: 'rm -rf /' },
          dangerLevel: 'high',
          timestamp: Date.now(),
        },
      ];
      render(<ActivityStreamV3 items={items} isStreaming={false} />);

      expect(screen.queryByTestId('permission-item')).not.toBeInTheDocument();
    });

    it('renders permission when floating permissions disabled', () => {
      setFeatureFlag('ENABLE_FLOATING_PERMISSIONS', false);

      const items: ActivityItem[] = [
        {
          id: '1',
          type: 'permission',
          requestId: 'req1',
          toolName: 'Bash',
          input: { command: 'ls' },
          dangerLevel: 'low',
          timestamp: Date.now(),
        },
      ];
      render(<ActivityStreamV3 items={items} isStreaming={false} />);

      expect(screen.getByTestId('permission-item')).toBeInTheDocument();
    });
  });

  describe('text items (now handled by AgentMessage segmentation)', () => {
    it('ignores text items - they are rendered by AgentMessage via segmentation', () => {
      const items: ActivityItem[] = [
        {
          id: '1',
          type: 'text',
          content: 'Hello world',
          timestamp: Date.now(),
        },
      ];
      render(<ActivityStreamV3 items={items} isStreaming={false} />);

      // Text items should NOT render in ActivityStreamV3 anymore
      // They are handled by AgentMessage via segmentActivityStream
      expect(screen.queryByTestId('inline-text-bubble')).not.toBeInTheDocument();
      expect(screen.queryByText('Hello world')).not.toBeInTheDocument();
    });
  });

  describe('external tool logos', () => {
    it('shows external tool logos in summary', () => {
      const items = [createToolItem('1', 'slack_search')];
      render(<ActivityStreamV3 items={items} isStreaming={false} />);

      const icons = screen.getAllByTestId('iconify-icon');
      expect(icons.some((icon) => icon.getAttribute('data-icon') === 'logos:slack-icon')).toBe(
        true,
      );
    });
  });

  describe('callbacks', () => {
    it('does not render view-sidebar-link for TodoWrite (removed in Phase 2)', () => {
      const items: ActivityItem[] = [
        {
          id: '1',
          type: 'tool',
          name: 'TodoWrite',
          status: 'complete',
          args: '{"todos": []}',
          timestamp: Date.now(),
        },
      ];
      render(<ActivityStreamV3 items={items} isStreaming={false} />);

      // Phase 2 Redesign: view-sidebar-link is removed
      expect(screen.queryByTestId('view-sidebar-link')).not.toBeInTheDocument();
    });
  });

  describe('sidebar scroll (AS-070)', () => {
    it('AS-070: "view in sidebar" link removed in Phase 2 redesign', () => {
      const items: ActivityItem[] = [
        {
          id: '1',
          type: 'tool',
          name: 'TodoWrite',
          status: 'complete',
          args: '{"todos": [{"content": "Task 1", "status": "pending"}]}',
          timestamp: Date.now(),
        },
      ];

      render(<ActivityStreamV3 items={items} isStreaming={false} />);

      // Phase 2 Redesign: "view in sidebar" link no longer exists
      expect(screen.queryByTestId('view-sidebar-link')).not.toBeInTheDocument();
      expect(screen.queryByText('view in sidebar')).not.toBeInTheDocument();
    });
  });

  describe('className', () => {
    it('applies custom className', () => {
      const items = [createToolItem('1', 'Read')];
      render(<ActivityStreamV3 items={items} isStreaming={false} className="mt-4" />);

      expect(screen.getByTestId('activity-stream-v3')).toHaveClass('mt-4');
    });
  });

  describe('text items (defensive - now handled by AgentMessage)', () => {
    // Text items are now rendered by AgentMessage via segmentActivityStream
    // ActivityStreamV3 should ignore any text items passed to it

    it('ignores text items passed directly (defensive)', () => {
      const items = [createTextItem('1', 'Let me help you with that.')];
      render(<ActivityStreamV3 items={items} isStreaming={false} />);

      // Text items should NOT render - AgentMessage handles text via segmentation
      expect(screen.queryByTestId('inline-text-bubble')).not.toBeInTheDocument();
    });

    it('renders tools even when mixed with text items (text ignored)', () => {
      const items: ActivityItem[] = [
        createTextItem('1', 'Let me read that file.'),
        createToolItem('2', 'Read'),
        createTextItem('3', 'Found the issue.'),
        createToolItem('4', 'Edit'),
      ];
      render(<ActivityStreamV3 items={items} isStreaming={false} />);

      // Text items should NOT render
      expect(screen.queryByTestId('inline-text-bubble')).not.toBeInTheDocument();
      expect(screen.queryByText('Let me read that file.')).not.toBeInTheDocument();

      // Tool items SHOULD render
      expect(screen.getAllByTestId('tool-item-v3')).toHaveLength(2);
    });
  });

  describe('canvas tool visibility', () => {
    it('hides completed canvas tool calls (canvas itself is the UI)', () => {
      const items: ActivityItem[] = [
        {
          id: 'canvas-1',
          type: 'tool',
          name: 'mcp__canvas__open_file',
          status: 'complete',
          result: JSON.stringify({
            action: 'open_file',
            filePath: '/tmp/test.md',
            message: 'test.md',
          }),
          timestamp: Date.now(),
        },
      ];
      const { container } = render(<ActivityStreamV3 items={items} isStreaming={false} />);

      // Completed canvas tools should return null (not render CanvasToolBar)
      expect(container.querySelector('[role="button"]')).not.toBeInTheDocument();
      expect(screen.queryByText('test.md')).not.toBeInTheDocument();
      expect(screen.queryByText('Opening test.md...')).not.toBeInTheDocument();
    });

    it('hides running canvas tool calls too (canvas shows its own progress)', () => {
      const items: ActivityItem[] = [
        {
          id: 'canvas-2',
          type: 'tool',
          name: 'mcp__canvas__open_file',
          status: 'running',
          timestamp: Date.now(),
        },
      ];
      const { container } = render(<ActivityStreamV3 items={items} isStreaming={false} />);

      // Running canvas tools are ALSO invisible in the stream — the canvas panel
      // opens via useCanvasToolInterceptor and shows content building in real time.
      // The inline CanvasToolBar was removed in cbc98624; the switch returns null
      // for any mcp__canvas__ tool regardless of status.
      expect(screen.queryByText(/Opening/)).not.toBeInTheDocument();
      expect(container.querySelector('[role="button"]')).not.toBeInTheDocument();
    });
  });

  describe('question items (answer label lookup)', () => {
    it('shows completed questions as a collapsed answered line (resolves option label)', () => {
      const questionItem: ActivityItem = {
        id: 'q1',
        type: 'question',
        requestId: 'req_q1',
        timestamp: Date.now(),
        questions: [
          {
            index: 0,
            question: 'What is your favorite?',
            header: 'Favorite',
            options: [
              { value: 'q0_opt1', label: 'Golden Gate Park', description: '' },
              { value: 'q0_opt2', label: 'Fishermans Wharf', description: '' },
            ],
            multiSelect: false,
          },
        ],
        currentIndex: 0,
        // Keyed by question TEXT — the runtime contract (useSessionIPC builds
        // allAnswers[question.question]; the old 'q_0' fixture only passed
        // via the removed first-value fallback).
        answers: { 'What is your favorite?': 'q0_opt1' },
        status: 'completed',
      };
      render(<ActivityStreamV3 items={[questionItem]} isStreaming={false} />);

      // Completed questions now collapse to an inline "Answered → {label}" line
      // (mockup state 4). The stored option value is resolved to its label.
      expect(screen.getByTestId('question-item-v3')).toBeInTheDocument();
      expect(screen.getByText(/Answered/)).toBeInTheDocument();
      expect(screen.getByText(/→ Golden Gate Park/)).toBeInTheDocument();
    });

    it('renders one Q→A line per question with per-question skipped inference (D8)', () => {
      const questionItem: ActivityItem = {
        id: 'q_multi',
        type: 'question',
        requestId: 'req_q_multi',
        timestamp: Date.now(),
        questions: [
          {
            index: 0,
            question: 'Pick a framework',
            header: 'Framework',
            options: [
              { value: 'q0_opt0', label: 'React', description: '' },
              { value: 'q0_opt1', label: 'Vue', description: '' },
            ],
            multiSelect: false,
          },
          {
            index: 1,
            question: 'Pick a bundler',
            header: 'Bundler',
            options: [
              { value: 'q1_opt0', label: 'Vite', description: '' },
              { value: 'q1_opt1', label: 'Webpack', description: '' },
            ],
            multiSelect: false,
          },
        ],
        currentIndex: 1,
        // Mid-flow skip: Q1 answered, then Skip stamps '' for the rest and
        // marks the whole request 'skipped' (request-level only).
        answers: { 'Pick a framework': 'q0_opt0', 'Pick a bundler': '' },
        status: 'skipped',
      };
      render(<ActivityStreamV3 items={[questionItem]} isStreaming={false} />);

      const lines = screen.getAllByTestId('question-item-v3');
      expect(lines).toHaveLength(2);
      // Q1: answered — option value resolved to its label
      expect(screen.getByText(/Answered/)).toBeInTheDocument();
      expect(screen.getByText(/→ React/)).toBeInTheDocument();
      // Q2: empty-string answer → per-question skipped
      expect(screen.getByText(/Skipped/)).toBeInTheDocument();
      expect(screen.getByText(/Pick a bundler/)).toBeInTheDocument();
    });

    it('shows pending questions in activity stream', () => {
      const questionItem: ActivityItem = {
        id: 'q1',
        type: 'question',
        requestId: 'req_q1_pending',
        timestamp: Date.now(),
        questions: [
          {
            index: 0,
            question: 'What is your preference?',
            header: 'Preference',
            options: [{ value: 'opt_a', label: 'Option A', description: '' }],
            multiSelect: false,
          },
        ],
        currentIndex: 0,
        answers: {},
        status: 'pending',
      };
      render(<ActivityStreamV3 items={[questionItem]} isStreaming={false} />);

      // Pending questions SHOULD render
      expect(screen.getByTestId('question-item-v3')).toBeInTheDocument();
      expect(screen.getByText(/Preference/)).toBeInTheDocument();
    });
  });
});
