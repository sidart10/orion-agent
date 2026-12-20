/**
 * ConnectorLogo — brand logo for an MCP connector / external server.
 *
 * 3-tier resolver (slug, case-insensitive):
 *   1. COLOR  — vendored full-color brand SVG (src/lib/generated/connector-logos.json,
 *               sourced from gilbarbara/logos, CC0). Rendered as-shipped, NO recolor —
 *               this is what makes Slack/Gmail/Google show their real multi-color marks
 *               (monochrome Simple Icons flattened them, which is why they looked awkward).
 *   2. MONO   — Simple Icons single-path glyph tinted to a legible-on-dark hex. Used for
 *               genuinely single-color brands AND for black marks (Notion/GitHub/Vercel/
 *               Square/IFTTT) which would vanish on the dark tile if drawn in their own
 *               (black) color — MONO_PREFER forces those to near-white.
 *   3. MONOGRAM — tokenized first-letter tile for the brandless long tail (composio,
 *               fireflies, cdata, …). Never a raw-Tailwind letter box.
 *
 * Marks are trademarks of their respective owners (nominative fair use — identify the
 * service being connected; rendered unmodified, at neutral equal sizes). gilbarbara
 * asset files are CC0-1.0.
 *
 * Tile: ONE neutral rounded square that normalizes wildly different mark aspect ratios
 * across the gallery / installed list / detail header. No overflow-hidden (it clipped
 * near-edge marks + the status pip); an inner gutter keeps wide/tall marks optically equal.
 */

"use client";

import type { ReactNode } from "react";
import { Icon } from "@iconify/react/offline";
import type { IconifyIcon } from "@iconify/types";
import { cn } from "@/lib/utils";
import COLOR_LOGOS from "@/lib/generated/connector-logos.json";

// Single-color Simple Icons (offline) — the MONO tier + the black-mark near-white tier.
import gmail from "@iconify-icons/simple-icons/gmail";
import googlecalendar from "@iconify-icons/simple-icons/googlecalendar";
import googledrive from "@iconify-icons/simple-icons/googledrive";
import notion from "@iconify-icons/simple-icons/notion";
import slack from "@iconify-icons/simple-icons/slack";
import linear from "@iconify-icons/simple-icons/linear";
import asana from "@iconify-icons/simple-icons/asana";
import atlassian from "@iconify-icons/simple-icons/atlassian";
import microsoftoffice from "@iconify-icons/simple-icons/microsoftoffice";
import todoist from "@iconify-icons/simple-icons/todoist";
import airtable from "@iconify-icons/simple-icons/airtable";
import hubspot from "@iconify-icons/simple-icons/hubspot";
import stripe from "@iconify-icons/simple-icons/stripe";
import playwright from "@iconify-icons/simple-icons/playwright";
import github from "@iconify-icons/simple-icons/github";
import zapier from "@iconify-icons/simple-icons/zapier";
import integromat from "@iconify-icons/simple-icons/integromat";
import ifttt from "@iconify-icons/simple-icons/ifttt";
import twilio from "@iconify-icons/simple-icons/twilio";
import zoom from "@iconify-icons/simple-icons/zoom";
import obsidian from "@iconify-icons/simple-icons/obsidian";
import clickup from "@iconify-icons/simple-icons/clickup";
import box from "@iconify-icons/simple-icons/box";
import egnyte from "@iconify-icons/simple-icons/egnyte";
import docusign from "@iconify-icons/simple-icons/docusign";
import salesforce from "@iconify-icons/simple-icons/salesforce";
import intercom from "@iconify-icons/simple-icons/intercom";
import paypal from "@iconify-icons/simple-icons/paypal";
import square from "@iconify-icons/simple-icons/square";
import quickbooks from "@iconify-icons/simple-icons/quickbooks";
import shopify from "@iconify-icons/simple-icons/shopify";
import git from "@iconify-icons/simple-icons/git";
import gitlab from "@iconify-icons/simple-icons/gitlab";
import sentry from "@iconify-icons/simple-icons/sentry";
import cloudflare from "@iconify-icons/simple-icons/cloudflare";
import vercel from "@iconify-icons/simple-icons/vercel";
import netlify from "@iconify-icons/simple-icons/netlify";
import figma from "@iconify-icons/simple-icons/figma";
import supabase from "@iconify-icons/simple-icons/supabase";
import canva from "@iconify-icons/simple-icons/canva";
import youtube from "@iconify-icons/simple-icons/youtube";
import reddit from "@iconify-icons/simple-icons/reddit";

interface ColorMark {
  viewBox: string;
  body: string;
  /**
   * The mark is effectively monochrome-black (no fill / all-dark fills) — its
   * fills were rewritten to `currentColor` at generation time so it can be drawn
   * near-white on the dark tile instead of vanishing. Detected by luminance in the
   * logo generator, NOT hand-enumerated, so a future black-mark connector can't
   * silently regress to invisible.
   */
  dark?: boolean;
}
const COLOR = COLOR_LOGOS as Record<string, ColorMark>;

