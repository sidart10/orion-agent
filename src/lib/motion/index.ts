/**
 * Motion barrel — ergonomic single-import for Orion's animation primitive.
 *
 * `motion` is Orion's SINGLE JS animation library (NEVER framer-motion, NEVER the
 * bare `motion` DOM entry). See docs/design/reference/motion-conventions.md.
 *
 * Consumers MAY import directly from 'motion/react' instead — this barrel is a
 * convenience that co-locates the primitives with the shared DURATION/EASE tokens.
 *
 * @example
 * 'use client'
 * import { motion, AnimatePresence, useReducedMotion, DURATION, EASE } from '@/lib/motion'
 */

export { motion, AnimatePresence, useReducedMotion } from 'motion/react'
export { DURATION, EASE, ms, type DurationToken, type EaseToken } from './tokens'
