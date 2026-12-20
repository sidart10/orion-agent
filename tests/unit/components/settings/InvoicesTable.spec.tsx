/**
 * Tests for InvoicesTable
 * Billing — Stripe invoice display table.
 *
 * Covers:
 * - Empty state (no invoices message)
 * - Rendering invoice rows with correct columns
 * - Date formatting (short month + day)
 * - Amount formatting ($XX.XX)
 * - Status badge styling (paid=success, open=warning, void/draft=muted)
 * - View link presence for invoices with invoice_url
 * - No view link when invoice_url is null
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { StripeInvoice } from '@/lib/ipc/billing';
import { InvoicesTable } from '@/components/settings/InvoicesTable';

// Mock @tauri-apps/plugin-opener for the "View" link
const mockOpen = vi.fn();
vi.mock('@tauri-apps/plugin-opener', () => ({
  openUrl: (...args: unknown[]) => mockOpen(...args),
}));

// =============================================================================
// Test Data
// =============================================================================

const mockInvoices: StripeInvoice[] = [
  {
    id: 'inv_001',
    date: '2026-03-14T12:00:00Z',
    description: 'Orion Pro',
    amount_usd: 100.0,
    status: 'paid',
    invoice_url: 'https://invoice.stripe.com/i/inv_001',
    pdf_url: 'https://invoice.stripe.com/i/inv_001/pdf',
  },
  {
    id: 'inv_002',
    date: '2026-02-14T12:00:00Z',
    description: 'Orion Pro',
    amount_usd: 100.0,
    status: 'open',
    invoice_url: 'https://invoice.stripe.com/i/inv_002',
    pdf_url: null,
  },
  {
    id: 'inv_003',
    date: '2026-01-14T12:00:00Z',
    description: 'Orion Pro',
    amount_usd: 50.0,
    status: 'void',
    invoice_url: null,
    pdf_url: null,
  },
  {
    id: 'inv_004',
    date: '2026-01-01T12:00:00Z',
    description: 'Credit top-up',
    amount_usd: 25.0,
    status: 'draft',
    invoice_url: null,
    pdf_url: null,
  },
];

// =============================================================================
// Tests
// =============================================================================

describe('InvoicesTable', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders empty state when no invoices', () => {
    render(<InvoicesTable invoices={[]} />);
    expect(screen.getByText('No invoices yet.')).toBeInTheDocument();
  });

  it('renders table with column headers', () => {
    render(<InvoicesTable invoices={mockInvoices} />);
    expect(screen.getByText('Date')).toBeInTheDocument();
    expect(screen.getByText('Description')).toBeInTheDocument();
    expect(screen.getByText('Amount')).toBeInTheDocument();
    expect(screen.getByText('Status')).toBeInTheDocument();
  });

  it('formats dates as short month + day + year', () => {
    render(<InvoicesTable invoices={[mockInvoices[0]]} />);
    // Mar 14, 2026 (from 2026-03-14)
    expect(screen.getByText('Mar 14, 2026')).toBeInTheDocument();
  });

  it('formats amounts as USD currency', () => {
    render(<InvoicesTable invoices={[mockInvoices[0]]} />);
    expect(screen.getByText('$100.00')).toBeInTheDocument();
  });

  it('shows paid status with success styling', () => {
    render(<InvoicesTable invoices={[mockInvoices[0]]} />);
    const badge = screen.getByText('Paid');
    expect(badge.className).toContain('text-orion-success');
    expect(badge.className).toContain('bg-orion-success/20');
  });

  it('shows open status with warning styling', () => {
    render(<InvoicesTable invoices={[mockInvoices[1]]} />);
    const badge = screen.getByText('Open');
    expect(badge.className).toContain('text-orion-warning');
    expect(badge.className).toContain('bg-orion-warning/20');
  });

  it('shows void status with muted styling', () => {
    render(<InvoicesTable invoices={[mockInvoices[2]]} />);
    const badge = screen.getByText('Void');
    expect(badge.className).toContain('text-orion-fg-muted');
    expect(badge.className).toContain('bg-orion-fg-muted/20');
  });

  it('shows draft status with muted styling', () => {
    render(<InvoicesTable invoices={[mockInvoices[3]]} />);
    const badge = screen.getByText('Draft');
    expect(badge.className).toContain('text-orion-fg-muted');
    expect(badge.className).toContain('bg-orion-fg-muted/20');
  });

  it('renders View link when invoice_url is present', () => {
    render(<InvoicesTable invoices={[mockInvoices[0]]} />);
    const viewButton = screen.getByText('View');
    expect(viewButton).toBeInTheDocument();
  });

  it('calls openUrl when View link is clicked', async () => {
    const user = userEvent.setup();
    render(<InvoicesTable invoices={[mockInvoices[0]]} />);
    const viewButton = screen.getByText('View');
    await user.click(viewButton);
    expect(mockOpen).toHaveBeenCalledWith('https://invoice.stripe.com/i/inv_001');
  });

  it('does not render View link when invoice_url is null', () => {
    render(<InvoicesTable invoices={[mockInvoices[2]]} />);
    expect(screen.queryByText('View')).not.toBeInTheDocument();
  });

  it('renders description text for each invoice', () => {
    render(<InvoicesTable invoices={mockInvoices} />);
    const proDescriptions = screen.getAllByText('Orion Pro');
    expect(proDescriptions).toHaveLength(3);
    expect(screen.getByText('Credit top-up')).toBeInTheDocument();
  });

  it('renders all invoice rows', () => {
    render(<InvoicesTable invoices={mockInvoices} />);
    // 4 rows in tbody
    const rows = screen.getAllByRole('row');
    // 1 header row + 4 body rows
    expect(rows).toHaveLength(5);
  });

  it('uses orion design tokens for table border', () => {
    const { container } = render(<InvoicesTable invoices={mockInvoices} />);
    const tableWrapper = container.firstElementChild as HTMLElement;
    expect(tableWrapper.className).toContain('border-orion-border');
  });

  it('uses orion hover pattern on rows', () => {
    render(<InvoicesTable invoices={mockInvoices} />);
    const rows = screen.getAllByRole('row');
    // Body rows (index 1+) should have hover pattern
    const bodyRow = rows[1];
    expect(bodyRow.className).toContain('hover:bg-orion-gold/[0.04]');
  });
});
