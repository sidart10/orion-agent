/**
 * Tests for CostByModelTable — Billing "Cost by model" breakdown
 * (Settings V3 Phase 2).
 */

import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import type { ModelUsage } from '@/lib/ipc/billing';

import { CostByModelTable } from '@/components/settings/CostByModelTable';

function makeRow(overrides: Partial<ModelUsage> = {}): ModelUsage {
  return {
    model: 'claude-sonnet-5',
    provider: 'anthropic',
    total_input: 2_450_000,
    total_output: 890_000,
    total_credits: 1400,
    total_cost: 14.0,
    request_count: 60,
    ...overrides,
  };
}

describe('CostByModelTable', () => {
  it('shows the empty state when there are no rows', () => {
    render(<CostByModelTable byModel={[]} />);

    expect(screen.getByTestId('cost-by-model-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('cost-by-model-table')).not.toBeInTheDocument();
  });

  it('renders one row per model with calls, tokens, share and cost', () => {
    render(
      <CostByModelTable
        byModel={[
          makeRow(),
          makeRow({
            model: 'google/gemini-3-pro-preview',
            provider: 'google',
            total_input: 1_200_000,
            total_output: 300_000,
            total_cost: 6.0,
            request_count: 25,
          }),
        ]}
      />,
    );

    const first = screen.getByTestId('cost-by-model-row-claude-sonnet-5');
    expect(within(first).getByText('60')).toBeInTheDocument();
    expect(within(first).getByText('$14.00')).toBeInTheDocument();
    expect(within(first).getByText('70%')).toBeInTheDocument(); // 14 of 20

    const second = screen.getByTestId('cost-by-model-row-google/gemini-3-pro-preview');
    expect(within(second).getByText('30%')).toBeInTheDocument();

    const total = screen.getByTestId('cost-by-model-total');
    expect(within(total).getByText('$20.00')).toBeInTheDocument();
  });

  it('sorts rows by cost descending', () => {
    render(
      <CostByModelTable
        byModel={[
          makeRow({ model: 'cheap-model', provider: 'google', total_cost: 1.0 }),
          makeRow({ model: 'big-model', provider: 'anthropic', total_cost: 30.0 }),
        ]}
      />,
    );

    const table = screen.getByTestId('cost-by-model-table');
    const rows = table.querySelectorAll('[data-testid^="cost-by-model-row-"]');
    expect(rows[0]).toHaveAttribute('data-testid', 'cost-by-model-row-big-model');
    expect(rows[1]).toHaveAttribute('data-testid', 'cost-by-model-row-cheap-model');
  });

  it('formats token volumes compactly (M / k)', () => {
    render(<CostByModelTable byModel={[makeRow()]} />);

    const row = screen.getByTestId('cost-by-model-row-claude-sonnet-5');
    expect(row.textContent).toContain('2.5M');
    expect(row.textContent).toContain('890k');
  });

  it('survives zero-cost rows without dividing by zero', () => {
    render(
      <CostByModelTable
        byModel={[makeRow({ total_cost: 0 }), makeRow({ model: 'other', total_cost: 0 })]}
      />,
    );

    // Share renders as 0% (no NaN / Infinity)
    const row = screen.getByTestId('cost-by-model-row-other');
    expect(row.textContent).toContain('0%');
    expect(row.textContent).not.toContain('NaN');
  });
});
