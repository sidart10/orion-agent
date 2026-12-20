/**
 * Motion tokens — JS mirror of the CSS animation scale.
 *
 * SINGLE SOURCE OF TRUTH for animation timing: design-system/styles/globals.css
 * (the `--duration-*` / `--easing-*` / legacy `--orion-easing*` tokens).
 * This file restates those values as JS constants so the `motion` package and the
 * existing CSS transitions share ONE vocabulary.
 *
 * UNIT GOTCHA: CSS durations are in MILLISECONDS (`200ms`); the `motion` package
 * (motion/react) expects SECONDS in `transition={{ duration }}`. The DURATION map
 * below is therefore in SECONDS. Use `ms()` if you need the CSS-style ms value.
 *
 * If you change one of those tokens in globals.css, change it here too.
 */

/**
 * Animation durations in SECONDS (motion/react native unit).
 * Mirrors design-system/styles/globals.css:
 *   --duration-state: 100ms | --duration-exit: 150ms
 *   --duration-entrance: 200ms | --duration-canvas: 300ms
 */
export const DURATION = {
  /** 100ms — micro state changes (toggles, instant feedback). `--duration-state` */
  state: 0.1,
  /** 150ms — exit/dismiss animations. `--duration-exit` */
  exit: 0.15,
  /** 200ms — entrance/reveal animations. `--duration-entrance` */
  entrance: 0.2,
  /** 300ms — canvas/panel-scale transitions. `--duration-canvas` */
  canvas: 0.3,
} as const

/**
 * Easing curves as cubic-bezier tuples (motion/react `ease` / `transition.ease`).
 * Mirrors design-system/styles/globals.css:
 *   --easing-luxury: cubic-bezier(0.4, 0, 0.2, 1)        (primary editorial ease)
 *   --orion-easing: cubic-bezier(0.25, 0.46, 0.45, 0.94) (legacy smooth)
 *   --orion-easing-elegant: cubic-bezier(0.19, 1, 0.22, 1)
 * `launchpad` is the editorial entrance ease used by the new-chat reference surface.
 */
export const EASE = {
  /** cubic-bezier(0.4, 0, 0.2, 1) — primary editorial ease. `--easing-luxury` */
  luxury: [0.4, 0, 0.2, 1],
  /** cubic-bezier(0.25, 0.46, 0.45, 0.94) — legacy smooth. `--orion-easing` */
  orion: [0.25, 0.46, 0.45, 0.94],
  /** cubic-bezier(0.19, 1, 0.22, 1) — elegant decel. `--orion-easing-elegant` */
  elegant: [0.19, 1, 0.22, 1],
  /** cubic-bezier(0.16, 1, 0.3, 1) — launchpad entrance (editorial expo-out). */
  launchpad: [0.16, 1, 0.3, 1],
} as const

/** Convert a DURATION (seconds) back to a CSS-style millisecond number. */
export function ms(seconds: number): number {
  return Math.round(seconds * 1000)
}

export type DurationToken = keyof typeof DURATION
export type EaseToken = keyof typeof EASE
