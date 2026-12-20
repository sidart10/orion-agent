import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

// Mock the billing store
const mockFetchUsage = vi.fn();
const mockOpenBillingPortal = vi.fn();
const mockOpenCheckout = vi.fn();

vi.mock('@/stores/billingStore', () => ({
  useBillingStore: vi.fn(),
  // Re-export the type so the component can import it
}));

// UsageDashboard renders UsageDailyChart, which fetches via IPC on mount.
// Partial mock: keep real exports (CREDIT_TO_USD etc.), stub only the fetch.
const mockGetUsageDaily = vi.fn();
vi.mock('@/lib/ipc/billing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ipc/billing')>()),
  getUsageDaily: (...args: unknown[]) => mockGetUsageDaily(...args),
}));

import { useBillingStore } from '@/stores/billingStore';
import type { SubscriptionStatus } from '@/lib/ipc/billing';
import { UsageDashboard } from '@/components/settings/UsageDashboard';

const mockBillingData = {
  subscription: {
    subscribed: true,
    status: 'active' as SubscriptionStatus['status'],
    customerId: 'cus_test',
    subscriptionId: 'sub_test',
    balance: { credits: 3000, included: 5000 },
    period: { start: 1738368000, end: 1740960000 },
  },
  balance: {
    creditsRemaining: 3000,
    creditsIncluded: 5000,
    creditsUsed: 4230,
    costUsd: 42.3,
    isOverage: true,
    overageCredits: 1250,
    overageCostUsd: 12.5,
  },
  summary: {
    period: { start: 1738368000, end: 1740960000 },
    byProvider: [],
    byModel: [],
  },
  models: [
    {
      modelId: 'claude-opus-4-6',
      modelDisplayName: 'Claude Opus 4.6',
      category: 'text' as const,
      cost: 18.4,
      credits: 1840,
      inputTokens: 245000,
      outputTokens: 89000,
    },
    {
      modelId: 'claude-sonnet-4',
      modelDisplayName: 'Claude Sonnet 4',
      category: 'text' as const,
      cost: 5.9,
      credits: 590,
      inputTokens: 620000,
      outputTokens: 180000,
    },
    {
      modelId: 'gemini-2.0-pro',
      modelDisplayName: 'Gemini 2.0 Pro',
      category: 'text' as const,
      cost: 12.1,
      credits: 1210,
      inputTokens: 480000,
      outputTokens: 120000,
    },
    {
      modelId: 'claude-haiku-3-5',
      modelDisplayName: 'Claude Haiku 3.5',
      category: 'text' as const,
      cost: 0.5,
      credits: 50,
      inputTokens: 890000,
      outputTokens: 310000,
    },
    {
      modelId: 'gemini-2.0-flash',
      modelDisplayName: 'Gemini 2.0 Flash',
      category: 'text' as const,
      cost: 0.4,
      credits: 40,
      inputTokens: 1200000,
      outputTokens: 400000,
    },
    {
      modelId: 'imagen-3',
      modelDisplayName: 'Imagen 3',
      category: 'image' as const,
      cost: 3.0,
      credits: 300,
      generationCount: 15,
    },
    {
      modelId: 'veo-2',
      modelDisplayName: 'Veo 2',
      category: 'video' as const,
      cost: 2.0,
      credits: 200,
      generationCount: 3,
    },
  ],
};

function setupMock(
  overrides: Partial<{
    data: typeof mockBillingData | null;
    isLoading: boolean;
    error: string | null;
    lastFetched: number | null;
  }> = {},
) {
  const storeValue = {
    data: 'data' in overrides ? overrides.data : mockBillingData,
    isLoading: overrides.isLoading ?? false,
    error: 'error' in overrides ? overrides.error : null,
    lastFetched: 'lastFetched' in overrides ? overrides.lastFetched : Date.now(),
    fetchUsage: mockFetchUsage,
    openBillingPortal: mockOpenBillingPortal,
    openCheckout: mockOpenCheckout,
    stopCheckoutPolling: vi.fn(),
    isCheckoutPolling: false,
    _checkoutPollTimer: null,
    subscriptionStatus: () => 'active',
    isOverage: () => false,
    creditUtilization: () => 0.5,
    reset: vi.fn(),
  } as any;

  vi.mocked(useBillingStore).mockReturnValue(storeValue);

  // Also mock getState for the focus handler which accesses store directly
  (useBillingStore as any).getState = vi.fn().mockReturnValue(storeValue);
}

