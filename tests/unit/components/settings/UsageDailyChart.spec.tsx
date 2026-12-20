import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { DailyUsage } from '@/lib/ipc/billing';

const mockGetUsageDaily = vi.fn();

vi.mock('@/lib/ipc/billing', () => ({
  getUsageDaily: (...args: unknown[]) => mockGetUsageDaily(...args),
}));

import { UsageDailyChart, buildDailySeries } from '@/components/settings/UsageDailyChart';

function utcDateDaysAgo(daysAgo: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - daysAgo);
  return d.toISOString().split('T')[0];
}

function makeRow(overrides: Partial<DailyUsage> = {}): DailyUsage {
  return {
    date: utcDateDaysAgo(0),
    total_requests: 5,
    total_input_tokens: 10_200,
    total_output_tokens: 3_400,
    total_credits: 132,
    total_cost_usd: 1.32,
    ...overrides,
  };
}

describe('buildDailySeries', () => {
  it('zero-fills to exactly `days` points, oldest first', () => {
    const series = buildDailySeries([], 7);
    expect(series).toHaveLength(7);
    expect(series[6].date).toBe(utcDateDaysAgo(0));
    expect(series[0].date).toBe(utcDateDaysAgo(6));
    expect(series.every((p) => p.credits === 0)).toBe(true);
  });

  it('sums multiple rows for the same date (multi-device upsert rows)', () => {
    const date = utcDateDaysAgo(1);
    const series = buildDailySeries(
      [
        makeRow({ date, total_credits: 100, total_requests: 2 }),
        makeRow({ date, total_credits: 50, total_requests: 3 }),
      ],
      7,
    );
    const point = series.find((p) => p.date === date);
    expect(point?.credits).toBe(150);
    expect(point?.requests).toBe(5);
  });

  it('ignores rows outside the range window', () => {
    const series = buildDailySeries([makeRow({ date: utcDateDaysAgo(30) })], 7);
    expect(series.every((p) => p.credits === 0)).toBe(true);
  });
});

describe('UsageDailyChart', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUsageDaily.mockResolvedValue({ days: [] });
  });

  it('fetches 30 days by default and renders the chart card', async () => {
    render(<UsageDailyChart />);

    await waitFor(() => expect(mockGetUsageDaily).toHaveBeenCalledWith(30));
    expect(screen.getByTestId('usage-daily-chart')).toBeInTheDocument();
  });

  it('shows the empty message when there is no usage', async () => {
    render(<UsageDailyChart />);

    expect(await screen.findByTestId('usage-daily-empty')).toBeInTheDocument();
  });

  it('renders a gold bar for a day with usage and totals in the footer', async () => {
    const today = utcDateDaysAgo(0);
    mockGetUsageDaily.mockResolvedValue({
      days: [makeRow({ date: today, total_credits: 200 })],
    });
    render(<UsageDailyChart />);

    const col = await screen.findByTestId(`usage-daily-col-${today}`);
    expect(col.querySelector('.bg-orion-gold')).toBeInTheDocument();
    // Per-day detail is carried on the column itself (title + aria-label),
    // independent of the footer aggregate.
    expect(col.getAttribute('title')).toContain('200 credits');
    expect(col.getAttribute('aria-label')).toContain('200 credits');
    expect(screen.getByText('200')).toBeInTheDocument();
    expect(screen.queryByTestId('usage-daily-empty')).not.toBeInTheDocument();
  });

  it('ignores a stale response when the range changes mid-flight', async () => {
    const today = utcDateDaysAgo(0);
    let resolve30!: (v: { days: DailyUsage[] }) => void;
    const slow30 = new Promise<{ days: DailyUsage[] }>((r) => {
      resolve30 = r;
    });
    // First call (30d) hangs; second call (7d) resolves immediately.
    mockGetUsageDaily.mockImplementationOnce(() => slow30);
    mockGetUsageDaily.mockResolvedValueOnce({
      days: [makeRow({ date: today, total_credits: 700 })],
    });

    render(<UsageDailyChart />);
    fireEvent.click(screen.getByTestId('usage-daily-range-7'));

    // 7d response lands first
    const col = await screen.findByTestId(`usage-daily-col-${today}`);
    await waitFor(() => expect(col.getAttribute('title')).toContain('700 credits'));

    // Stale 30d response lands late — must NOT clobber the 7d rows
    resolve30({ days: [makeRow({ date: today, total_credits: 111 })] });
    await waitFor(() =>
      expect(screen.getByTestId(`usage-daily-col-${today}`).getAttribute('title')).toContain(
        '700 credits',
      ),
    );
  });

  it('range picker refetches with the selected window', async () => {
    render(<UsageDailyChart />);
    await waitFor(() => expect(mockGetUsageDaily).toHaveBeenCalledWith(30));

    fireEvent.click(screen.getByTestId('usage-daily-range-7'));
    await waitFor(() => expect(mockGetUsageDaily).toHaveBeenCalledWith(7));

    fireEvent.click(screen.getByTestId('usage-daily-range-90'));
    await waitFor(() => expect(mockGetUsageDaily).toHaveBeenCalledWith(90));
  });

  it('marks the active range button with aria-pressed', async () => {
    render(<UsageDailyChart />);
    await screen.findByTestId('usage-daily-chart');

    expect(screen.getByTestId('usage-daily-range-30')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('usage-daily-range-7'));
    await waitFor(() =>
      expect(screen.getByTestId('usage-daily-range-7')).toHaveAttribute('aria-pressed', 'true'),
    );
    expect(screen.getByTestId('usage-daily-range-30')).toHaveAttribute('aria-pressed', 'false');
  });

  it('shows error state with retry on fetch failure', async () => {
    mockGetUsageDaily.mockRejectedValueOnce(new Error('network down'));
    render(<UsageDailyChart />);

    expect(await screen.findByTestId('usage-daily-error')).toBeInTheDocument();

    mockGetUsageDaily.mockResolvedValueOnce({ days: [] });
    fireEvent.click(screen.getByTestId('usage-daily-retry'));

    await waitFor(() => expect(screen.queryByTestId('usage-daily-error')).not.toBeInTheDocument());
  });

  it('refetches when refreshKey changes', async () => {
    const { rerender } = render(<UsageDailyChart refreshKey={1} />);
    await waitFor(() => expect(mockGetUsageDaily).toHaveBeenCalledTimes(1));

    rerender(<UsageDailyChart refreshKey={2} />);
    await waitFor(() => expect(mockGetUsageDaily).toHaveBeenCalledTimes(2));
  });
});
