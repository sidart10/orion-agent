import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';

const mockGetSkillManifest = vi.fn();
const mockGetAgentManifest = vi.fn();
const mockGetHookManifest = vi.fn();
const mockToggleSkill = vi.fn();
const mockListUserSkills = vi.fn();
const mockListHooks = vi.fn();
const mockCustomizeBuiltinSkill = vi.fn();
const mockReadCapabilityContent = vi.fn();
const mockStartSkillInChat = vi.fn();

vi.mock('@/lib/slash-commands/generated-registry', () => ({
  COMMAND_REGISTRY: [
    {
      name: '/capture-url',
      description: 'Capture a URL into the vault.',
      category: 'skill',
      source: 'skill',
      dbCategory: 'workflow',
      priority: 500,
      enabled: true,
    },
    {
      name: '/skill-creator',
      description: 'Create and edit skills.',
      category: 'skill',
      source: 'skill',
      dbCategory: 'workflow',
      priority: 500,
      enabled: true,
    },
    {
      name: '/canvas-patterns',
      description: 'Internal HTML Canvas quality guidance.',
      category: 'skill',
      source: 'skill',
      dbCategory: 'workflow',
      priority: 500,
      enabled: true,
      userInvocable: false,
    },
  ],
}));

vi.mock('@/lib/agents/generated-agent-registry', () => ({
  AGENT_REGISTRY: [],
}));

vi.mock('@/lib/ipc/skills', () => ({
  getSkillManifest: () => mockGetSkillManifest(),
  getAgentManifest: () => mockGetAgentManifest(),
  getHookManifest: () => mockGetHookManifest(),
  toggleSkill: (...args: unknown[]) => mockToggleSkill(...args),
  listUserSkills: () => mockListUserSkills(),
  listHooks: () => mockListHooks(),
  customizeBuiltinSkill: (...args: unknown[]) => mockCustomizeBuiltinSkill(...args),
}));

vi.mock('@/lib/ipc/capability', () => ({
  readCapabilityContent: (...args: unknown[]) => mockReadCapabilityContent(...args),
}));

vi.mock('@/components/markdown/CapabilityFileViewer', () => ({
  CapabilityFileViewer: ({ editable, rightSlot }: { editable: boolean; rightSlot?: ReactNode }) => (
    <div data-testid="capability-file-viewer" data-editable={String(editable)}>
      {rightSlot}
    </div>
  ),
}));

vi.mock('@/components/studio/SkillFileTree', () => ({
  SkillFileTree: () => <div data-testid="skill-file-tree" />,
}));

vi.mock('@/lib/studio/studioActions', () => ({
  STUDIO_SKILLS: {
    newSkill: '/skill-creator',
    editSkill: (name: string) => `/skill-creator ${name}`,
  },
  startSkillInChat: (...args: unknown[]) => mockStartSkillInChat(...args),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

import { SkillsTab } from '@/components/studio/SkillsTab';
import { SkillWorkspace } from '@/components/studio/SkillWorkspace';
import { useResourceConfigStore } from '@/stores/resourceConfigStore';
import { useStudioStore } from '@/stores/studioStore';
import type { StudioSkill } from '@/components/studio/skillIdentity';

function resetStores() {
  useResourceConfigStore.setState({
    skills: [],
    agents: [],
    hooks: [],
    loading: false,
    initialized: false,
  });
  useStudioStore.getState().reset();
  useStudioStore.getState().setActiveTab('skills');
}

function setupIpc({
  disabled = [],
  userSkills = [],
}: {
  disabled?: string[];
  userSkills?: Array<{ name: string; description: string }>;
} = {}) {
  mockGetSkillManifest.mockResolvedValue(disabled);
  mockGetAgentManifest.mockResolvedValue([]);
  mockGetHookManifest.mockResolvedValue([]);
  mockListUserSkills.mockResolvedValue(userSkills);
  mockListHooks.mockResolvedValue([]);
  mockToggleSkill.mockResolvedValue(undefined);
  mockCustomizeBuiltinSkill.mockResolvedValue(undefined);
  mockReadCapabilityContent.mockResolvedValue(
    '---\ndescription: Capture a URL into the vault.\nversion: 1.0.0\n---\n# Capture URL\n',
  );
  mockStartSkillInChat.mockResolvedValue(undefined);
}

describe('SkillsTab executable workflows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStores();
    setupIpc();
  });

  it('does not expose the resource catalog as a nested skill surface', async () => {
    render(<SkillsTab />);

    expect(await screen.findByTestId('skill-row-capture-url')).toBeInTheDocument();
    expect(screen.queryByTestId('skill-row-dashboard')).not.toBeInTheDocument();
    expect(screen.queryByTestId('skill-row-canvas-patterns')).not.toBeInTheDocument();
    expect(screen.queryByTestId('skills-surface-toggle')).not.toBeInTheDocument();
    expect(screen.queryByText('Templates')).not.toBeInTheDocument();
  });

  it('shows disabled skill state and toggles through resourceConfigStore', async () => {
    setupIpc({ disabled: ['capture-url'] });
    const user = userEvent.setup();
    render(<SkillsTab />);

    expect(await screen.findByTestId('skill-row-capture-url')).toHaveTextContent('Off');
    expect(await screen.findByTestId('skill-enabled-state')).toHaveTextContent('Disabled');

    await user.click(screen.getByRole('switch', { name: 'Enable capture-url' }));

    await waitFor(() => {
      expect(mockToggleSkill).toHaveBeenCalledWith('capture-url', true);
    });
  });
});

describe('SkillWorkspace built-in customization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStores();
    setupIpc();
  });

  it('keeps bundled skills read-only until copied into the vault', async () => {
    const user = userEvent.setup();
    const skill: StudioSkill = {
      slug: 'capture-url',
      name: 'capture-url',
      description: 'Capture a URL into the vault.',
      source: 'bundled',
      editable: false,
      enabled: true,
      identityColor: '#C7A15A',
      version: '1.0.0',
    };

    render(<SkillWorkspace skill={skill} />);

    expect(await screen.findByText('Built-in')).toBeInTheDocument();
    expect(await screen.findByTestId('capability-file-viewer')).toHaveAttribute(
      'data-editable',
      'false',
    );

    await user.click(screen.getByRole('button', { name: 'Edit' }));

    await waitFor(() => {
      expect(mockCustomizeBuiltinSkill).toHaveBeenCalledWith('capture-url');
    });
  });
});