describe('UsageDashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUsageDaily.mockResolvedValue({ days: [] });
  });

  it('renders the daily credits chart card', async () => {
    setupMock();
    render(<UsageDashboard />);

    expect(await screen.findByTestId('usage-daily-chart')).toBeInTheDocument();
    expect(mockGetUsageDaily).toHaveBeenCalledWith(30);
  });

  it('shows loading spinner initially', () => {
    setupMock({ data: null, isLoading: true });
    render(<UsageDashboard />);

    expect(screen.getByText('Loading usage data…')).toBeInTheDocument();
  });

  // Note: SubscriptionCard tests moved to BillingPage.spec.tsx
  // (subscription card, active badge, subscribe button)

  it('renders 3 summary cells', () => {
    setupMock();
    render(<UsageDashboard />);

    expect(screen.getByTestId('usage-summary')).toBeInTheDocument();
    expect(screen.getByText('Credits used')).toBeInTheDocument();
    expect(screen.getByText('Overage')).toBeInTheDocument();
    expect(screen.getByText('Total this period')).toBeInTheDocument();
  });

  it('renders credits progress bar', () => {
    setupMock();
    render(<UsageDashboard />);

    expect(screen.getByTestId('credits-progress')).toBeInTheDocument();
  });

  it('renders overage in red when > 0', () => {
    setupMock();
    render(<UsageDashboard />);

    const overage = screen.getByTestId('overage-amount');
    expect(overage).toHaveClass('text-orion-error');
    expect(overage.textContent).toContain('$12.50');
  });

  it('renders total in gold serif', () => {
    setupMock();
    render(<UsageDashboard />);

    // No-italics design lock: gold serif, never italic.
    const total = screen.getByTestId('total-amount');
    expect(total).toHaveClass('text-orion-gold');
    expect(total).toHaveClass('font-serif');
    expect(total).not.toHaveClass('italic');
  });

  it('renders Text Processing category with 5 models', () => {
    setupMock();
    render(<UsageDashboard />);

    expect(screen.getByTestId('usage-category-text-processing')).toBeInTheDocument();
    expect(screen.getByTestId('model-row-claude-opus-4-6')).toBeInTheDocument();
    expect(screen.getByTestId('model-row-claude-sonnet-4')).toBeInTheDocument();
    expect(screen.getByTestId('model-row-gemini-2.0-pro')).toBeInTheDocument();
    expect(screen.getByTestId('model-row-claude-haiku-3-5')).toBeInTheDocument();
    expect(screen.getByTestId('model-row-gemini-2.0-flash')).toBeInTheDocument();
  });

  it('renders Image Generation category with 1 model', () => {
    setupMock();
    render(<UsageDashboard />);

    expect(screen.getByTestId('usage-category-image-generation')).toBeInTheDocument();
    expect(screen.getByTestId('model-row-imagen-3')).toBeInTheDocument();
  });

  it('renders Video Generation category with 1 model', () => {
    setupMock();
    render(<UsageDashboard />);

    expect(screen.getByTestId('usage-category-video-generation')).toBeInTheDocument();
    expect(screen.getByTestId('model-row-veo-2')).toBeInTheDocument();
  });

  it('hides category section when no models in category', () => {
    setupMock({
      data: {
        ...mockBillingData,
        models: mockBillingData.models.filter((m) => m.category === 'text'),
      },
    });
    render(<UsageDashboard />);

    expect(screen.getByTestId('usage-category-text-processing')).toBeInTheDocument();
    expect(screen.queryByTestId('usage-category-image-generation')).not.toBeInTheDocument();
    expect(screen.queryByTestId('usage-category-video-generation')).not.toBeInTheDocument();
  });

  it('model rows show dotted leader between name and cost', () => {
    setupMock();
    render(<UsageDashboard />);

    const modelRow = screen.getByTestId('model-row-claude-opus-4-6');
    const leader = modelRow.querySelector('.border-dotted');
    expect(leader).toBeInTheDocument();
  });

  it('renders footer with billing period dates', () => {
    setupMock();
    render(<UsageDashboard />);

    expect(screen.getByText(/Billing period:/)).toBeInTheDocument();
  });

  // Note: manage billing button test moved to BillingPage.spec.tsx

  it('shows error state with retry button on fetch failure', () => {
    setupMock({ data: null, error: 'Connection failed' });
    render(<UsageDashboard />);

    expect(screen.getByText('Connection failed')).toBeInTheDocument();
    expect(screen.getByTestId('retry-btn')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('retry-btn'));
    expect(mockFetchUsage).toHaveBeenCalled();
  });

  it('calls fetchUsage on mount', () => {
    setupMock();
    render(<UsageDashboard />);

    expect(mockFetchUsage).toHaveBeenCalled();
  });

  it('renders text model sub-labels with input/output breakdown', () => {
    setupMock();
    render(<UsageDashboard />);

    // Claude Opus 4.6: 245,000 input · 89,000 output
    expect(screen.getByText('245,000 input · 89,000 output')).toBeInTheDocument();
  });

  it('renders media sub-labels correctly', () => {
    setupMock();
    render(<UsageDashboard />);

    expect(screen.getByText('15 images')).toBeInTheDocument();
    expect(screen.getByText('3 videos')).toBeInTheDocument();
  });

  describe('window focus re-fetch', () => {
    it('re-fetches on window focus when not subscribed', () => {
      setupMock({
        data: {
          ...mockBillingData,
          subscription: {
            ...mockBillingData.subscription,
            subscribed: false,
            status: 'none' as SubscriptionStatus['status'],
          },
        },
        lastFetched: Date.now() - 10_000, // 10s ago, past debounce
      });
      render(<UsageDashboard />);

      // Mount calls fetchUsage once
      expect(mockFetchUsage).toHaveBeenCalledTimes(1);

      // Simulate user returning from browser
      fireEvent.focus(window);

      expect(mockFetchUsage).toHaveBeenCalledTimes(2);
    });

    it('does not re-fetch on focus when already subscribed', () => {
      setupMock({ lastFetched: Date.now() - 10_000 });
      render(<UsageDashboard />);

      expect(mockFetchUsage).toHaveBeenCalledTimes(1); // mount only

      fireEvent.focus(window);

      expect(mockFetchUsage).toHaveBeenCalledTimes(1); // no additional fetch
    });

    it('does not re-fetch on focus within debounce window', () => {
      setupMock({
        data: {
          ...mockBillingData,
          subscription: {
            ...mockBillingData.subscription,
            subscribed: false,
            status: 'none' as SubscriptionStatus['status'],
          },
        },
        lastFetched: Date.now() - 1_000, // 1s ago, within 5s debounce
      });
      render(<UsageDashboard />);

      expect(mockFetchUsage).toHaveBeenCalledTimes(1); // mount only

      fireEvent.focus(window);

      expect(mockFetchUsage).toHaveBeenCalledTimes(1); // debounced
    });
  });
});
