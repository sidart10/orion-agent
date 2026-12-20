/**
 * DOM visibility helpers.
 *
 * AppShell keeps the chat surface MOUNTED but display-hidden (Tailwind
 * `hidden` on a wrapper div) while a full-page view or the project landing is
 * active. Document/window-level key handlers inside the chat subtree used to
 * be torn down by unmount on view switch; now they must gate on actual
 * visibility so an invisible permission prompt or question surface never
 * captures global keys on another page.
 */

/**
 * True when `el` is effectively hidden (display:none on itself or any
 * ancestor), per `Element.checkVisibility()`.
 *
 * jsdom (unit tests) does not implement `checkVisibility` — and applies no
 * stylesheet CSS anyway — so when the API is missing the element is treated
 * as VISIBLE, keeping keyboard paths exercised in tests.
 */
export function isElementHidden(el: Element | null): boolean {
  if (!el) return false;
  if (typeof el.checkVisibility !== 'function') return false;
  return !el.checkVisibility();
}
