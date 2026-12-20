/**
 * Date Helpers
 *
 * Dependency-free date/time formatting utilities. Extracted from
 * cron-helpers.ts so surfaces that only need relative/date-time formatting
 * (e.g. the home LaunchpadView) don't pull in cronstrue via cron-helpers.
 * cron-helpers re-exports these for back-compat.
 */

/**
 * Format an ISO timestamp as a relative time string.
 * Handles both past ("2h ago") and future ("in 3d") timestamps.
 * Returns "Never" for null/undefined, "--" for unparseable dates.
 */
export function formatRelativeTime(isoDate: string | null | undefined): string {
  if (!isoDate) return 'Never';
  const ms = Date.now() - new Date(isoDate).getTime();
  if (isNaN(ms)) return '--';
  const sec = Math.floor(Math.abs(ms) / 1000);
  const future = ms < 0;
  if (sec < 60) return future ? 'in <1m' : 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return future ? `in ${min}m` : `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return future ? `in ${hr}h` : `${hr}h ago`;
  const days = Math.floor(hr / 24);
  return future ? `in ${days}d` : `${days}d ago`;
}

/**
 * Format an ISO timestamp as a locale-friendly date-time string.
 * "Feb 16, 9:00 AM"
 */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '--';
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}
