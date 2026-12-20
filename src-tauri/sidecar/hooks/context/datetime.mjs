/**
 * Date/time awareness context for the para-context-hook.
 *
 * Provides current day, date, time, and timezone as a rendered
 * reminder template string for ambient awareness injection.
 */

import { renderReminder } from './rendering.mjs';

/**
 * Build a human-readable date/time context string.
 * Uses the awareness-datetime reminder template.
 *
 * @returns {string}
 */
export function getDateTimeContext() {
  const now = new Date();
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  const dayOfWeek = days[now.getDay()];
  const month = months[now.getMonth()];
  const date = `${month} ${now.getDate()}, ${now.getFullYear()}`;

  const hours = now.getHours();
  const minutes = String(now.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  const displayHours = hours % 12 || 12;
  const time = `${displayHours}:${minutes} ${ampm}`;

  const tz = Intl.DateTimeFormat('en-US', { timeZoneName: 'short' })
    .formatToParts(now)
    .find(p => p.type === 'timeZoneName')?.value || 'UTC';

  const rendered = renderReminder('awareness-datetime', {
    DAY_OF_WEEK: dayOfWeek,
    DATE: date,
    TIME: time,
    TIMEZONE: tz,
  });
  return rendered || `Current: ${dayOfWeek}, ${date}, ${time} ${tz}`;
}
