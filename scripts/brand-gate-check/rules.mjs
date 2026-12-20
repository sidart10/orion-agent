export const RULES = [
  {
    id: 'raw-tailwind-color',
    regex: /\b(text|bg|border)-(gray|red|blue|green|amber|emerald|yellow|zinc)-\d+\b/g,
    severity: 'error',
    message: 'Raw Tailwind color — use orion-* token',
  },
  {
    id: 'dark-variant',
    regex: /\bdark:(text|bg|border)-/g,
    severity: 'error',
    message: '`dark:` variants forbidden — tokens auto-adapt',
  },
  {
    id: 'mono-font',
    regex: /\bfont-mono\b|font-family:\s*(monospace|['"]?JetBrains|['"]?SF Mono|['"]?Menlo)/g,
    severity: 'error',
    message: 'No mono fonts in UI (DESIGN.md)',
  },
  {
    id: 'italic',
    regex: /\bitalic\b/g,
    severity: 'error',
    message: 'No italics (DESIGN.md; locked 2026-04-17)',
  },
  {
    id: 'rounded-without-spin',
    // Match real no-op `rounded-*` utilities only. Excludes the CANONICAL
    // carve-out classes (.rounded-{dot,card,pill}) that globals.css §6/§11/§14
    // intentionally un-reset to a real radius — those are blessed, not no-ops.
    regex: /\brounded(?!-(?:dot|card|pill))(-(sm|md|lg|xl|2xl|full|none))?\b/g,
    severity: 'warning',
    message:
      'rounded-* is a no-op (border-radius: 0 !important). Allowed only on `animate-spin` + the canonical .rounded-{dot,card,pill} carve-outs (globals.css §6/§11/§14).',
    // Skip `animate-spin` lines AND comment lines (// or *) — the word "rounded"
    // in prose/JSDoc is not a class and must not trip the gate.
    guardRegex: /animate-spin|^\s*(?:\/\/|\*|\/\*)/,
  },
  {
    id: 'multi-gold-primary',
    // A gold PRIMARY ACTION = a solid gold fill or the default (gold) Button.
    // Opacity-tinted gold (`bg-orion-gold/NN`, used for subtle badge/label/active
    // backgrounds) and gold TEXT (`text-orion-gold`, used for emphasis/links) are
    // NOT primary actions, so they no longer inflate the count.
    regex: /bg-orion-gold(?!\/)|variant="default"/g,
    severity: 'warning',
    message:
      '>1 gold primary action per file — gold is scarce (DESIGN.md). Counts solid bg-orion-gold fills + variant="default" only.',
    countThreshold: 2,
  },
]
