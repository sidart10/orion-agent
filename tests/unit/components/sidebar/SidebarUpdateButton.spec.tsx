import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SidebarUpdateButton } from '@/components/sidebar/SidebarUpdateButton';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { UpdateController } from '@/components/providers/UpdateProvider';

const mocks = vi.hoisted(() => ({
  install: vi.fn(),
  retry: vi.fn(),
  controller: undefined as unknown as UpdateController,
}));

vi.mock('@/components/providers/UpdateProvider', () => ({
  useUpdateController: () => mocks.controller,
}));

const baseState: UpdateController['state'] = {
  status: 'idle',
  currentVersion: '0.1.28',
  updateVersion: null,
  releaseNotes: null,
  publishedAt: null,
  progress: null,
  bytesDownloaded: null,
  bytesTotal: null,
  lastCheckedAt: null,
  lastCheckSource: null,
  hasKnownUpdate: false,
  manualCheckCompleted: false,
  errorKind: null,
  errorSource: null,
  error: null,
};

function renderButton(isCollapsed = false) {
  return render(
    <TooltipProvider>
      <SidebarUpdateButton isCollapsed={isCollapsed} />
    </TooltipProvider>,
  );
}

function setState(overrides: Partial<UpdateController['state']>) {
  const state = { ...baseState, ...overrides };
  mocks.controller = {
    state,
    check: vi.fn(),
    install: mocks.install,
    retry: mocks.retry,
    clearError: vi.fn(),
    checking: state.status === 'checking',
    available: state.status === 'available',
    version: state.updateVersion,
    releaseNotes: state.releaseNotes,
    downloading: state.status === 'downloading',
    progress: state.progress ?? 0,
    downloaded: state.status === 'restarting',
    error: state.error,
    checkForUpdate: vi.fn(),
    installUpdate: mocks.install,
  };
}

describe('SidebarUpdateButton', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setState({});
  });

  it('hides when no update is known', () => {
    renderButton();

    expect(screen.queryByTestId('sidebar-update-button')).not.toBeInTheDocument();
  });

  it('renders the update action and installs on click', async () => {
    const user = userEvent.setup();
    setState({ status: 'available', hasKnownUpdate: true, updateVersion: '0.1.29' });
    renderButton();

    await user.click(screen.getByRole('button', { name: /update/i }));

    expect(mocks.install).toHaveBeenCalledTimes(1);
  });

  it('disables the button while downloading and shows progress', () => {
    setState({ status: 'downloading', hasKnownUpdate: true, progress: 64 });
    renderButton();

    const button = screen.getByTestId('sidebar-update-button');
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent('64%');
  });

  it('shows retry and no manual download after a known update failure', async () => {
    const user = userEvent.setup();
    setState({
      status: 'error',
      hasKnownUpdate: true,
      errorKind: 'install',
      errorSource: 'install',
      error: 'Install failed',
    });
    renderButton();

    await user.click(screen.getByRole('button', { name: /retry update/i }));

    expect(mocks.retry).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('sidebar-update-manual-download')).not.toBeInTheDocument();
  });

  it('uses a compact icon button in collapsed mode', () => {
    setState({ status: 'available', hasKnownUpdate: true, updateVersion: '0.1.29' });
    renderButton(true);

    expect(screen.getByLabelText('Update Orion')).toBeInTheDocument();
  });
});
