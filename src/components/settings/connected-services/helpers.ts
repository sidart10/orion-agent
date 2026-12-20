import type { ConnectedAccountInfo } from '@/lib/ipc/connection-cache'

/** Status display mapping using Orion design tokens */
export function getStatusDisplay(account: ConnectedAccountInfo): { label: string; color: string; dotColor: string } {
  switch (account.status) {
    case 'ACTIVE':
      return { label: 'Active', color: 'text-orion-success', dotColor: 'bg-orion-success' }
    case 'EXPIRED':
      return { label: 'Expired', color: 'text-orion-warning', dotColor: 'bg-orion-warning' }
    case 'FAILED':
      return { label: 'Failed', color: 'text-orion-error', dotColor: 'bg-orion-error' }
    case 'INACTIVE':
    case 'INITIATED':
    case 'INITIALIZING':
      return { label: account.status.charAt(0) + account.status.slice(1).toLowerCase(), color: 'text-orion-fg-muted', dotColor: 'bg-orion-fg-muted/50' }
    default:
      return { label: 'Unknown', color: 'text-orion-fg-muted', dotColor: 'bg-orion-fg-muted/50' }
  }
}

/** Get display label for an account */
export function getAccountLabel(account: ConnectedAccountInfo): string {
  if (account.accountAlias) return account.accountAlias
  // Truncate the nanoid-style ID for display
  return `Account ${account.id.slice(0, 8)}...`
}

/** Check if a toolkit has any active (non-disabled) accounts */
export function hasActiveAccounts(accounts: ConnectedAccountInfo[], toolkit: string): boolean {
  return accounts.some(a => a.toolkit === toolkit && !a.isDisabled && a.status === 'ACTIVE')
}

/** Get all accounts for a specific toolkit */
export function getToolkitAccounts(accounts: ConnectedAccountInfo[], toolkit: string): ConnectedAccountInfo[] {
  return accounts.filter(a => a.toolkit === toolkit)
}

/** Get the status dot color class for a toolkit's overall status */
export function getServiceStatusDot(accounts: ConnectedAccountInfo[], toolkit: string): string {
  const toolkitAccounts = getToolkitAccounts(accounts, toolkit)
  if (toolkitAccounts.length === 0) return ''
  if (toolkitAccounts.some(a => a.status === 'ACTIVE' && !a.isDisabled)) return 'bg-orion-success'
  if (toolkitAccounts.some(a => a.status === 'EXPIRED')) return 'bg-orion-warning'
  if (toolkitAccounts.some(a => a.status === 'FAILED')) return 'bg-orion-error'
  return 'bg-orion-fg-muted/50'
}
