/**
 * Anti-slop linter for generated HTML artifacts.
 *
 * Ported from Open Design's `apps/daemon/src/lint-artifact.ts` (Apache-2.0)
 * into Orion's dual-engine sidecar. Drops TypeScript types; behavior is
 * preserved verbatim (proven by the ported test suite at
 * tests/unit/sidecar/design-systems/lint-artifact.spec.ts).
 *
 * Runs grep-style checks against an artifact body and returns a list of
 * structured findings. P0 findings indicate the artifact is regressing
 * to AI-slop tropes (purple gradients, emoji feature icons, sans-serif
 * display, invented metrics, lorem-style filler) and are surfaced back
 * to the agent as a system message so it can self-correct on the next
 * turn. P1/P2 findings are advisories.
 *
 * The linter is deliberately greppy: cheap, deterministic, and trivial
 * to extend. It does NOT parse HTML — false positives are tolerable
 * because each finding includes a snippet so the agent can verify.
 *
 * In Orion this runs from a PostToolUse hook on the `mcp__canvas__canvas`
 * tool (action 'html'), reading the generated HTML from the tool INPUT.
 * It NEVER mutates the artifact — findings are surfaced to the agent as a
 * system reminder (AI-WITH-YOU: the user owns the corrected re-emit).
 *
 * @typedef {'P0'|'P1'|'P2'} LintSeverity
 * @typedef {{ severity: LintSeverity, id: string, message: string, fix: string, snippet?: string }} LintFinding
 * @typedef {{ prop: string, value: string }} CssDeclaration
 * @typedef {{ selectors: string[], tokens: Map<string,string>, isDefault: boolean, themeKeys: Set<string> }} CssTokenScope
 */

const PURPLE_HEXES = [
  // Tailwind violet / purple — the original AI-slop palette.
  '#a855f7', '#9333ea', '#7c3aed', '#6d28d9', '#581c87',
  '#8b5cf6', '#a78bfa', '#c4b5fd', '#ddd6fe', '#ede9fe',
  // Tailwind indigo — Refero's #1 reported AI tell. Common solid uses
  // (button fill, accent badge), not just gradients, are flagged
  // separately by `ai-default-indigo` below.
  '#6366f1', '#4f46e5', '#4338ca', '#3730a3', '#312e81',
  '#818cf8', '#a5b4fc', '#c7d2fe', '#e0e7ff', '#eef2ff',
];

// Blue / cyan stops used in the documented "blue→cyan two-stop trust
// gradient" cardinal sin. The purple-gradient rule only catches gradients
// containing a violet/indigo hex or the literal `purple`/`violet` keyword,
// so a pure blue→cyan gradient slipped past P0. The `trust-gradient` rule
// pairs these against each other to close the gap.
const TRUST_GRADIENT_BLUE_HEXES = [
  // Tailwind blue 500–900 + 400/300/200.
  '#3b82f6', '#2563eb', '#1d4ed8', '#1e40af', '#1e3a8a',
  '#60a5fa', '#93c5fd', '#bfdbfe',
  // Tailwind sky 400–700 — the same blue→cyan ramp under a different name.
  '#0ea5e9', '#0284c7', '#0369a1', '#38bdf8', '#7dd3fc',
];
const TRUST_GRADIENT_CYAN_HEXES = [
  // Tailwind cyan 500–900 + 400/300/200.
  '#06b6d4', '#0891b2', '#0e7490', '#155e75', '#164e63',
  '#22d3ee', '#67e8f9', '#a5f3fc',
];

// Subset of PURPLE_HEXES that constitute the canonical "default LLM
// accent" — even a single solid use is a tell. The DESIGN.md provides
// `var(--accent)`; if a brief truly needs indigo, the design system
// should encode it explicitly so we know it's intentional.
//
// Keep this in sync with the explicit list in `prompts/craft/anti-ai-slop.md`'s
// "Default Tailwind indigo as accent" cardinal-sin entry — the prompt
// contract documents the exact set the lint enforces.
const AI_DEFAULT_INDIGO = [
  '#6366f1', '#4f46e5', '#4338ca', '#3730a3',
  '#8b5cf6', '#7c3aed', '#a855f7',
];

const SLOP_EMOJI = [
  '✨', '🚀', '🎯', '⚡', '🔥', '💡', '📈', '🎨', '🛡️', '🌟',
  '💪', '🎉', '👋', '🙌', '✅', '⭐', '🏆',
];

// Simple sentinel words for invented-metric copy. Catching every claim is
// hopeless; we look for the canonical AI-startup phrasings.
const INVENTED_METRIC_PATTERNS = [
  /\b10×\s+(faster|better|easier)\b/i,
  /\b100×\s+(faster|better)\b/i,
  /\b99\.\d+%\s+uptime\b/i,
  /\bzero[- ]downtime\b/i,
  /\b3×\s+more\s+(productive|efficient)\b/i,
];

