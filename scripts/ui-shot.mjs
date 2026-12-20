#!/usr/bin/env node
// Ad-hoc UI capture helper for agent-driven design work.
// Renders localhost:3000<path> in headless Chromium, writes <out>.png + <out>.json
// (console messages, page errors, failed requests). Assumes Next.js dev server
// is already running — does NOT start one.
//
// Usage:
//   node scripts/ui-shot.mjs [path] [out] [--w 1440] [--h 900] [--wait selector] [--full]
//
// Examples:
//   node scripts/ui-shot.mjs /                              # → /tmp/ui-shot.png
//   node scripts/ui-shot.mjs /chat /tmp/chat.png --w 1280
//   node scripts/ui-shot.mjs / /tmp/launchpad.png --wait '[aria-label="Notifications alt+T"]' --full

import { chromium } from "playwright";
import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith("--"));
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const has = (name) => args.includes(`--${name}`);

const path = positional[0] || "/";
const outPng = positional[1] || "/tmp/ui-shot.png";
const outJson = outPng.replace(/\.png$/, ".json");
const width = parseInt(flag("w", "1440"), 10);
const height = parseInt(flag("h", "900"), 10);
const waitSel = flag("wait", null);
const fullPage = has("full");
const base = process.env.UI_SHOT_BASE || "http://localhost:3000";
const url = base.replace(/\/$/, "") + (path.startsWith("/") ? path : `/${path}`);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width, height } });
const page = await ctx.newPage();

const consoleMsgs = [];
const pageErrors = [];
const failedRequests = [];
page.on("console", (m) => consoleMsgs.push({ type: m.type(), text: m.text() }));
page.on("pageerror", (e) => pageErrors.push({ message: e.message, stack: e.stack }));
page.on("requestfailed", (r) =>
  failedRequests.push({ url: r.url(), failure: r.failure()?.errorText }),
);

const t0 = Date.now();
let navError = null;
try {
  await page.goto(url, { waitUntil: "networkidle", timeout: 30_000 });
  if (waitSel) await page.locator(waitSel).first().waitFor({ state: "visible", timeout: 10_000 });
} catch (e) {
  navError = String(e?.message || e);
}

await page.screenshot({ path: outPng, fullPage });

const report = {
  url,
  viewport: { width, height },
  fullPage,
  elapsedMs: Date.now() - t0,
  navError,
  consoleMsgs,
  pageErrors,
  failedRequests,
  outPng,
};
writeFileSync(outJson, JSON.stringify(report, null, 2));

await browser.close();

console.log(JSON.stringify({
  png: outPng,
  json: outJson,
  consoleCount: consoleMsgs.length,
  errorCount: pageErrors.length,
  failedRequestCount: failedRequests.length,
  navError,
}));