interface Mono {
  icon: IconifyIcon;
  color: string;
}
/** Single-color Simple Icons + a legible-on-dark hex (black marks rendered near-white). */
const MONO: Record<string, Mono> = {
  gmail: { icon: gmail, color: "#EA4335" },
  "google-calendar": { icon: googlecalendar, color: "#4285F4" },
  "google-drive": { icon: googledrive, color: "#4285F4" },
  notion: { icon: notion, color: "#E8E6E3" },
  slack: { icon: slack, color: "#E01E5A" },
  linear: { icon: linear, color: "#8D95F2" },
  asana: { icon: asana, color: "#F06A6A" },
  atlassian: { icon: atlassian, color: "#2684FF" },
  "microsoft-365": { icon: microsoftoffice, color: "#EB3C00" },
  todoist: { icon: todoist, color: "#E44332" },
  airtable: { icon: airtable, color: "#18BFFF" },
  hubspot: { icon: hubspot, color: "#FF7A59" },
  stripe: { icon: stripe, color: "#8A82FF" },
  playwright: { icon: playwright, color: "#45BA4B" },
  github: { icon: github, color: "#E8E6E3" },
  zapier: { icon: zapier, color: "#FF4F00" },
  make: { icon: integromat, color: "#B266FF" },
  ifttt: { icon: ifttt, color: "#E8E6E3" },
  twilio: { icon: twilio, color: "#F22F46" },
  "zoom-for-claude": { icon: zoom, color: "#3D8BFF" },
  obsidian: { icon: obsidian, color: "#A88BFA" },
  clickup: { icon: clickup, color: "#9B7BF0" },
  box: { icon: box, color: "#2486FC" },
  egnyte: { icon: egnyte, color: "#15B886" },
  docusign: { icon: docusign, color: "#D9B500" },
  salesforce: { icon: salesforce, color: "#00A1E0" },
  intercom: { icon: intercom, color: "#338DF1" },
  paypal: { icon: paypal, color: "#009CDE" },
  square: { icon: square, color: "#E8E6E3" },
  quickbooks: { icon: quickbooks, color: "#3EC34F" },
  shopify: { icon: shopify, color: "#95BF47" },
  git: { icon: git, color: "#F05133" },
  gitlab: { icon: gitlab, color: "#FC6D26" },
  sentry: { icon: sentry, color: "#A088E0" },
  cloudflare: { icon: cloudflare, color: "#F38020" },
  vercel: { icon: vercel, color: "#E8E6E3" },
  netlify: { icon: netlify, color: "#32E6E6" },
  figma: { icon: figma, color: "#F24E1E" },
  supabase: { icon: supabase, color: "#3ECF8E" },
  canva: { icon: canva, color: "#00C4CC" },
  "youtube-transcript": { icon: youtube, color: "#FF3D3D" },
  reddit: { icon: reddit, color: "#FF4500" },
};

/**
 * Brands whose real mark is black/near-black: their full-color SVG would disappear on
 * the dark tile, so force the near-white Simple Icons glyph instead of the COLOR asset.
 */
const MONO_PREFER = new Set(["notion", "github", "vercel", "square", "ifttt"]);

interface ConnectorLogoProps {
  /** Connector slug or installed server key (case-insensitive). */
  slug: string;
  /** Display name — drives the monogram fallback. */
  name?: string;
  /** Tile edge length in px. Default 40. */
  size?: number;
  className?: string;
}

/**
 * Brand logo in a neutral rounded tile. Resolves slug → full-color SVG → near-white/
 * tinted mono → monogram. Tile dimensions are stable so the gallery grid + list rows +
 * detail header stay aligned regardless of which tier resolves.
 */
export function ConnectorLogo({ slug, name, size = 40, className }: ConnectorLogoProps) {
  const key = (slug || "").toLowerCase();
  const mono = MONO[key];
  const color = COLOR[key];
  const glyph = Math.round(size * 0.52);
  const pad = Math.round(size * 0.16);

  let content: ReactNode;
  if (mono && MONO_PREFER.has(key)) {
    content = (
      <Icon icon={mono.icon} width={glyph} height={glyph} style={{ color: mono.color }} />
    );
  } else if (color) {
    content = (
      <svg
        viewBox={color.viewBox}
        width={glyph}
        height={glyph}
        role="img"
        // Dark marks were recolored to currentColor at generation time → draw them
        // near-white so a black logo doesn't vanish on the dark tile. Color marks
        // render as-shipped (no override) so their real brand colors show.
        fill={color.dark ? "currentColor" : undefined}
        style={color.dark ? { color: "#E8E6E3" } : undefined}
        dangerouslySetInnerHTML={{ __html: color.body }}
      />
    );
  } else if (mono) {
    content = (
      <Icon icon={mono.icon} width={glyph} height={glyph} style={{ color: mono.color }} />
    );
  } else {
    content = (
      <span
        className="font-medium text-orion-fg-muted"
        style={{ fontSize: Math.round(size * 0.4), lineHeight: 1 }}
      >
        {(name || slug || "?").trim().charAt(0).toUpperCase()}
      </span>
    );
  }

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-6 border border-orion-border-subtle bg-orion-bg-tertiary",
        className,
      )}
      style={{ width: size, height: size, padding: pad }}
      aria-hidden="true"
    >
      {content}
    </span>
  );
}