const FILLER_PATTERNS = [
  /\bfeature\s+(one|two|three|1|2|3)\b/i,
  /\blorem\s+ipsum\b/i,
  /\bdolor\s+sit\s+amet\b/i,
  /\bplaceholder\s+text\b/i,
  /\bsample\s+content\b/i,
];

// Display-face check: an h1 / h2 / h3 element whose `font-family` lands on
// Inter / Roboto / Arial / -apple-system without an actual serif before it.
// We check the `<style>` block specifically; inline styles are checked too.
const DISPLAY_SANS_RE =
  /(?:h1|h2|h3|\.h-?(?:hero|xl|lg|md))[^{}]*\{[^}]*font-family\s*:\s*["']?(?:Inter|Roboto|Arial|-apple-system|system-ui|SF\s+Pro)/i;

/**
 * Run all checks against an HTML artifact body. Returns an array of
 * findings. The checks are intentionally independent so adding a new
 * one only means appending to this function.
 *
 * @param {unknown} rawHtml
 * @returns {LintFinding[]}
 */
export function lintArtifact(rawHtml) {
  /** @type {LintFinding[]} */
  const out = [];
  if (typeof rawHtml !== 'string' || rawHtml.length === 0) return out;

  // Strip HTML comments before any pattern matching — comments often contain
  // pedagogical examples ("paste a `<section class="slide">` here") that
  // would otherwise fire false positives for the section / slide checks.
  const html = rawHtml.replace(/<!--[\s\S]*?-->/g, '');

  // ── P0-1: purple gradient backgrounds ─────────────────────────────
  for (const hex of PURPLE_HEXES) {
    const re = new RegExp(
      `linear-gradient\\([^)]*${escapeRe(hex)}[^)]*\\)`,
      'i',
    );
    const m = re.exec(html);
    if (m) {
      out.push({
        severity: 'P0',
        id: 'purple-gradient',
        message: `Found a violet/purple gradient using ${hex} — anti-slop list says no.`,
        fix: 'Replace the gradient with a flat surface (var(--bg) or var(--surface)) or use the active accent at a single intensity, not in a gradient.',
        snippet: clip(m[0]),
      });
      break;
    }
  }
  // Also catch the literal "purple"/"violet" keyword in a linear-gradient.
  if (out.find((f) => f.id === 'purple-gradient') === undefined) {
    const m = /linear-gradient\([^)]*\b(purple|violet)\b[^)]*\)/i.exec(html);
    if (m) {
      out.push({
        severity: 'P0',
        id: 'purple-gradient',
        message: `Found a "${m[1]}" keyword inside a gradient — anti-slop.`,
        fix: 'Remove the gradient or swap to a single solid color from the active design tokens.',
        snippet: clip(m[0]),
      });
    }
  }

  // ── P0-1c: blue→cyan "trust" two-stop gradient ─────────────────────
  // craft/anti-ai-slop.md documents three flavours of the two-stop
  // "trust" gradient — purple→blue, blue→cyan, indigo→pink. The first
  // and third are caught by `purple-gradient` (the relevant indigo/violet
  // hex appears in PURPLE_HEXES), but a pure blue→cyan gradient has no
  // overlap with that list. Skip if purple-gradient already fired so we
  // emit a single corrective signal per artifact.
  if (out.find((f) => f.id === 'purple-gradient') === undefined) {
    const tg = detectBlueCyanTrustGradient(html);
    if (tg) {
      out.push({
        severity: 'P0',
        id: 'trust-gradient',
        message: `Found a blue→cyan two-stop "trust" gradient — anti-slop list says no.`,
        fix: 'Replace the gradient with a flat surface (var(--bg) or var(--surface)) or use a single design-token color. Two-stop blue→cyan trust gradients are a SaaS hero cliché.',
        snippet: clip(tg),
      });
    }
  }

  // ── P0-1b: solid AI-default indigo as accent ──────────────────────
  // Even outside a gradient, a single use of #6366f1 et al. is the
  // textbook LLM tell. Fire only if purple-gradient didn't already.
  // Strip token-definition blocks first: a brief whose accent is
  // intentionally indigo declares it as `--accent: #6366f1` inside a
  // global theme scope and uses var(--accent) downstream — the design
  // system speaking, not the model defaulting. Component-local vars
  // (e.g. `.cta { --cta-bg: #6366f1; }`) stay in scope so the lint still
  // catches indigo laundered through a local var.
  if (out.find((f) => f.id === 'purple-gradient') === undefined) {
    const htmlForIndigo = stripTokenBlocks(html);
    for (const hex of AI_DEFAULT_INDIGO) {
      const re = new RegExp(escapeRe(hex), 'i');
      const m = re.exec(htmlForIndigo);
      if (m) {
        out.push({
          severity: 'P0',
          id: 'ai-default-indigo',
          message: `Found a default LLM accent color (${hex}) — this is the most-reported AI design tell.`,
          fix: 'Replace with var(--accent) from the active DESIGN.md. If the brief truly requires indigo, encode it as the design system\'s accent so it reads as intentional, not default.',
          snippet: clip(m[0]),
        });
        break;
      }
    }
  }

  // ── P0-2: emoji used as feature/UI icons ──────────────────────────
  for (const e of SLOP_EMOJI) {
    if (html.includes(e)) {
      // Only flag if it appears in a structural context — heading,
      // button, list item — not in body prose.
      const re = new RegExp(
        `<(?:h[1-6]|button|li|span class="[^"]*icon[^"]*")[^>]*>[^<]*${escapeRe(e)}`,
        'i',
      );
      const m = re.exec(html);
      if (m) {
        out.push({
          severity: 'P0',
          id: 'emoji-icon',
          message: `Emoji "${e}" used as a UI icon — anti-slop list says SVG monoline only.`,
          fix: 'Replace with a small inline SVG icon (1.6–1.8px stroke, currentColor) or remove the icon entirely.',
          snippet: clip(m[0]),
        });
        break;
      }
    }
  }

  // ── P0-3: rounded card with left-border accent ────────────────────
  const leftAccentRe =
    /\.[a-z-]+\s*\{[^}]*border-left\s*:\s*\d+px\s+solid\s+[^;]+;[^}]*border-radius\s*:\s*[1-9]/i;
  const lam = leftAccentRe.exec(html);
  if (lam) {
    out.push({
      severity: 'P0',
      id: 'left-accent-card',
      message: 'Rounded card with a coloured left border — the canonical AI-slop card pattern.',
      fix: 'Drop either the border-radius (set 0px) or the border-left. Cards in the OD seed use hairline borders all-round, no left accent.',
      snippet: clip(lam[0]),
    });
  }

  // ── P0-4: sans-serif display face ─────────────────────────────────
  // Skill seeds bind --font-display to a serif. Catch the case where a
  // generated artifact reverts this on h1/h2/h3 to system-sans.
  const dm = DISPLAY_SANS_RE.exec(html);
  if (dm) {
    out.push({
      severity: 'P0',
      id: 'sans-display',
      message: 'A heading rule uses Inter / Roboto / system-sans as the display face — not the serif the seed binds.',
      fix: 'Use `font-family: var(--font-display)` on h1/h2/h3 and let the active design system pick the serif. Override only if the active direction is "tech / utility" or "modern minimal".',
      snippet: clip(dm[0]),
    });
  }

  // ── P0-5: invented metric phrasing ────────────────────────────────
  for (const re of INVENTED_METRIC_PATTERNS) {
    const m = re.exec(html);
    if (m) {
      out.push({
        severity: 'P0',
        id: 'invented-metric',
        message: `Suspected invented metric: "${m[0]}". Anti-slop list says: no numbers without a real source.`,
        fix: 'Either remove the claim or replace with a placeholder (— or a labelled stub) until the user supplies a real number.',
        snippet: clip(m[0]),
      });
      break;
    }
  }

  // ── P0-6: filler / lorem text ─────────────────────────────────────
  for (const re of FILLER_PATTERNS) {
    const m = re.exec(html);
    if (m) {
      out.push({
        severity: 'P0',
        id: 'filler-copy',
        message: `Filler copy detected: "${m[0]}". Pages should ship with real, brief-derived copy.`,
        fix: 'Replace with copy specific to the brief or delete the section entirely. An empty section is a design problem to solve with composition, not by inventing words.',
        snippet: clip(m[0]),
      });
      break;
    }
  }

  // ── P0-7: scrollIntoView (breaks iframe preview) ──────────────────
  if (/\.scrollIntoView\s*\(/.test(html)) {
    out.push({
      severity: 'P0',
      id: 'scroll-into-view',
      message: 'Element.scrollIntoView() detected — yanks the host page when an iframe boundary is crossed.',
      fix: 'Use `scrollTo({ left, top, behavior: "smooth" })` on the actual scroller (see simple-deck seed for the proven pattern).',
    });
  }

  // ── P1-0: ALL-CAPS without letter-spacing ─────────────────────────
  // Any `text-transform: uppercase` rule must pair with
  // `letter-spacing >= 0.06em` (or an absolute px equivalent). Iterate
  // every <style> block (artifacts often emit a reset block followed by
  // a tokens/components block) and scan each CSS body. Token-aware
  // tracking: collect per-scope `--name: value` declarations from global
  // theme scopes once, then pass them to the tracking helper so a rule
  // like `letter-spacing: var(--caps-tracking)` is judged by the token's
  // literal value in every applicable theme.
  const tokenScopes = extractCssTokens(html);
  outer: for (const styleBlock of html.matchAll(
    /<style[^>]*>([\s\S]*?)<\/style>/gi,
  )) {
    // Strip CSS comments before structural matching: a commented-out
    // rule renders no effect but the rule-shaped regex below would
    // otherwise match it and emit a spurious P1.
    const css = (styleBlock[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
    // Match a CSS rule body containing text-transform: uppercase. The
    // body alternation is `[^{}]*` (not `[^}]*`) so the regex matches
    // only innermost `selector { body }` rules — an `@media (...) {
    // .display { … } }` wrapper would otherwise be captured as one rule
    // and the same-rule font-size lost.
    const upperRe = /([^{}]*)\{([^{}]*text-transform\s*:\s*uppercase[^{}]*)\}/gi;
    let m;
    while ((m = upperRe.exec(css)) !== null) {
      const selector = (m[1] ?? '').trim();
      const body = m[2] ?? '';
      if (!hasAdequateUppercaseTracking(body, tokenScopes)) {
        out.push({
          severity: 'P1',
          id: 'all-caps-no-tracking',
          message: `Selector \`${selector.slice(0, 60)}\` sets text-transform: uppercase without sufficient letter-spacing (≥0.06em).`,
          fix: 'Add `letter-spacing: 0.08em` (typical) to the same rule. ALL CAPS without tracking looks cramped — Refero\'s typography rules call this out as a top-tier amateur tell.',
          snippet: clip(`${selector} { ${body.trim()} }`),
        });
        break outer;
      }
    }
  }

  // ── P1-0b: ALL-CAPS in inline style attributes ────────────────────
  // The <style>-block scan above misses inline declarations such as
  // `<span style="text-transform: uppercase">NEW</span>`, which the
  // browser still renders ALL CAPS. Run the same tracking check. Only
  // fire if the <style>-block scan didn't already produce this id, so
  // the agent gets a single corrective signal per artifact.
  if (out.find((f) => f.id === 'all-caps-no-tracking') === undefined) {
    const inlineStyleRe = /(?:^|\s)style\s*=\s*(["'])([\s\S]*?)\1/gi;
    let im;
    while ((im = inlineStyleRe.exec(html)) !== null) {
      const decl = im[2] ?? '';
      if (!/text-transform\s*:\s*uppercase/i.test(decl)) continue;
      if (!hasAdequateUppercaseTracking(decl, tokenScopes)) {
        out.push({
          severity: 'P1',
          id: 'all-caps-no-tracking',
          message:
            'Inline style sets text-transform: uppercase without sufficient letter-spacing (≥0.06em).',
          fix: 'Add `letter-spacing: 0.08em` (typical) to the same inline style. ALL CAPS without tracking looks cramped — Refero\'s typography rules call this out as a top-tier amateur tell.',
          snippet: clip(decl.trim()),
        });
        break;
      }
    }
  }

  // ── P1-1: external image URLs (CDN / unsplash / placehold.co) ─────
  // Allow data: urls and same-origin paths.
  const extImg =
    /<img[^>]+src=["']https?:\/\/(?:images\.unsplash\.com|placehold\.co|placekitten\.com|via\.placeholder\.com|picsum\.photos|loremflickr\.com)/i.exec(
      html,
    );
  if (extImg) {
    out.push({
      severity: 'P1',
      id: 'external-image',
      message: 'External placeholder image CDN detected — fragile, looks fake when it 404s.',
      fix: 'Use the .ph-img placeholder class shipped in the seed templates instead.',
      snippet: clip(extImg[0]),
    });
  }

  // ── P1-2: raw hex outside :root ───────────────────────────────────
  // Heuristic: count `#xxxxxx` occurrences inside the first <style> block,
  // outside the `:root{...}` declaration. Many is suspicious.
  const styleRe = /<style[^>]*>([\s\S]*?)<\/style>/i;
  const styleMatch = styleRe.exec(html);
  if (styleMatch) {
    const css = styleMatch[1] ?? '';
    const rootRe = /:root\s*\{[^}]*\}/g;
    const cssWithoutRoot = css.replace(rootRe, '');
    const hexes = cssWithoutRoot.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
    // Allow up to ~12 raw hex values outside :root. Device chrome
    // (mobile-app frame) has legitimate hardware-specific values in the
    // 8–10 range; raise the threshold so seed templates pass without
    // ceremony. More than ~12 signals tokens weren't honoured.
    if (hexes.length > 12) {
      out.push({
        severity: 'P1',
        id: 'raw-hex',
        message: `${hexes.length} raw hex values found outside :root — design tokens probably not honoured.`,
        fix: 'Move every color into the :root token block (--bg / --surface / --fg / --muted / --border / --accent) and reference via var(). Use color-mix() for derived tones.',
        snippet: hexes.slice(0, 6).join(' '),
      });
    }
  }

  // ── P1-3: too many accent uses in the rendered body ───────────────
  // Approximation: count `var(--accent)` references that appear OUTSIDE
  // the <style> block — i.e. inline styles in the rendered DOM, not the
  // class system definitions.
  const styleStripped = html.replace(/<style[\s\S]*?<\/style>/gi, '');
  const accentUsesInBody = (styleStripped.match(/var\(--accent\)/g) ?? []).length;
  if (accentUsesInBody > 6) {
    out.push({
      severity: 'P1',
      id: 'accent-overuse',
      message: `var(--accent) used ${accentUsesInBody} times inline in the body — likely overused per screen.`,
      fix: 'Cap accent usage at 2 visible uses per screen (one eyebrow + one CTA, OR one accent card + one tab). Demote the rest to var(--fg) or var(--muted).',
    });
  }

  // ── P2-1: missing comment-mode anchor on <section> ────────────────
  // Either `data-od-id` (web/mobile prototypes) or `data-screen-label`
  // (decks) counts.
  const sections = html.match(/<section\b[^>]*>/gi) ?? [];
  const tagged = sections.filter(
    (s) => /data-od-id\s*=/.test(s) || /data-screen-label\s*=/.test(s),
  ).length;
  if (sections.length > 0 && tagged < sections.length) {
    out.push({
      severity: 'P2',
      id: 'missing-section-anchor',
      message: `${sections.length - tagged} of ${sections.length} <section>s lack data-od-id (or data-screen-label).`,
      fix: 'Add data-od-id="kebab-slug" (or data-screen-label="01 Cover" for slides) to every top-level <section> so comment mode can target it.',
    });
  }

  // ── P2-2: missing slide theme classes (deck specifically) ──────────
  // Triggered only if the artifact looks deck-shaped (has .slide).
  if (/class\s*=\s*["'][^"']*\bslide\b/.test(html)) {
    const slideMatches = html.match(/<section\s+class\s*=\s*["'][^"']*\bslide\b[^"']*["']/gi) ?? [];
    const themed = slideMatches.filter((s) =>
      /\b(light|dark|hero\s+light|hero\s+dark)\b/.test(s),
    ).length;
    if (slideMatches.length > 0 && themed < slideMatches.length) {
      out.push({
        severity: 'P0',
        id: 'slide-theme-missing',
        message: `${slideMatches.length - themed} of ${slideMatches.length} slides lack a theme class (light / dark / hero light / hero dark).`,
        fix: 'Every <section class="slide"> must include exactly one theme class. Audit your slide list and add light/dark/hero modifiers.',
      });
    }
    // Theme rhythm: no 3+ same-theme in a row.
    const themeSeq = slideMatches
      .map((s) => {
        if (/hero\s+dark/.test(s)) return 'HD';
        if (/hero\s+light/.test(s)) return 'HL';
        if (/\bdark\b/.test(s)) return 'D';
        if (/\blight\b/.test(s)) return 'L';
        return '?';
      })
      .filter((t) => t !== '?');
    for (let i = 0; i < themeSeq.length - 2; i++) {
      const a = themeSeq[i];
      const isLight = (t) => t === 'L' || t === 'HL';
      const isDark = (t) => t === 'D' || t === 'HD';
      if (
        (isLight(a) && isLight(themeSeq[i + 1]) && isLight(themeSeq[i + 2])) ||
        (isDark(a) && isDark(themeSeq[i + 1]) && isDark(themeSeq[i + 2]))
      ) {
        out.push({
          severity: 'P1',
          id: 'slide-rhythm',
          message: `Three same-theme slides in a row at position ${i + 1}–${i + 3} — visual fatigue.`,
          fix: 'Swap the middle slide to the opposite theme (light → dark, or dark → light). For 8+ slides, mix in at least one hero light AND one hero dark.',
        });
        break;
      }
    }
  }

  return out;
}

/**
 * Format findings as a Markdown block ready to splice into a system
 * reminder back to the agent. P0 findings appear first.
 *
 * @param {LintFinding[]} findings
 * @returns {string}
 */
export function renderFindingsForAgent(findings) {
  if (findings.length === 0) return '';
  const sorted = [...findings].sort((a, b) => severity(a) - severity(b));
  const lines = [
    '<artifact-lint>',
    'The artifact you just produced has the following anti-slop / design-token issues.',
    `${findings.filter((f) => f.severity === 'P0').length} P0 (must fix), ${findings.filter((f) => f.severity === 'P1').length} P1 (should fix), ${findings.filter((f) => f.severity === 'P2').length} P2 (nice to have).`,
    'Re-emit a corrected `<artifact>` in your next turn — do not write a separate explanation; the user has the previous version already.',
    '',
  ];
  for (const f of sorted) {
    lines.push(`**[${f.severity}] ${f.id}** — ${f.message}`);
    lines.push(`  Fix: ${f.fix}`);
    if (f.snippet) lines.push(`  Snippet: \`${f.snippet}\``);
    lines.push('');
  }
  lines.push('</artifact-lint>');
  return lines.join('\n');
}

/** @param {LintFinding} f */
function severity(f) {
  return f.severity === 'P0' ? 0 : f.severity === 'P1' ? 1 : 2;
}

/** @param {string} s */
function clip(s) {
  if (!s) return '';
  const trimmed = s.replace(/\s+/g, ' ').trim();
  return trimmed.length > 200 ? trimmed.slice(0, 197) + '…' : trimmed;
}

/** @param {string} s */
function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Scan every `linear-gradient(...)` body for a blue→cyan two-stop trust
// gradient. Returns the first matching gradient text or `null`. Accepts
// either Tailwind blue/sky/cyan hex stops or the literal `blue`/`cyan`
// keywords.
/** @param {string} html @returns {string | null} */
function detectBlueCyanTrustGradient(html) {
  const re = /linear-gradient\([^)]*\)/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const grad = m[0].toLowerCase();
    const hasBlue =
      TRUST_GRADIENT_BLUE_HEXES.some((h) => grad.includes(h.toLowerCase())) ||
      /\bblue\b/.test(grad);
    const hasCyan =
      TRUST_GRADIENT_CYAN_HEXES.some((h) => grad.includes(h.toLowerCase())) ||
      /\bcyan\b/.test(grad);
    if (hasBlue && hasCyan) return m[0];
  }
  return null;
}

// True when the declaration body has letter-spacing satisfying the craft
// rule: `letter-spacing >= 0.06em` of the element's own font. `em` maps
// directly to the 0.06 floor; `rem` and `px` resolve to absolute px and
// compare against the element's resolved font-size (see
// isResolvedTrackingAdequate). `scopes` carries per-scope global-theme
// tokens so simple `var(--name)` references resolve to the value the
// browser would render in each theme; the check passes only when EVERY
// theme satisfies the floor.
const ROOT_FONT_PX = 16;
/** @param {string} body @param {CssTokenScope[]} [scopes] @returns {boolean} */
function hasAdequateUppercaseTracking(body, scopes) {
  const themes = buildResolvedThemes(scopes ?? []);
  for (const themeMap of themes) {
    const resolved = resolveCssVars(body, themeMap);
    if (!isResolvedTrackingAdequate(resolved)) return false;
  }
  return true;
}

// Single-resolution tracking check. Parses the declaration list with
// exact property names (so `--letter-spacing: 0.08em` token declarations
// cannot satisfy the rule) and selects the LAST matching `letter-spacing`
// and `font-size` declarations to model CSS source-order cascade.
/** @param {string} body @returns {boolean} */
function isResolvedTrackingAdequate(body) {
  const decls = parseDeclarations(body);
  const ls = findLastDecl(decls, 'letter-spacing');
  if (!ls) return false;
  const lsMatch = /^(-?\d*\.?\d+)\s*(em|px|rem)\b/i.exec(ls.value);
  if (!lsMatch) return false;
  const valueText = lsMatch[1];
  const unitText = lsMatch[2];
  if (valueText == null || unitText == null) return false;
  const v = parseFloat(valueText);
  const unit = unitText.toLowerCase();
  if (unit === 'em') return v >= 0.06;
  const trackingPx = unit === 'rem' ? v * ROOT_FONT_PX : v;
  const fsPx = resolveFontSizePx(decls);
  if (fsPx != null) {
    return fsPx > 0 && trackingPx >= fsPx * 0.06;
  }
  if (decls.some((d) => d.prop === 'font-size')) return false;
  return trackingPx >= 1;
}

// Build per-theme effective token maps from the per-scope records
// produced by `extractCssTokens`. A "theme" is the default rendering plus
// one entry per distinct theme-attribute selector. Default-applying
// scopes (bare `:root`/`html`/`body`) apply to every theme as a baseline;
// variant scopes apply only to the themes their selector targets. Within
// a theme, scopes apply in source order. The lint passes only when every
// theme map satisfies the rule, and per-theme maps preserve scope-internal
// pairing so `(--display-size, --caps-tracking)` declared together stay
// paired (never a cross-theme cartesian).
/** @param {CssTokenScope[]} scopes @returns {Map<string,string>[]} */
function buildResolvedThemes(scopes) {
  const themeKeys = new Set(['default']);
  for (const scope of scopes) {
    for (const k of scope.themeKeys) themeKeys.add(k);
  }
  const themes = new Map();
  for (const k of themeKeys) themes.set(k, new Map());
  for (const scope of scopes) {
    if (scope.isDefault) {
      for (const map of themes.values()) {
        for (const [k, v] of scope.tokens) map.set(k, v);
      }
    } else {
      for (const themeKey of scope.themeKeys) {
        const map = themes.get(themeKey);
        if (map) {
          for (const [k, v] of scope.tokens) map.set(k, v);
        }
      }
    }
  }
  return Array.from(themes.values());
}

/** @param {string} s */
function isBareGlobalSelector(s) {
  return /^(?::root|html|body)$/.test(s);
}

/** @param {CssDeclaration[]} decls @param {string} prop */
function findLastDecl(decls, prop) {
  for (let i = decls.length - 1; i >= 0; i--) {
    const decl = decls[i];
    if (decl && decl.prop === prop) return decl;
  }
  return undefined;
}

// Split a CSS declaration body into `{ prop, value }` entries, lowercasing
// the property name and skipping custom properties (`--name`). Used by the
// uppercase-tracking lint so substring matches on `letter-spacing` or
// `font-size` cannot collide with token-name declarations.
/** @param {string} body @returns {CssDeclaration[]} */
function parseDeclarations(body) {
  const out = [];
  for (const raw of body.split(';')) {
    const idx = raw.indexOf(':');
    if (idx < 0) continue;
    const prop = raw.slice(0, idx).trim().toLowerCase();
    if (!prop || prop.startsWith('--')) continue;
    const value = raw.slice(idx + 1).trim();
    if (!value) continue;
    out.push({ prop, value });
  }
  return out;
}

// Resolve a same-rule `font-size` declaration to absolute px. Returns the
// px value when font-size is declared in `px` or `rem`; returns `null`
// when font-size is absent OR present in an unresolvable unit (`em`, `%`,
// `calc(...)`, an unresolved `var(--...)`). Selects the LAST `font-size`
// declaration in source order (last-write-wins cascade).
/** @param {CssDeclaration[]} decls @returns {number | null} */
function resolveFontSizePx(decls) {
  const fs = findLastDecl(decls, 'font-size');
  if (!fs) return null;
  const m = /^(-?\d*\.?\d+)\s*(px|rem)\b/i.exec(fs.value);
  if (!m) return null;
  const valueText = m[1];
  const unitText = m[2];
  if (valueText == null || unitText == null) return null;
  const v = parseFloat(valueText);
  const unit = unitText.toLowerCase();
  return unit === 'rem' ? v * ROOT_FONT_PX : v;
}

// Collect CSS custom properties (`--name: value`) declared in global theme
// scopes (`:root`, `html`, theme-attribute selectors) from every <style>
// block. Tokens on component selectors are intentionally ignored. Returns
// per-scope records; within a single rule body CSS cascade is
// last-write-wins, so we keep only the LAST value per token name.
/** @param {string} html @returns {CssTokenScope[]} */
function extractCssTokens(html) {
  const scopes = [];
  for (const styleBlock of html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) {
    const css = (styleBlock[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
    const ruleRe = /([^{}]*)\{([^{}]*)\}/g;
    let m;
    while ((m = ruleRe.exec(css)) !== null) {
      const sel = (m[1] ?? '').trim();
      if (!selectorListIsGlobalThemeScope(sel)) continue;
      const selectors = sel.split(',').map((s) => s.trim()).filter(Boolean);
      const isDefault = selectors.some(isBareGlobalSelector);
      const themeKeys = new Set(
        selectors.filter((s) => !isBareGlobalSelector(s)),
      );
      const body = m[2] ?? '';
      const tokens = new Map();
      for (const decl of body.split(';').map((d) => d.trim()).filter(Boolean)) {
        const dm = /^(--[\w-]+)\s*:\s*(.+)$/.exec(decl);
        if (dm) {
          const tokenName = dm[1];
          const tokenValue = dm[2];
          if (tokenName != null && tokenValue != null) tokens.set(tokenName, tokenValue.trim());
        }
      }
      if (tokens.size === 0) continue;
      scopes.push({ selectors, tokens, isDefault, themeKeys });
    }
  }
  return scopes;
}

// Replace simple `var(--name)` (and `var(--name, fallback)`) references in
// a CSS declaration body with the literal token value. Bounded depth so a
// cyclic definition terminates. Only one-level fallbacks are recognised.
const VAR_RESOLVE_MAX_DEPTH = 4;
/** @param {string} body @param {Map<string,string>} tokens @returns {string} */
function resolveCssVars(body, tokens) {
  let out = body;
  for (let i = 0; i < VAR_RESOLVE_MAX_DEPTH; i++) {
    const next = out.replace(
      /var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*))?\)/g,
      (full, name, fallback) => {
        const v = tokens.get(name);
        if (v != null) return v;
        if (fallback != null) return fallback.trim();
        return full;
      },
    );
    if (next === out) break;
    out = next;
  }
  return out;
}

// Remove CSS rule blocks that look like design-token definitions. Operates
// only on CSS extracted from <style> blocks.
/** @param {string} input @returns {string} */
function stripTokenBlocks(input) {
  return input.replace(
    /(<style[^>]*>)([\s\S]*?)(<\/style>)/gi,
    (_m, open, css, close) => `${open}${stripTokenBlocksFromCss(css)}${close}`,
  );
}

// A rule is treated as a token block only when ALL THREE hold:
//   1. every selector is a global theme-scope selector (:root, html, body,
//      :root[data-theme=...], or a bare known-theme attribute selector);
//   2. its body is token-shaped (only `--name: value`, plus a small
//      allowlist like `color-scheme`); and
//   3. no token launders an indigo hex through a non-`--accent` name.
// The `[^{}]*` body alternation lets us recognize token blocks nested
// inside at-rule wrappers (@media / @supports) by matching the inner
// `:root { ... }` directly.
/** @param {string} css @returns {string} */
function stripTokenBlocksFromCss(css) {
  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return cleaned.replace(/([^{}]*)\{([^{}]*)\}/g, (full, selector, body) => {
    const sel = (selector || '').trim();
    if (!selectorListIsGlobalThemeScope(sel)) return full;
    const decls = (body || '')
      .split(';')
      .map((d) => d.trim())
      .filter(Boolean);
    if (decls.length === 0) return full;
    const tokenShaped = decls.every(isTokenShapedDeclaration);
    if (!tokenShaped) return full;
    // The `--accent` escape hatch is for `--accent` only. Any other global
    // token whose value carries an AI-default indigo hex is still
    // laundering the LLM-default color — keep the rule in scope.
    if (decls.some(declarationLaundersIndigo)) return full;
    return '';
  });
}

/** @param {string} decl @returns {boolean} */
function declarationLaundersIndigo(decl) {
  const m = /^(--[\w-]+)\s*:\s*(.+)$/.exec(decl);
  if (!m) return false;
  const tokenName = m[1];
  const tokenValue = m[2];
  if (tokenName == null || tokenValue == null) return false;
  if (tokenName.toLowerCase() === '--accent') return false;
  const value = tokenValue.toLowerCase();
  for (const hex of AI_DEFAULT_INDIGO) {
    if (value.includes(hex.toLowerCase())) return true;
  }
  return false;
}

/** @param {string} decl @returns {boolean} */
function isTokenShapedDeclaration(decl) {
  // CSS custom property — the canonical token shape.
  if (/^--[\w-]+\s*:/.test(decl)) return true;
  // Global-theme metadata that legitimately accompanies tokens in `:root`
  // and whose values are keywords, so they cannot smuggle a color.
  if (/^color-scheme\s*:/i.test(decl)) return true;
  return false;
}

/** @param {string} selector @returns {boolean} */
function selectorListIsGlobalThemeScope(selector) {
  const parts = selector.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return false;
  return parts.every(isGlobalThemeScopeSelector);
}

// Attribute selectors — bare or attached to `:root`/`html`/`body` — are
// exempted only when the attribute is one of the known global-theme
// switches. A broader exemption would also strip arbitrary component/state
// attribute rules — the exact component-local indigo laundering this lint
// must catch.
const GLOBAL_THEME_ATTRIBUTES = new Set([
  'data-theme',
  'data-color-scheme',
  'data-mode',
]);

/** @param {string} s @returns {boolean} */
function isGlobalThemeScopeSelector(s) {
  // :root / html / body, optionally suffixed with a single attribute
  // selector. The bare form is always a global theme scope; the prefixed
  // form is only a theme scope when the attribute names a known switch.
  const tagAttr = /^(?::root|html|body)(?:\[([a-zA-Z-]+)(?:[*^$|~]?=[^\]]*)?\])?$/.exec(s);
  if (tagAttr) {
    const attrName = tagAttr[1];
    if (!attrName) return true;
    return GLOBAL_THEME_ATTRIBUTES.has(attrName.toLowerCase());
  }
  // Bare attribute selector restricted to known global-theme switches.
  const bareAttr = /^\[([a-zA-Z-]+)(?:[*^$|~]?=[^\]]*)?\]$/.exec(s);
  const bareAttrName = bareAttr?.[1];
  if (bareAttrName && GLOBAL_THEME_ATTRIBUTES.has(bareAttrName.toLowerCase())) {
    return true;
  }
  return false;
}
