/**
 * OrionLogo — Inline SVG brand mark
 *
 * Didone serif O with Orion constellation dots inside.
 * Derived from the R3 V4 generated logo (gold on dark).
 *
 * @example
 * <OrionLogo size={32} variant="gold-on-transparent" />
 */

export interface OrionLogoProps {
  /** Pixel size (width & height). Default: 32 */
  size?: number
  /** Visual variant */
  variant?: 'gold-on-dark' | 'gold-on-transparent' | 'monochrome'
  /** Additional CSS classes */
  className?: string
  /** Accessible label. Default: "Orion Agent logo" */
  'aria-label'?: string
}

/**
 * Constellation dot positions (viewBox 200×200).
 * Approximate Orion Hunter pattern:
 *   shoulders → belt → knees/feet + accent stars
 */
const CONSTELLATION_DOTS = [
  // Shoulders
  { cx: 78, cy: 62, r: 4.5 },   // Betelgeuse (left shoulder)
  { cx: 122, cy: 55, r: 3.5 },  // Bellatrix (right shoulder)
  // Belt (3 tight diagonal stars)
  { cx: 88, cy: 95, r: 5 },     // Alnitak
  { cx: 100, cy: 100, r: 5.5 }, // Alnilam (center, largest)
  { cx: 112, cy: 105, r: 4.5 }, // Mintaka
  // Knees / feet
  { cx: 75, cy: 138, r: 4 },    // Saiph (left knee)
  { cx: 125, cy: 142, r: 3.5 }, // Rigel (right foot)
  // Accent stars (smaller, scattered)
  { cx: 95, cy: 75, r: 2.5 },   // Sword region upper
  { cx: 102, cy: 118, r: 2.5 }, // Sword region lower
  { cx: 88, cy: 125, r: 2 },    // Nebula accent
  { cx: 115, cy: 78, r: 2 },    // Upper right accent
] as const

export function OrionLogo({
  size = 32,
  variant = 'gold-on-transparent',
  className,
  'aria-label': ariaLabel = 'Orion Agent logo',
}: OrionLogoProps) {
  const gold = '#D4AF37'
  const dark = '#1A1A1A'

  const fill = variant === 'monochrome' ? 'currentColor' : gold
  const showBg = variant === 'gold-on-dark'

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 200 200"
      role="img"
      aria-label={ariaLabel}
      className={className}
    >
      {showBg && <rect width="200" height="200" fill={dark} />}

      {/* Didone O — outer and inner ellipses subtracted via evenodd */}
      <path
        fillRule="evenodd"
        d={[
          // Outer ellipse (rx=68, ry=80) centered at 100,100
          'M100,20',
          'C137.6,20 168,55.8 168,100',
          'C168,144.2 137.6,180 100,180',
          'C62.4,180 32,144.2 32,100',
          'C32,55.8 62.4,20 100,20',
          'Z',
          // Inner ellipse cutout — slightly narrower sides for Didone thick-thin
          // rx=52 on sides (thick stroke), ry=68 top/bottom (thin stroke)
          'M100,32',
          'C130.9,32 156,60.7 156,100',
          'C156,139.3 130.9,168 100,168',
          'C69.1,168 44,139.3 44,100',
          'C44,60.7 69.1,32 100,32',
          'Z',
        ].join(' ')}
        fill={fill}
      />

      {/* Constellation dots */}
      {CONSTELLATION_DOTS.map((dot, i) => (
        <circle key={i} cx={dot.cx} cy={dot.cy} r={dot.r} fill={fill} />
      ))}
    </svg>
  )
}
