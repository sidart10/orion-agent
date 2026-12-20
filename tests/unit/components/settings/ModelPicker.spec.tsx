/**
 * Tests for ModelPicker (IMPL-007)
 *
 * Covers:
 * - Loads current preference on mount
 * - Calls setPreference on selection
 * - Greys unavailable models, surfaces "Configure {provider} key"
 * - Selecting an unavailable model still saves + toasts a warning
 * - "Show all" expander reveals all models
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';

vi.mock('@/lib/ipc/preferences', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/ipc/preferences')>('@/lib/ipc/preferences');
  return {
    ...actual,
    getPreference: vi.fn(),
    setPreference: vi.fn(),
  };
});

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  },
}));

// Mock the Ollama Zustand store so the preset='all-ollama' branch can be
// driven from tests. We replace the hook with a selector-aware function so
// `useOllamaStore((s) => s.models)` etc. return our mock state.
let __ollamaMockState: {
  models: Array<{
    name: string;
    size: number;
    modifiedAt: string;
    details: {
      format: string;
      family: string;
      parameterSize: string;
      quantizationLevel: string;
    };
  }>;
  endpoint: string;
  status: 'unknown' | 'not_installed' | 'connected' | 'error';
} = {
  models: [],
  endpoint: 'http://localhost:11434',
  status: 'connected',
};

vi.mock('@/stores/ollamaStore', () => ({
  useOllamaStore: <T,>(selector: (s: typeof __ollamaMockState) => T): T =>
    selector(__ollamaMockState),
}));

import { ModelPicker, matchesEngineFilter } from '@/components/settings/ModelPicker';
import { __resetAvailableModelsCacheForTests } from '@/hooks/useAvailableModels';
import { getPreference, setPreference, PREFERENCE_KEYS } from '@/lib/ipc/preferences';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';

beforeEach(() => {
  vi.clearAllMocks();
  // The hook caches configured providers module-wide (30s TTL) — without a
  // reset, a prior test's ['claude','google'] leaks into unavailable-model tests.
  __resetAvailableModelsCacheForTests();
  vi.mocked(getPreference).mockResolvedValue(null);
  vi.mocked(setPreference).mockResolvedValue(undefined);
  // Reset Ollama mock state so each test gets a clean baseline.
  __ollamaMockState = {
    models: [],
    endpoint: 'http://localhost:11434',
    status: 'connected',
  };
});

afterEach(() => {
  vi.resetAllMocks();
});

function renderHeartbeatPicker(
  opts: { configured: string[] } = { configured: ['claude', 'google'] },
) {
  vi.mocked(invoke).mockImplementation(async (cmd: string) => {
    if (cmd === 'check_app_config') {
      return { configuredProviders: opts.configured };
    }
    return undefined;
  });
  return render(
    <ModelPicker
      label="Heartbeat"
      description="reviews entities"
      prefKey={PREFERENCE_KEYS.HEARTBEAT_MODEL}
      defaultModelId="google/gemini-2.5-flash"
    />,
  );
}

describe('ModelPicker', () => {
  it('loads the persisted preference on mount and shows it in the trigger', async () => {
    vi.mocked(getPreference).mockResolvedValue('claude-haiku-4-5-20251001');
    renderHeartbeatPicker();

    await waitFor(() => {
      const trigger = screen.getByTestId(`modelpicker-trigger-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`);
      expect(trigger).toHaveTextContent(/Claude/i);
      expect(trigger).toHaveTextContent(/Haiku/i);
    });
  });

  it('falls back to the defaultModelId when no preference is set', async () => {
    vi.mocked(getPreference).mockResolvedValue(null);
    renderHeartbeatPicker();

    await waitFor(() => {
      const trigger = screen.getByTestId(`modelpicker-trigger-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`);
      expect(trigger).toHaveTextContent(/Gemini/i);
    });
  });

  it('opens the dropdown on trigger click and shows the listbox', async () => {
    const user = userEvent.setup();
    renderHeartbeatPicker();
    const trigger = await screen.findByTestId(
      `modelpicker-trigger-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
    );
    await user.click(trigger);
    expect(
      screen.getByTestId(`modelpicker-listbox-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`),
    ).toBeInTheDocument();
  });

  it('saves the preference and toasts success when picking an available model', async () => {
    const user = userEvent.setup();
    renderHeartbeatPicker({ configured: ['claude', 'google'] });

    const trigger = await screen.findByTestId(
      `modelpicker-trigger-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
    );
    await user.click(trigger);

    const option = await screen.findByTestId(
      `modelpicker-option-${PREFERENCE_KEYS.HEARTBEAT_MODEL}-google/gemini-2.5-flash`,
    );
    expect(option).toHaveAttribute('data-available', 'true');
    await user.click(option);

    await waitFor(() => {
      expect(setPreference).toHaveBeenCalledWith(
        PREFERENCE_KEYS.HEARTBEAT_MODEL,
        'google/gemini-2.5-flash',
      );
    });
    expect(toast.success).toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('shows unavailable models with a "Configure {provider} key" hint', async () => {
    const user = userEvent.setup();
    renderHeartbeatPicker({ configured: ['claude'] }); // no google → flash unavailable

    const trigger = await screen.findByTestId(
      `modelpicker-trigger-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
    );
    await user.click(trigger);

    // Need to expand "Show all" so all models show; but cheap-tier google flash should already be visible
    const flashOption = await screen.findByTestId(
      `modelpicker-option-${PREFERENCE_KEYS.HEARTBEAT_MODEL}-google/gemini-2.5-flash`,
    );
    expect(flashOption).toHaveAttribute('data-available', 'false');
    expect(
      screen.getByTestId(
        `modelpicker-missing-${PREFERENCE_KEYS.HEARTBEAT_MODEL}-google/gemini-2.5-flash`,
      ),
    ).toHaveTextContent(/Configure Google AI key/i);
  });

  it('still saves the preference + toasts a warning when picking an unavailable model', async () => {
    const user = userEvent.setup();
    const onConfigureCredentials = vi.fn();
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'check_app_config') return { configuredProviders: ['claude'] };
      return undefined;
    });

    render(
      <ModelPicker
        label="Heartbeat"
        prefKey={PREFERENCE_KEYS.HEARTBEAT_MODEL}
        defaultModelId="google/gemini-2.5-flash"
        onConfigureCredentials={onConfigureCredentials}
      />,
    );

    const trigger = await screen.findByTestId(
      `modelpicker-trigger-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
    );
    await user.click(trigger);

    const flashOption = await screen.findByTestId(
      `modelpicker-option-${PREFERENCE_KEYS.HEARTBEAT_MODEL}-google/gemini-2.5-flash`,
    );
    await user.click(flashOption);

    await waitFor(() => {
      expect(setPreference).toHaveBeenCalledWith(
        PREFERENCE_KEYS.HEARTBEAT_MODEL,
        'google/gemini-2.5-flash',
      );
    });
    expect(toast.warning).toHaveBeenCalled();
  });

  it('reveals additional models via the "Show all" expander', async () => {
    const user = userEvent.setup();
    renderHeartbeatPicker({
      configured: ['claude', 'google', 'openai', 'xai', 'mistral'],
    });

    const trigger = await screen.findByTestId(
      `modelpicker-trigger-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
    );
    await user.click(trigger);

    const showAll = await screen.findByTestId(
      `modelpicker-showall-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
    );
    await user.click(showAll);

    // After expansion, the Show All button should be gone
    await waitFor(() => {
      expect(
        screen.queryByTestId(`modelpicker-showall-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`),
      ).not.toBeInTheDocument();
    });
  });

  // ===========================================================================
  // engineFilter prop (H2)
  // ===========================================================================

  describe('engineFilter prop', () => {
    it('treats Anthropic OAuth models as Claude for engine filtering', () => {
      const model = {
        id: 'anthropic/claude-sonnet-4-6',
        label: 'Sonnet 4.6 · Claude account',
        providerKey: 'anthropicOAuth',
        providerLabel: 'Claude Pro/Max',
        engine: 'pi',
        tier: 'premium',
        available: true,
      } as Parameters<typeof matchesEngineFilter>[0];

      expect(matchesEngineFilter(model, 'claude-only')).toBe(true);
      expect(matchesEngineFilter(model, 'pi-only')).toBe(false);
    });

    function renderPickerWithFilter(
      filter: 'all' | 'google-only' | 'claude-only' | 'pi-only' | undefined,
      configured: string[] = ['claude', 'google', 'openai', 'xai', 'mistral'],
    ) {
      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        if (cmd === 'check_app_config') {
          return { configuredProviders: configured };
        }
        return undefined;
      });
      return render(
        <ModelPicker
          label="Enrichment"
          prefKey={PREFERENCE_KEYS.ENRICHMENT_MODEL}
          defaultModelId="google/gemini-2.5-flash"
          {...(filter === undefined ? {} : { engineFilter: filter })}
        />,
      );
    }

    it('default prop (undefined) shows models from all providers', async () => {
      const user = userEvent.setup();
      renderPickerWithFilter(undefined);

      const trigger = await screen.findByTestId(
        `modelpicker-trigger-${PREFERENCE_KEYS.ENRICHMENT_MODEL}`,
      );
      await user.click(trigger);

      // Show all to expose the full catalogue
      const showAll = await screen.findByTestId(
        `modelpicker-showall-${PREFERENCE_KEYS.ENRICHMENT_MODEL}`,
      );
      await user.click(showAll);

      // Expect at least one Google + one Claude + one OpenAI model visible
      expect(
        screen.getByTestId(
          `modelpicker-option-${PREFERENCE_KEYS.ENRICHMENT_MODEL}-google/gemini-2.5-flash`,
        ),
      ).toBeInTheDocument();

      // Claude Sonnet 4.6 (balanced) should be present
      const claudeOptions = screen.getAllByRole('option').filter((el) => {
        const testId = el.getAttribute('data-testid') ?? '';
        return testId.includes('claude-');
      });
      expect(claudeOptions.length).toBeGreaterThan(0);

      // OpenAI models should also be present
      const openaiOptions = screen.getAllByRole('option').filter((el) => {
        const testId = el.getAttribute('data-testid') ?? '';
        return testId.includes('-openai/');
      });
      expect(openaiOptions.length).toBeGreaterThan(0);

      // Filter hint should NOT be rendered when filter is undefined / 'all'
      expect(
        screen.queryByTestId(`modelpicker-filter-hint-${PREFERENCE_KEYS.ENRICHMENT_MODEL}`),
      ).not.toBeInTheDocument();
    });

    it('engineFilter="google-only" hides non-Google models and shows the hint', async () => {
      const user = userEvent.setup();
      renderPickerWithFilter('google-only');

      const trigger = await screen.findByTestId(
        `modelpicker-trigger-${PREFERENCE_KEYS.ENRICHMENT_MODEL}`,
      );
      await user.click(trigger);

      const listbox = await screen.findByTestId(
        `modelpicker-listbox-${PREFERENCE_KEYS.ENRICHMENT_MODEL}`,
      );

      // Hint should be visible
      const hint = screen.getByTestId(
        `modelpicker-filter-hint-${PREFERENCE_KEYS.ENRICHMENT_MODEL}`,
      );
      expect(hint).toHaveTextContent(/Google models only/i);

      // Every option inside the listbox must be a Google model id
      const options = listbox.querySelectorAll('[role="option"]');
      expect(options.length).toBeGreaterThan(0);
      for (const opt of options) {
        const testId = opt.getAttribute('data-testid') ?? '';
        // data-testid looks like modelpicker-option-<prefKey>-<modelId>
        // modelId should begin with "google/"
        const idMatch = testId.match(/^modelpicker-option-[^-]+_model-(.+)$/);
        // prefKey has underscores (enrichment_model), so we split on known prefix
        const parts = testId.split(`modelpicker-option-${PREFERENCE_KEYS.ENRICHMENT_MODEL}-`);
        const modelId = parts[1] ?? idMatch?.[1] ?? '';
        expect(modelId.startsWith('google/')).toBe(true);
      }

      // Explicit: no Claude / OpenAI / xAI options should be in the DOM
      expect(
        screen.queryByTestId(
          `modelpicker-option-${PREFERENCE_KEYS.ENRICHMENT_MODEL}-claude-sonnet-4-6`,
        ),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByTestId(
          `modelpicker-option-${PREFERENCE_KEYS.ENRICHMENT_MODEL}-openai/gpt-5.4-mini`,
        ),
      ).not.toBeInTheDocument();
    });

    it('unknown engineFilter value defaults to "all" and logs a console.warn', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const user = userEvent.setup();
      // Cast to bypass TS type narrowing — simulates a caller passing a stale string
      renderPickerWithFilter('bogus-filter' as unknown as 'all');

      const trigger = await screen.findByTestId(
        `modelpicker-trigger-${PREFERENCE_KEYS.ENRICHMENT_MODEL}`,
      );
      await user.click(trigger);

      // With unknown filter falling through to "all", Google flash is still visible
      expect(
        screen.getByTestId(
          `modelpicker-option-${PREFERENCE_KEYS.ENRICHMENT_MODEL}-google/gemini-2.5-flash`,
        ),
      ).toBeInTheDocument();

      // console.warn must have been called with the unknown-filter message
      expect(warnSpy).toHaveBeenCalled();
      const calledMessages = warnSpy.mock.calls.map((args) => args.join(' '));
      expect(calledMessages.some((m) => m.includes('unknown engineFilter'))).toBe(true);

      warnSpy.mockRestore();
    });
  });

  // ===========================================================================
  // Pricing display (H9)
  // ===========================================================================

  describe('pricing display', () => {
    it('renders a ` · $X.XX/M in · $X.XX/M out` suffix for models with known pricing', async () => {
      const user = userEvent.setup();
      renderHeartbeatPicker({ configured: ['claude', 'google'] });

      const trigger = await screen.findByTestId(
        `modelpicker-trigger-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      await user.click(trigger);

      // google/gemini-2.5-flash → $0.30 / $2.50 per-M
      const priceSpan = await screen.findByTestId(
        `modelpicker-price-${PREFERENCE_KEYS.HEARTBEAT_MODEL}-google/gemini-2.5-flash`,
      );
      // Check exact formatted content, middle-dot separator
      expect(priceSpan.textContent).toBe(' · $0.30/M in · $2.50/M out');
      // Styling — must use orion-fg-muted (editorial secondary text)
      expect(priceSpan.className).toContain('text-orion-fg-muted');
    });

    it('renders no price span (name only, no undefined/M artifact) for models without pricing', async () => {
      const user = userEvent.setup();
      // Configure openrouter so zai/qwen/meta models are "available" and surface
      renderHeartbeatPicker({
        configured: ['claude', 'google', 'openrouter'],
      });

      const trigger = await screen.findByTestId(
        `modelpicker-trigger-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      await user.click(trigger);

      const showAll = await screen.findByTestId(
        `modelpicker-showall-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      await user.click(showAll);

      // openrouter/z-ai/glm-5.1 is NOT in MODEL_PRICING → no price span
      const glmOption = await screen.findByTestId(
        `modelpicker-option-${PREFERENCE_KEYS.HEARTBEAT_MODEL}-openrouter/z-ai/glm-5.1`,
      );
      expect(glmOption).toBeInTheDocument();

      // No price span for this model
      expect(
        screen.queryByTestId(
          `modelpicker-price-${PREFERENCE_KEYS.HEARTBEAT_MODEL}-openrouter/z-ai/glm-5.1`,
        ),
      ).not.toBeInTheDocument();

      // Defensive: the row's visible text MUST NOT contain "undefined/M" or "NaN/M"
      expect(glmOption.textContent ?? '').not.toMatch(/undefined/i);
      expect(glmOption.textContent ?? '').not.toMatch(/NaN/);
    });
  });

  // ===========================================================================
  // preset prop (IMPL-009)
  // ===========================================================================

  describe('preset prop', () => {
    function renderPickerWithPreset(
      preset: 'mixed' | 'all-claude' | 'all-gemini' | 'all-openai' | 'all-ollama' | undefined,
      configured: string[] = ['claude', 'google', 'openai'],
    ) {
      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        if (cmd === 'check_app_config') {
          return { configuredProviders: configured };
        }
        return undefined;
      });
      return render(
        <ModelPicker
          label="Heartbeat"
          prefKey={PREFERENCE_KEYS.HEARTBEAT_MODEL}
          defaultModelId="google/gemini-2.5-flash"
          {...(preset === undefined ? {} : { preset })}
        />,
      );
    }

    it('default (preset=mixed/undefined) does NOT render the preset banner', async () => {
      renderPickerWithPreset(undefined);
      // Wait for initial mount
      await screen.findByTestId(`modelpicker-trigger-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`);
      expect(
        screen.queryByTestId(`modelpicker-preset-banner-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`),
      ).not.toBeInTheDocument();
    });

    it("preset='all-claude' renders banner + filters to Claude provider only", async () => {
      const user = userEvent.setup();
      renderPickerWithPreset('all-claude');

      // Banner visible
      const banner = await screen.findByTestId(
        `modelpicker-preset-banner-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      expect(banner).toHaveAttribute('data-preset', 'all-claude');
      expect(banner.textContent ?? '').toMatch(/Claude/i);

      // Open dropdown
      const trigger = await screen.findByTestId(
        `modelpicker-trigger-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      await user.click(trigger);

      const listbox = await screen.findByTestId(
        `modelpicker-listbox-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      const options = listbox.querySelectorAll('[role="option"]');
      expect(options.length).toBeGreaterThan(0);
      // Every option must be a Claude model
      for (const opt of options) {
        const testId = opt.getAttribute('data-testid') ?? '';
        const modelId =
          testId.split(`modelpicker-option-${PREFERENCE_KEYS.HEARTBEAT_MODEL}-`)[1] ?? '';
        // Claude models start with 'claude-' or 'claude/' depending on registry shape
        expect(modelId.startsWith('claude')).toBe(true);
      }

      // No Google models surfaced
      expect(
        screen.queryByTestId(
          `modelpicker-option-${PREFERENCE_KEYS.HEARTBEAT_MODEL}-google/gemini-2.5-flash`,
        ),
      ).not.toBeInTheDocument();
    });

    it("preset='all-gemini' renders banner + filters to Google provider only", async () => {
      const user = userEvent.setup();
      renderPickerWithPreset('all-gemini');

      const banner = await screen.findByTestId(
        `modelpicker-preset-banner-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      expect(banner).toHaveAttribute('data-preset', 'all-gemini');
      expect(banner.textContent ?? '').toMatch(/Gemini/i);

      const trigger = await screen.findByTestId(
        `modelpicker-trigger-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      await user.click(trigger);

      const listbox = await screen.findByTestId(
        `modelpicker-listbox-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      const options = listbox.querySelectorAll('[role="option"]');
      expect(options.length).toBeGreaterThan(0);
      for (const opt of options) {
        const testId = opt.getAttribute('data-testid') ?? '';
        const modelId =
          testId.split(`modelpicker-option-${PREFERENCE_KEYS.HEARTBEAT_MODEL}-`)[1] ?? '';
        expect(modelId.startsWith('google/')).toBe(true);
      }
    });

    it("preset='all-openai' renders banner + filters to OpenAI provider only", async () => {
      const user = userEvent.setup();
      renderPickerWithPreset('all-openai');

      const banner = await screen.findByTestId(
        `modelpicker-preset-banner-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      expect(banner).toHaveAttribute('data-preset', 'all-openai');

      const trigger = await screen.findByTestId(
        `modelpicker-trigger-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      await user.click(trigger);

      const listbox = await screen.findByTestId(
        `modelpicker-listbox-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      const options = listbox.querySelectorAll('[role="option"]');
      expect(options.length).toBeGreaterThan(0);
      for (const opt of options) {
        const testId = opt.getAttribute('data-testid') ?? '';
        const modelId =
          testId.split(`modelpicker-option-${PREFERENCE_KEYS.HEARTBEAT_MODEL}-`)[1] ?? '';
        expect(modelId.startsWith('openai/')).toBe(true);
      }
    });

    it("preset='all-ollama' surfaces ONLY Ollama daemon models, none from MODEL_REGISTRY", async () => {
      // Inject two installed Ollama models into the mock store
      __ollamaMockState = {
        models: [
          {
            name: 'llama3.1:8b',
            size: 4_700_000_000,
            modifiedAt: '2026-04-01T00:00:00Z',
            details: {
              format: 'gguf',
              family: 'llama',
              parameterSize: '8B',
              quantizationLevel: 'Q4_K_M',
            },
          },
          {
            name: 'qwen2.5:14b',
            size: 8_400_000_000,
            modifiedAt: '2026-04-01T00:00:00Z',
            details: {
              format: 'gguf',
              family: 'qwen',
              parameterSize: '14B',
              quantizationLevel: 'Q4_K_M',
            },
          },
        ],
        endpoint: 'http://localhost:11434',
        status: 'connected',
      };

      const user = userEvent.setup();
      renderPickerWithPreset('all-ollama');

      const banner = await screen.findByTestId(
        `modelpicker-preset-banner-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      expect(banner).toHaveAttribute('data-preset', 'all-ollama');

      const trigger = await screen.findByTestId(
        `modelpicker-trigger-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      await user.click(trigger);

      // Both Ollama rows must be in the dropdown
      expect(
        await screen.findByTestId(
          `modelpicker-option-${PREFERENCE_KEYS.HEARTBEAT_MODEL}-llama3.1:8b`,
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByTestId(`modelpicker-option-${PREFERENCE_KEYS.HEARTBEAT_MODEL}-qwen2.5:14b`),
      ).toBeInTheDocument();

      // No cloud models in the dropdown
      expect(
        screen.queryByTestId(
          `modelpicker-option-${PREFERENCE_KEYS.HEARTBEAT_MODEL}-google/gemini-2.5-flash`,
        ),
      ).not.toBeInTheDocument();
    });

    it("preset='all-ollama' with empty daemon models surfaces an empty-state hint and disables the trigger", async () => {
      __ollamaMockState = {
        models: [],
        endpoint: 'http://localhost:11434',
        status: 'connected',
      };

      renderPickerWithPreset('all-ollama');

      // Empty-state hint must be visible
      const hint = await screen.findByTestId(
        `modelpicker-ollama-empty-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      expect(hint.textContent ?? '').toMatch(/No Ollama models installed/i);

      // Trigger must be disabled (no point opening an empty list)
      const trigger = await screen.findByTestId(
        `modelpicker-trigger-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      expect(trigger).toBeDisabled();
    });

    it("override toggle switches preset → effective 'mixed', revealing all registered models", async () => {
      const user = userEvent.setup();
      renderPickerWithPreset('all-claude');

      // Confirm filtered-to-Claude before override
      let trigger = await screen.findByTestId(
        `modelpicker-trigger-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      await user.click(trigger);
      let listbox = await screen.findByTestId(
        `modelpicker-listbox-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      expect(
        listbox.querySelector(
          `[data-testid="modelpicker-option-${PREFERENCE_KEYS.HEARTBEAT_MODEL}-google/gemini-2.5-flash"]`,
        ),
      ).toBeNull();

      // Close dropdown then click override
      await user.click(trigger);
      const overrideBtn = screen.getByTestId(
        `modelpicker-preset-override-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      expect(overrideBtn).toHaveAttribute('aria-pressed', 'false');
      await user.click(overrideBtn);
      expect(overrideBtn).toHaveAttribute('aria-pressed', 'true');

      // Banner now reflects override state
      const banner = screen.getByTestId(
        `modelpicker-preset-banner-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      expect(banner).toHaveAttribute('data-override', 'true');

      // Re-open dropdown — Google flash should now be present (recommended view)
      trigger = await screen.findByTestId(`modelpicker-trigger-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`);
      await user.click(trigger);
      expect(
        await screen.findByTestId(
          `modelpicker-option-${PREFERENCE_KEYS.HEARTBEAT_MODEL}-google/gemini-2.5-flash`,
        ),
      ).toBeInTheDocument();
    });

    it('toggling override OFF restores preset filtering', async () => {
      const user = userEvent.setup();
      renderPickerWithPreset('all-claude');

      const overrideBtn = await screen.findByTestId(
        `modelpicker-preset-override-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      // Toggle ON then OFF
      await user.click(overrideBtn);
      expect(overrideBtn).toHaveAttribute('aria-pressed', 'true');
      await user.click(overrideBtn);
      expect(overrideBtn).toHaveAttribute('aria-pressed', 'false');

      const banner = screen.getByTestId(
        `modelpicker-preset-banner-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      expect(banner).toHaveAttribute('data-override', 'false');

      // Open dropdown — Google flash should be filtered out again
      const trigger = await screen.findByTestId(
        `modelpicker-trigger-${PREFERENCE_KEYS.HEARTBEAT_MODEL}`,
      );
      await user.click(trigger);
      expect(
        screen.queryByTestId(
          `modelpicker-option-${PREFERENCE_KEYS.HEARTBEAT_MODEL}-google/gemini-2.5-flash`,
        ),
      ).not.toBeInTheDocument();
    });
  });

  // ===========================================================================
  // Role-card props (Settings V3 Phase 2 — Models page role grid)
  // ===========================================================================
  describe('card variant / controlled value / effectNote', () => {
    function renderRolePicker(extra: Partial<ComponentProps<typeof ModelPicker>> = {}) {
      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        if (cmd === 'check_app_config') {
          return { configuredProviders: ['claude', 'google'] };
        }
        return undefined;
      });
      return render(
        <ModelPicker
          label="Scheduled tasks"
          prefKey={PREFERENCE_KEYS.CRON_DEFAULT_MODEL}
          defaultModelId="claude-haiku-4-5-20251001"
          variant="card"
          {...extra}
        />,
      );
    }

    it('card variant hides the row label block and aria-labels the trigger', async () => {
      renderRolePicker();

      const trigger = await screen.findByTestId(
        `modelpicker-trigger-${PREFERENCE_KEYS.CRON_DEFAULT_MODEL}`,
      );
      expect(trigger).toHaveAttribute('aria-label', 'Scheduled tasks model');
      expect(
        screen.queryByTestId(`modelpicker-label-${PREFERENCE_KEYS.CRON_DEFAULT_MODEL}`),
      ).not.toBeInTheDocument();
    });

    it('controlled value overrides the persisted preference for display', async () => {
      renderRolePicker({ value: 'google/gemini-2.5-flash' });

      await waitFor(() => {
        const trigger = screen.getByTestId(
          `modelpicker-trigger-${PREFERENCE_KEYS.CRON_DEFAULT_MODEL}`,
        );
        expect(trigger).toHaveTextContent(/Gemini/i);
      });
      // Controlled mode: the parent owns the value; no mount-time pref read.
      expect(getPreference).not.toHaveBeenCalled();
    });

    it('fires onChange after a successful save and uses effectNote in the toast', async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      renderRolePicker({
        onChange,
        effectNote: 'Applies from the next scheduled run.',
      });

      const trigger = await screen.findByTestId(
        `modelpicker-trigger-${PREFERENCE_KEYS.CRON_DEFAULT_MODEL}`,
      );
      await user.click(trigger);
      await user.click(
        await screen.findByTestId(`modelpicker-showall-${PREFERENCE_KEYS.CRON_DEFAULT_MODEL}`),
      );
      const option = await screen.findByTestId(
        `modelpicker-option-${PREFERENCE_KEYS.CRON_DEFAULT_MODEL}-google/gemini-2.5-flash`,
      );
      await user.click(option);

      await waitFor(() => {
        expect(setPreference).toHaveBeenCalledWith(
          PREFERENCE_KEYS.CRON_DEFAULT_MODEL,
          'google/gemini-2.5-flash',
        );
      });
      expect(onChange).toHaveBeenCalledWith('google/gemini-2.5-flash');
      expect(toast.success).toHaveBeenCalledWith(
        'Scheduled tasks model saved',
        expect.objectContaining({
          description: 'Applies from the next scheduled run.',
        }),
      );
    });

    it('does NOT fire onChange when persisting fails', async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      vi.mocked(setPreference).mockRejectedValue(new Error('db locked'));
      renderRolePicker({ onChange });

      const trigger = await screen.findByTestId(
        `modelpicker-trigger-${PREFERENCE_KEYS.CRON_DEFAULT_MODEL}`,
      );
      await user.click(trigger);
      await user.click(
        await screen.findByTestId(`modelpicker-showall-${PREFERENCE_KEYS.CRON_DEFAULT_MODEL}`),
      );
      const option = await screen.findByTestId(
        `modelpicker-option-${PREFERENCE_KEYS.CRON_DEFAULT_MODEL}-google/gemini-2.5-flash`,
      );
      await user.click(option);

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalled();
      });
      expect(onChange).not.toHaveBeenCalled();
    });

    it('DOES fire onChange on the unavailable-model warning path (pref persisted)', async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      // Only claude configured — google models are unavailable but selectable.
      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        if (cmd === 'check_app_config') {
          return { configuredProviders: ['claude'] };
        }
        return undefined;
      });
      render(
        <ModelPicker
          label="Scheduled tasks"
          prefKey={PREFERENCE_KEYS.CRON_DEFAULT_MODEL}
          defaultModelId="claude-haiku-4-5-20251001"
          variant="card"
          onChange={onChange}
        />,
      );

      const trigger = await screen.findByTestId(
        `modelpicker-trigger-${PREFERENCE_KEYS.CRON_DEFAULT_MODEL}`,
      );
      await user.click(trigger);
      await user.click(
        await screen.findByTestId(`modelpicker-showall-${PREFERENCE_KEYS.CRON_DEFAULT_MODEL}`),
      );
      const option = await screen.findByTestId(
        `modelpicker-option-${PREFERENCE_KEYS.CRON_DEFAULT_MODEL}-google/gemini-2.5-flash`,
      );
      expect(option).toHaveAttribute('data-available', 'false');
      await user.click(option);

      await waitFor(() => {
        expect(toast.warning).toHaveBeenCalled();
      });
      // The pref DID persist, so the controlled parent must be notified.
      expect(onChange).toHaveBeenCalledWith('google/gemini-2.5-flash');
    });
  });
});
