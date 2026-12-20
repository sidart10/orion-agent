/**
 * AutomationsArchiveSection tests (settings-v3 Phase 1 — Archive Rules
 * completion).
 *
 * Pins the fixes shipped with the multi-rule/enable/honesty pass:
 *   - Multi-rule rendering: the cornerstone card binds the OLDEST rule of a
 *     category (server order is created_at DESC), newer rules render below as
 *     their own named cards — a custom rule no longer shadows the cornerstone.
 *   - The enable toggle is a REAL off switch: toggling off persists
 *     `enabled: false` (Rust maps it to status='paused').
 *   - Sessions card: enabling with no persisted rule sends archiveDaysIdle 1
 *     (Rust rejects < 1; the engine ignores timing for session rules anyway).
 *   - Areas card: idle-stretch select (1 week / 4 weeks / 3 months, plus a
 *     passthrough option for any other persisted value — no silent rewrite).
 *   - Footer "View Archive hub" ghost button renders ONLY when the prop is
 *     wired, and calls it.
 *   - Custom-rule row copy is honest — the "Orion drafts it" fiction is gone.
 *
 * Uses the REAL archiveStore with the IPC layer mocked (same strategy as
 * tests/unit/components/archive/archive-store.spec.ts).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

vi.mock('@/lib/ipc/archive', () => ({
  listArchivedItems: vi.fn(),
  getStaleCandidates: vi.fn(),
  getAutoArchiveRules: vi.fn(),
  archiveItem: vi.fn(),
  restoreFromArchive: vi.fn(),
  saveAutoArchiveRule: vi.fn(),
}));

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { getAutoArchiveRules, getStaleCandidates, saveAutoArchiveRule } from '@/lib/ipc/archive';
import { useArchiveStore } from '@/stores/archiveStore';
import type { ArchiveRule } from '@/types/archive';
import { AutomationsArchiveSection } from '@/components/settings/AutomationsArchiveSection';

const getAutoArchiveRulesMock = vi.mocked(getAutoArchiveRules);
const getStaleCandidatesMock = vi.mocked(getStaleCandidates);
const saveAutoArchiveRuleMock = vi.mocked(saveAutoArchiveRule);

function makeRule(overrides: Partial<ArchiveRule> = {}): ArchiveRule {
  return {
    id: 'ap_rule_1',
    name: 'Archive superseded resources',
    archiveCategory: 'resource',
    archiveDaysIdle: 30,
    mode: 'suggest',
    enabled: true,
    createdAt: '2026-06-01T00:00:00Z',
    updatedAt: '2026-06-01T00:00:00Z',
    ...overrides,
  };
}

describe('AutomationsArchiveSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useArchiveStore.getState().reset();
    getAutoArchiveRulesMock.mockResolvedValue([]);
    getStaleCandidatesMock.mockResolvedValue([]);
    saveAutoArchiveRuleMock.mockResolvedValue(makeRule());
  });

  it('two resource rules: cornerstone binds the OLDEST, the newer renders as its own named card', async () => {
    // Server order is created_at DESC — the newer custom rule comes FIRST.
    getAutoArchiveRulesMock.mockResolvedValue([
      makeRule({
        id: 'ap_custom_new',
        name: 'My custom rule',
        enabled: false,
        createdAt: '2026-07-01T00:00:00Z',
      }),
      makeRule({
        id: 'ap_cornerstone_old',
        name: 'Archive superseded resources',
        enabled: true,
        createdAt: '2026-06-01T00:00:00Z',
      }),
    ]);

    render(<AutomationsArchiveSection />);

    // The newer rule gets its OWN card titled by rule.name.
    await waitFor(() => {
      expect(screen.getByText('My custom rule')).toBeInTheDocument();
    });
    // The cornerstone card still shows the canned Resources title.
    expect(screen.getByText('Archive superseded versions')).toBeInTheDocument();

    // Binding check: the cornerstone toggle reflects the OLDEST rule's state
    // (enabled), the custom card reflects its own (disabled).
    const cornerstoneToggle = screen.getByRole('switch', {
      name: 'Enable rule: Archive superseded versions',
    });
    const customToggle = screen.getByRole('switch', {
      name: 'Enable rule: My custom rule',
    });
    expect(cornerstoneToggle).toHaveAttribute('aria-checked', 'true');
    expect(customToggle).toHaveAttribute('aria-checked', 'false');
  });

  it('toggling a rule OFF persists enabled: false', async () => {
    getAutoArchiveRulesMock.mockResolvedValue([makeRule({ id: 'ap_res', enabled: true })]);
    render(<AutomationsArchiveSection />);

    const toggle = await screen.findByRole('switch', {
      name: 'Enable rule: Archive superseded versions',
    });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(saveAutoArchiveRuleMock).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'ap_res', enabled: false }),
      );
    });
  });

  it('pausing an AUTO rule keeps explicitUserOptIn=true so the Rust gate accepts it', async () => {
    // Regression: assert_auto_opt_in fires on EVERY auto save, not just the
    // flip — pausing must re-assert the already-recorded consent or Rust
    // rejects the save and the off switch silently fails.
    getAutoArchiveRulesMock.mockResolvedValue([
      makeRule({ id: 'ap_auto', mode: 'auto', enabled: true }),
    ]);
    render(<AutomationsArchiveSection />);

    const toggle = await screen.findByRole('switch', {
      name: 'Enable rule: Archive superseded versions',
    });
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(saveAutoArchiveRuleMock).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'ap_auto',
          enabled: false,
          acceptanceMode: 'auto',
          explicitUserOptIn: true,
        }),
      );
    });
  });

  it('a lone custom rule renders as its OWN card — it never impersonates the cornerstone', async () => {
    // Regression: with no persisted canned rule, a custom rule must not be
    // absorbed into the cornerstone card (its name would vanish under the
    // canned title and the canned rule could never be created).
    getAutoArchiveRulesMock.mockResolvedValue([
      makeRule({ id: 'ap_custom_only', name: 'My lonely custom rule', enabled: true }),
    ]);
    render(<AutomationsArchiveSection />);

    await waitFor(() => {
      expect(screen.getByText('My lonely custom rule')).toBeInTheDocument();
    });
    // Cornerstone card shows unpersisted defaults (toggle off) — NOT the
    // custom rule's enabled state.
    const cornerstoneToggle = screen.getByRole('switch', {
      name: 'Enable rule: Archive superseded versions',
    });
    expect(cornerstoneToggle).toHaveAttribute('aria-checked', 'false');
    const customToggle = screen.getByRole('switch', {
      name: 'Enable rule: My lonely custom rule',
    });
    expect(customToggle).toHaveAttribute('aria-checked', 'true');
  });

  it('enabling the Sessions card with no persisted rule sends archiveDaysIdle 1', async () => {
    render(<AutomationsArchiveSection />);

    const toggle = await screen.findByRole('switch', {
      name: 'Enable rule: Archive sessions from closed projects',
    });
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(saveAutoArchiveRuleMock).toHaveBeenCalledWith(
        expect.objectContaining({
          archiveCategory: 'session',
          archiveDaysIdle: 1,
          enabled: true,
        }),
      );
    });
  });

  it('Areas card renders the idle-stretch select with the three presets', async () => {
    getAutoArchiveRulesMock.mockResolvedValue([
      makeRule({
        id: 'ap_area',
        name: 'Archive idle areas',
        archiveCategory: 'area',
        archiveDaysIdle: 28,
        enabled: true,
      }),
    ]);
    render(<AutomationsArchiveSection />);

    const select = await screen.findByRole('combobox', {
      name: /Idle stretch before archiving/,
    });
    const options = within(select).getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual([
      '1 week idle',
      '4 weeks idle',
      '3 months idle',
    ]);
    expect(select).toHaveValue('28');

    fireEvent.change(select, { target: { value: '7' } });
    await waitFor(() => {
      expect(saveAutoArchiveRuleMock).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'ap_area', archiveDaysIdle: 7 }),
      );
    });
  });

  it('a persisted Areas value outside the presets renders as its own option (no silent rewrite)', async () => {
    getAutoArchiveRulesMock.mockResolvedValue([
      makeRule({
        id: 'ap_area_odd',
        name: 'Archive idle areas',
        archiveCategory: 'area',
        archiveDaysIdle: 45,
        enabled: true,
      }),
    ]);
    render(<AutomationsArchiveSection />);

    const select = await screen.findByRole('combobox', {
      name: /Idle stretch before archiving/,
    });
    expect(within(select).getByRole('option', { name: '45 days idle' })).toBeInTheDocument();
    expect(select).toHaveValue('45');
  });

  it('renders the View Archive hub button ONLY when the prop is provided, and calls it', async () => {
    const onViewArchiveHub = vi.fn();
    const { unmount } = render(<AutomationsArchiveSection onViewArchiveHub={onViewArchiveHub} />);

    const hubButton = screen.getByTestId('view-archive-hub');
    fireEvent.click(hubButton);
    expect(onViewArchiveHub).toHaveBeenCalledOnce();
    unmount();

    // Never a dead button — absent when un-wired.
    render(<AutomationsArchiveSection />);
    expect(screen.queryByTestId('view-archive-hub')).not.toBeInTheDocument();
  });

  it('custom-rule row carries the honest copy — no "Orion drafts it" fiction', () => {
    render(<AutomationsArchiveSection />);

    expect(screen.getByPlaceholderText('Name a custom Resources rule…')).toBeInTheDocument();
    expect(
      screen.getByText(
        /Creates a Resources rule that suggests archiving items idle 30\+ days\. It appears below once created\./,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Orion drafts it/)).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Orion drafts it/)).not.toBeInTheDocument();
  });

  it('adding a custom rule saves a Suggest-mode Resources rule named by the typed text', async () => {
    render(<AutomationsArchiveSection />);

    const input = screen.getByPlaceholderText('Name a custom Resources rule…');
    fireEvent.change(input, { target: { value: 'Old design exports' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => {
      expect(saveAutoArchiveRuleMock).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Old design exports',
          archiveCategory: 'resource',
          archiveDaysIdle: 30,
          acceptanceMode: 'suggest',
          explicitUserOptIn: false,
        }),
      );
    });
  });
});
