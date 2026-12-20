/**
 * ProgressCircle — SVG progress ring
 *
 * Pure component with zero external dependencies.
 * Renders a circular progress indicator with color thresholds:
 *   >=80% → orion-success (green)
 *   >=50% → orion-warning (amber)
 *   <50%  → orion-error (red)
 */

interface ProgressCircleProps {
  progress: number;      // 0-100
  size?: number;         // default 32
  strokeWidth?: number;  // default 3
  className?: string;
}

function getColorClass(progress: number): string {
  if (progress >= 80) return 'text-orion-success';
  if (progress >= 50) return 'text-orion-warning';
  return 'text-orion-error';
}

export function ProgressCircle({
  progress,
  size = 32,
  strokeWidth = 3,
  className = '',
}: ProgressCircleProps) {
  const clamped = Math.max(0, Math.min(100, progress));
  const radius = (size - strokeWidth * 2) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - clamped / 100);
  const center = size / 2;

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className={className}
    >
      {/* Background track */}
      <circle
        cx={center}
        cy={center}
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        className="text-orion-border"
      />

      {/* Filled arc */}
      <circle
        cx={center}
        cy={center}
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        className={getColorClass(clamped)}
        strokeDasharray={circumference}
        style={{
          strokeDashoffset: `${offset}`,
          transform: 'rotate(-90deg)',
          transformOrigin: '50% 50%',
        }}
      />

      {/* Center text */}
      <text
        x={center}
        y={center}
        textAnchor="middle"
        dominantBaseline="central"
        className="text-orion-fg-muted"
        style={{ fontSize: '9px' }}
      >
        {Math.round(clamped)}%
      </text>
    </svg>
  );
}
