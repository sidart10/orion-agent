> Last verified against code: **2026-11-11**.

# Motion Conventions

[`motion`](https://motion.dev) (`motion@^12` in `package.json`) is Orion's single JS animation library. This doc covers the import path, the mandatory `useReducedMotion` gate, the token vocabulary, and the boundary between `motion` and plain CSS. Motion is **additive**: most animated UI uses CSS transitions and keyframes and stays that way. Companion module: `src/lib/motion/tokens.ts` and `src/lib/motion/index.ts`. Design intent: `DESIGN.md` §8.

To list the components that use `motion` today: `rg -l "from ['\"](motion/react|@/lib/motion)['\"]" src/components`.

## Rule 1: Single import path — `motion/react`

```tsx
import { motion, AnimatePresence, useReducedMotion } from 'motion/react'
// OR the barrel that also re-exports DURATION/EASE/ms:
import { motion, AnimatePresence, useReducedMotion, DURATION, EASE } from '@/lib/motion'
```

- NEVER `framer-motion` (legacy name; superseded by `motion`).
- NEVER the bare `motion` DOM entry (`import { animate } from 'motion'`) for React components.
- No other animation library.

## Rule 2: Always `"use client"`

`next.config.ts` uses `output: 'export'` (static export). `motion/react` components are client-only — any file using `motion.*`, `AnimatePresence`, or `useReducedMotion` starts with `"use client"`.

## Rule 3: `useReducedMotion()` is MANDATORY

The `@media (prefers-reduced-motion: reduce)` blocks in `design-system/styles/globals.css` (on every element, one sets `transition: none` and another forces `animation-duration` / `transition-duration` to `0.01ms` with a single iteration; the rest set `animation: none` or `transition: none` on specific classes) cover ONLY CSS animations and transitions. They do **not** cover JS motion driven by `motion/react`. Every motion surface reads the hook and degrades to instant:

```tsx
const reduce = useReducedMotion()
// gate the layout/transition:
<motion.div
  layout={!reduce}
  initial={false}
  transition={reduce ? { duration: 0 } : { duration: DURATION.entrance, ease: EASE.luxury }}
/>
// AnimatePresence exits: drop the exit prop (or zero its duration) when reduce is true.
```

`initial={false}` on the first mount avoids an entrance flash on already-present elements.

## Rule 4: Consume DURATION / EASE tokens — no magic numbers

Import from `@/lib/motion/tokens` (or the `@/lib/motion` barrel). The values mirror the duration and easing tokens in `design-system/styles/globals.css`; change both together. No hardcoded `0.18` / `180` literals where a token exists.

| Token | Value | CSS source | In use |
| --- | --- | --- | --- |
| `DURATION.state` | 0.1s (100ms) | `--duration-state` | yes |
| `DURATION.exit` | 0.15s (150ms) | `--duration-exit` | no consumer yet |
| `DURATION.entrance` | 0.2s (200ms) | `--duration-entrance` | yes (most surfaces) |
| `DURATION.canvas` | 0.3s (300ms) | `--duration-canvas` | yes |
| `EASE.luxury` | `[0.4,0,0.2,1]` | `--easing-luxury` | yes (every token-eased surface) |
| `EASE.orion` | `[0.25,0.46,0.45,0.94]` | `--orion-easing` | no consumer yet |
| `EASE.elegant` | `[0.19,1,0.22,1]` | `--orion-easing-elegant` | no consumer yet |
| `EASE.launchpad` | `[0.16,1,0.3,1]` | JS-only name (same curve as unnamed literals in the `animate-slide-in` / `slide-up` CSS) | no consumer yet |

"In use" is from `rg -n '(DURATION|EASE)\.' src --glob '!src/lib/motion/**'`.

**UNIT GOTCHA:** CSS uses **milliseconds** (`200ms`); `motion/react` uses **seconds** in `transition={{ duration }}`. `DURATION` is in seconds. `ms()` from the token module converts back to milliseconds.

Known exceptions in shipped code:
- `src/components/onboarding/wizard/OnboardingWizard.tsx` inlines `duration: 0.18, ease: [0.2, 0, 0, 1]`.
- `src/components/canvas/background-tasks/RunActivityView.tsx` runs a perpetual pulse in `motion` with a literal `duration: 1.4, repeat: Infinity` (a magic number, and a pulse that Rule 5 assigns to CSS).

## Rule 5: When to use `motion` vs plain CSS

| Use `motion/react` for | Use plain CSS transition for (STAYS CSS) |
| --- | --- |
| Enter/exit via `AnimatePresence` (mount/unmount) | Hover/focus color + opacity (`orion-component-standards.md` Rule 3) |
| Layout / shared-element travel via `layoutId` | Spinners, pulses, always-on decorative keyframes |
| Gesture / drag interactions | Simple one-shot reveals already handled by `@layer` keyframes |
| Orchestrated staggered reveals | Existing CSS transitions (do NOT rewrite them in `motion`) |

The canonical hover patterns in `orion-component-standards.md` Rule 3 are CSS — do NOT port them to motion.

## Rule 6: Editorial restraint (AI-WITH-YOU)

Per `ai-with-you-gate.md` and repo-root `DESIGN.md` §8: motion is subtle and purposeful, in the 100–300ms range. No bounce, overshoot or spring wobble on primary surfaces. Gold scarcity applies to motion too: animate the user's last move, not decoration.

## Rule 7: No cross-mount `layoutId`, no `AnimatePresence` around the launchpad

The launchpad ↔ chat swap is an **instant** swap owned by `src/components/chat/ChatColumn.tsx`; `src/components/chat/LaunchpadView.tsx` contains no motion (its header comment states the invariant). A shared composer `layoutId` across the two conditionally-mounted trees, or an `AnimatePresence` exit wrapper around the launchpad, leaves a zombie launchpad mounted above restored messages or the hero composer stuck invisible under React 19 Strict Mode double-mount. The transition feel comes from the dock composer's `motion.div` entrance in `ChatColumn.tsx` (`DURATION.entrance` + `EASE.luxury`, gated on `useReducedMotion()`). Never share a `layoutId` across conditionally-mounted trees.

## Rule 8: Optional bundle optimization (`LazyMotion` + `m`)

For large always-mounted trees you may opt into `LazyMotion` + the `m` component with `domAnimation` / `domMax` feature bundles. Not mandated; nothing in `src/` uses it.

## Reference

- `src/lib/motion/tokens.ts` — DURATION / EASE / `ms()`
- `src/lib/motion/index.ts` — barrel re-export
- `src/components/chat/ChatColumn.tsx` — reference surface: the dock composer entrance after the launchpad → chat swap
- `design-system/styles/globals.css` — the CSS duration and easing tokens and the reduced-motion blocks

## Related docs

- [orion-component-standards.md](orion-component-standards.md): Rule 3 (hover stays CSS), Rule 4 (radius)
- [tailwind-v4-conventions.md](tailwind-v4-conventions.md): `@theme` token home and the CSS layer cascade
- [new-chat-launchpad.md](new-chat-launchpad.md): the launchpad surface (no motion)
- [chat-stream-and-composer.md](chat-stream-and-composer.md): the composer entrance and the streaming indicators
- [ai-with-you-gate.md](ai-with-you-gate.md): the restraint mandate
